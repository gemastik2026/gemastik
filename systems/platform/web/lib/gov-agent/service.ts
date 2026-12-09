import "server-only";

import type { GovAgentRepository, ConversationRecord, PersistedTurn } from "./repository";
import { loadLiveGovAgent, resolveConfiguredLiveGovAgent } from "./live-agent";
import { sessionExpiry } from "./session";
import type { TurnRequest, ConversationView, StreamEvent, PublicWorkflowState } from "./contracts";
import { runGovAgentTurn, type TurnBoundary } from "./turn-runner";
import { encodeStreamEvent } from "./stream";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import {
  assertTurnAttachmentsSendable,
  resolveConversationAttachments,
  resolveTurnAttachments,
} from "./attachments/runtime";
import { readTurnAttachments, prepareMcpAttachments } from "./attachments/orchestration";
import { buildValidationArguments, createDispatchMutationFn } from "./mutation-dispatch";
import { deleteConversationAttachmentObjects } from "./attachments/cleanup";
import { AttachmentRepositoryImpl } from "./attachments/repository";
import { validateRuntimeMcpTool } from "@/lib/mcp/service";
import { fingerprintArguments } from "./argument-fingerprint";
import { createGovSkillRegistry } from "./skill-runtime";
import { createSkillResourceReader } from "./skill-resource-repository";

function hexFromBuffer(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

type SafeStreamErrorCode = Extract<StreamEvent, { type: "error" }>["code"];

function mapAttachmentOrInternalError(error: unknown): {
  code: SafeStreamErrorCode;
  retryable: boolean;
} {
  const rawCode =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (rawCode === "ATTACHMENT_CONTEXT_NOT_READY") {
    return { code: "ATTACHMENT_CONTEXT_NOT_READY", retryable: false };
  }
  if (rawCode === "ATTACHMENT_SCOPE_VIOLATION" || rawCode === "ATTACHMENT_NOT_READY") {
    return { code: "SCOPE_VIOLATION", retryable: false };
  }
  if (rawCode === "MCP_UNAVAILABLE") {
    return { code: "MCP_UNAVAILABLE", retryable: true };
  }
  if (
    rawCode === "SKILL_RESOURCE_DENIED" ||
    rawCode === "SKILL_RESOURCE_NOT_FOUND" ||
    rawCode === "SKILL_RESOURCE_PATH" ||
    rawCode === "SKILL_RESOURCE_CHECKSUM"
  ) {
    return { code: "INTERNAL_ERROR", retryable: false };
  }
  return { code: "INTERNAL_ERROR", retryable: true };
}

function isSafeKnowledgeRetryBoundary(boundary: TurnBoundary): boolean {
  return (
    boundary.mutationOutcome === "none" &&
    boundary.events.some(
      (event) => event.type === "error" && event.code === "OLLAMA_UNAVAILABLE" && event.retryable,
    )
  );
}

async function sha256(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return hexFromBuffer(hash);
}

export interface GovAgentService {
  createConversation(bindingHash: string): Promise<ConversationView>;
  resumeConversation(bindingHash: string): Promise<ConversationView>;
  newConversation(bindingHash: string): Promise<ConversationView>;
  getConversation(conversationId: string, bindingHash: string): Promise<ConversationView>;
  runTurn(input: {
    conversationId: string;
    bindingHash: string;
    request: TurnRequest;
    correlationId: string;
    signal: AbortSignal;
  }): Promise<ReadableStream<Uint8Array>>;
  deleteConversation(conversationId: string, bindingHash: string): Promise<void>;
}

export class GovAgentServiceImpl implements GovAgentService {
  constructor(
    private repo: GovAgentRepository,
    private attachments = new AttachmentRepositoryImpl(),
  ) {}

  async createConversation(bindingHash: string): Promise<ConversationView> {
    const live = await resolveConfiguredLiveGovAgent();
    const expiresAt = new Date(Date.now() + 86_400_000 * 30).toISOString();
    const result = await this.repo.createConversation({
      bindingHash,
      institutionId: live.institutionId,
      agentId: live.agentId,
      expiresAt,
    });
    return {
      conversationId: result.id,
      version: result.version,
      state: "active",
      messages: [],
      prompt: null,
    };
  }

  async resumeConversation(bindingHash: string): Promise<ConversationView> {
    const live = await resolveConfiguredLiveGovAgent();
    const result = await this.repo.resumeOrCreateConversation({
      bindingHash,
      institutionId: live.institutionId,
      agentId: live.agentId,
      expiresAt: sessionExpiry(),
    });

    const view = await this.repo.loadView({
      conversationId: result.id,
      bindingHash,
    });

    if (!view) throw new Error("CONVERSATION_NOT_FOUND");

    await this.repo.touchSession({
      conversationId: result.id,
      bindingHash,
    });

    return view;
  }

  async newConversation(bindingHash: string): Promise<ConversationView> {
    const live = await resolveConfiguredLiveGovAgent();

    const current = await this.repo.loadOwnedConversationByBinding(bindingHash);

    if (current && current.sessionStatus === "active") {
      await this.repo.requestCleanup({
        conversationId: current.id,
        bindingHash,
      });
    }

    const result = await this.repo.resumeOrCreateConversation({
      bindingHash,
      institutionId: live.institutionId,
      agentId: live.agentId,
      expiresAt: sessionExpiry(),
    });

    const view = await this.repo.loadView({
      conversationId: result.id,
      bindingHash,
    });

    if (!view) throw new Error("CONVERSATION_NOT_FOUND");
    return view;
  }

  async getConversation(conversationId: string, bindingHash: string): Promise<ConversationView> {
    const view = await this.repo.loadView({ conversationId, bindingHash });
    if (!view) throw new Error("CONVERSATION_NOT_FOUND");
    return view;
  }

  async deleteConversation(conversationId: string, bindingHash: string): Promise<void> {
    try {
      await deleteConversationAttachmentObjects({ conversationId });
    } catch {
      /* best effort */
    }
    const deleted = await this.repo.deleteConversation({ conversationId, bindingHash });
    if (!deleted) throw new Error("UNAUTHORIZED");
  }

  async runTurn(input: {
    conversationId: string;
    bindingHash: string;
    request: TurnRequest;
    correlationId: string;
    signal: AbortSignal;
  }): Promise<ReadableStream<Uint8Array>> {
    const { conversationId, bindingHash, request, correlationId, signal } = input;

    const requestJson = JSON.stringify(request);
    const requestHash = await sha256(requestJson);

    const beginResult = await this.repo.beginTurn({
      conversationId,
      expectedVersion: request.expectedVersion,
      idempotencyKey: request.idempotencyKey,
      requestHash,
    });

    if (beginResult.kind === "conflict") {
      return versionConflictStream(beginResult.actualVersion);
    }

    if (beginResult.kind === "existing") {
      return this.handleExistingTurn(conversationId, bindingHash, beginResult.turn);
    }

    if (beginResult.kind === "idempotency_conflict") {
      return mutationUnknownStream();
    }

    return this.handleNewTurn(
      conversationId,
      bindingHash,
      beginResult.turnId,
      beginResult.conversation,
      request,
      correlationId,
      signal,
    );
  }

  private handleExistingTurn(
    conversationId: string,
    bindingHash: string,
    turn: PersistedTurn,
  ): Promise<ReadableStream<Uint8Array>> {
    if (turn.status === "completed" && turn.finalState && turn.finalVersion !== null) {
      const snapshotVersion = turn.finalVersion;
      return Promise.resolve(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encodeStreamEvent({
                version: 1,
                type: "session",
                conversationId,
                snapshotVersion,
              }),
            );
            controller.enqueue(
              encodeStreamEvent({
                version: 1,
                type: "state",
                state: turn.finalState as PublicWorkflowState,
              }),
            );
            controller.enqueue(
              encodeStreamEvent({
                version: 1,
                type: "done",
                messageId: turn.messageId,
                finalState: turn.finalState as PublicWorkflowState,
                snapshotVersion,
              }),
            );
            controller.close();
          },
        }),
      );
    }

    if (turn.status === "failed") {
      const replay = persistedFailureStream(conversationId, turn);
      if (replay) return Promise.resolve(replay);
    }

    return Promise.resolve(mutationUnknownStream());
  }

  private async handleNewTurn(
    conversationId: string,
    bindingHash: string,
    turnId: string,
    conversation: ConversationRecord,
    request: TurnRequest,
    correlationId: string,
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    const storedSnapshot = await this.repo.loadSnapshot(conversationId);
    const live = await loadLiveGovAgent();
    const skillRuntime = createGovSkillRegistry(live);
    skillRuntime.reconcile(
      storedSnapshot?.skillState ?? { schemaVersion: 1, activations: [] },
      conversation.version,
    );
    const skillResourceReader = createSkillResourceReader({
      locations: live.resourceStorageLocations ?? [],
      isActive: (skillId, revisionId) => skillRuntime.isActive(skillId, revisionId),
      downloadObject: async (storageKey) => {
        const { createSupabaseSkillRepository } = await import("@/lib/skills/repository");
        return createSupabaseSkillRepository().downloadObject(storageKey);
      },
    });

    let boundary: TurnBoundary | null = null;

    return new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const enqueue = (event: StreamEvent) => {
          if (controller.desiredSize === null) return;
          controller.enqueue(encodeStreamEvent(event));
        };

        try {
          enqueue({
            version: 1,
            type: "session",
            conversationId,
            snapshotVersion: conversation.version,
          });

          const liveEvents = new Set<StreamEvent>();
          const turnAttachments =
            request.input.type === "message"
              ? await resolveTurnAttachments({
                  conversationId,
                  bindingHash,
                  attachmentIds: request.input.attachmentIds,
                })
              : [];
          if (request.input.type === "message") {
            assertTurnAttachmentsSendable(turnAttachments);
          }
          const availableAttachments = await resolveConversationAttachments({
            conversationId,
            bindingHash,
          });

          boundary = await runGovAgentTurn({
            gateState: storedSnapshot?.gateState ?? null,
            runState: storedSnapshot?.runState ?? null,
            skillRuntime,
            skillResourceReader,
            skillActivationVersion: conversation.version,
            turn: request.input,
            live,
            conversationId,
            correlationId,
            signal,
            attachments: turnAttachments,
            availableAttachments,
            deps: {
              dispatch: createDispatchMutationFn(this.attachments),
              validateSubmission: async ({
                operation,
                arguments: args,
                preparedAttachments,
                signal,
              }) => {
                const mutationTool = live.tools.find(
                  (tool) => tool.available && tool.mutation && tool.runtimeName === operation,
                );
                if (!mutationTool?.validationTool) {
                  return {
                    status: "unavailable" as const,
                    message:
                      "Validator MCP untuk operasi ini belum tersedia; pengajuan belum dikirim.",
                  };
                }
                const validator = live.tools.find(
                  (tool) =>
                    tool.available &&
                    !tool.mutation &&
                    tool.connectionId === mutationTool.connectionId &&
                    (tool.runtimeName === mutationTool.validationTool ||
                      tool.name === mutationTool.validationTool),
                );
                if (!validator) {
                  return {
                    status: "unavailable" as const,
                    message:
                      "Validator MCP untuk operasi ini tidak aktif; pengajuan belum dikirim.",
                  };
                }
                const validation = await validateRuntimeMcpTool({
                  qualifiedName: validator.runtimeName,
                  arguments: buildValidationArguments({
                    live,
                    operation,
                    arguments: args,
                    preparedAttachments,
                  }),
                  signal,
                });
                return validation.status === "valid"
                  ? { ...validation, fingerprint: fingerprintArguments(args) }
                  : validation;
              },
              listLinkedFormAttachments: (input) =>
                this.attachments.listLinkedFormAttachments(input),
              listPreparedAttachments: (input) => this.attachments.listPreparedAttachments(input),
              lockAttachmentReview: (input) => this.attachments.lockReview(input),
              invalidateAttachmentReview: (input) => this.attachments.invalidateReview(input),
              readAttachments: (input) =>
                readTurnAttachments({
                  conversationId,
                  attachmentIds: input.attachmentIds,
                  attachments: availableAttachments,
                }),
              prepareAttachments: (input) =>
                prepareMcpAttachments({
                  conversationId,
                  operation: input.operation,
                  assignments: input.assignments,
                  expectedReviewVersion: storedSnapshot?.gateState.reviewVersion ?? 0,
                  attachments: availableAttachments,
                  live,
                  repository: this.attachments,
                }).then((result) => {
                  if (result.status === "prepared") {
                    return {
                      message: `Siapkan lampiran untuk operasi ${input.operation} sukses. Review versi ${String(result.reviewVersion)} dibuat.`,
                      reviewVersion: result.reviewVersion,
                    };
                  }
                  if (result.status === "ambiguous") {
                    return {
                      message: `Lampiran ambigu. Pilihan field untuk setiap lampiran: ${JSON.stringify(result.choices)}. Tanyakan kepada warga.`,
                    };
                  }
                  return {
                    message: `Gagal menyiapkan lampiran: ${JSON.stringify(result.errors)}`,
                  };
                }),
              loadHistory: async (convId) =>
                this.repo.listCommittedMessages({ conversationId: convId, limit: 50 }),
            },
            onEvent: (event) => {
              liveEvents.add(event);
              enqueue(event);
            },
          });

          for (const event of boundary.events) {
            if (event.type !== "session" && event.type !== "done" && !liveEvents.has(event))
              enqueue(event);
          }

          if (signal.aborted) {
            await this.cleanupAbortedTurn(conversationId, turnId, conversation.version, boundary);
            return;
          }

          if (isSafeKnowledgeRetryBoundary(boundary)) {
            await this.repo.finishTurn({
              turnId,
              status: "failed",
              finalState: boundary.publicState,
              finalVersion: conversation.version,
              messageId: null,
              safeErrorCode: "OLLAMA_UNAVAILABLE",
            });

            enqueue({
              version: 1,
              type: "done",
              messageId: null,
              finalState: boundary.publicState,
              snapshotVersion: conversation.version,
            });
            return;
          }

          const commitResult = await this.repo.commitBoundary({
            conversationId,
            turnId,
            expectedVersion: conversation.version,
            state: boundary.publicState,
            gateState: boundary.gateState,
            runState: boundary.runState,
            skillState: boundary.skillState,
            messages: boundary.messages.map((message) => ({
              id: message.id,
              role: message.role,
              content: message.content,
              citations: message.citations,
              attachmentIds: message.attachmentIds,
              status: message.status,
            })),
            event: {
              action: boundary.audit.action,
              state: boundary.audit.state,
              timestamp: boundary.audit.timestamp,
              correlationId,
            },
          });

          await this.repo.touchSession({ conversationId, bindingHash }).catch(() => {});

          const lastMessage = boundary.messages[boundary.messages.length - 1] ?? null;
          await this.repo.finishTurn({
            turnId,
            status: boundary.terminal ? "completed" : "unknown",
            finalState: boundary.publicState,
            finalVersion: commitResult.version,
            messageId: lastMessage.id,
            safeErrorCode: boundary.mutationOutcome === "unknown" ? "MUTATION_UNKNOWN" : null,
          });

          enqueue({
            version: 1,
            type: "done",
            messageId: lastMessage.id,
            finalState: boundary.publicState,
            snapshotVersion: commitResult.version,
          });
        } catch (err) {
          // Keep diagnostics safe: client messages and model prompts may carry
          // personal data, while the sanitized error is enough to investigate
          // a failed turn without exposing either of them in server logs.
          console.error(
            "Gov-Agent turn failed",
            sanitizeTrace({
              conversationId,
              correlationId,
              name: err instanceof Error ? err.name : "UnknownError",
              message: err instanceof Error ? err.message : String(err),
              code:
                err && typeof err === "object" && "code" in err
                  ? (err as { code?: unknown }).code
                  : undefined,
            }),
          );

          const mappedError = mapAttachmentOrInternalError(err);

          if (boundary) {
            await this.cleanupAbortedTurn(conversationId, turnId, conversation.version, boundary);
          } else {
            try {
              await this.repo.finishTurn({
                turnId,
                status: "failed",
                finalState: "failed",
                finalVersion: conversation.version,
                messageId: null,
                safeErrorCode: mappedError.code,
              });
            } catch {
              /* best effort */
            }
          }

          if (err instanceof DOMException && err.name === "AbortError") {
            return;
          }

          if (!signal.aborted) {
            try {
              enqueue({
                version: 1,
                type: "error",
                code: mappedError.code,
                retryable: mappedError.retryable,
              });
              enqueue({
                version: 1,
                type: "done",
                messageId: null,
                finalState: "failed",
                snapshotVersion: conversation.version,
              });
            } catch {
              /* ignore */
            }
          }
        } finally {
          try {
            controller.close();
          } catch {
            /* ignore */
          }
        }
      },
    });
  }

  private async cleanupAbortedTurn(
    conversationId: string,
    turnId: string,
    currentVersion: number,
    boundary: TurnBoundary,
  ): Promise<void> {
    if (boundary.mutationOutcome !== "none") {
      try {
        await this.repo.commitBoundary({
          conversationId,
          turnId,
          expectedVersion: currentVersion,
          state: boundary.publicState,
          gateState: boundary.gateState,
          runState: boundary.runState,
          skillState: boundary.skillState,
          messages: [],
          event: {
            action: "abort_handoff",
            state: boundary.audit.state,
            timestamp: new Date().toISOString(),
            correlationId: "",
          },
        });
      } catch {
        /* best effort */
      }
      try {
        await this.repo.finishTurn({
          turnId,
          status: "unknown",
          finalState: boundary.publicState,
          finalVersion: currentVersion,
          messageId: null,
          safeErrorCode: "MUTATION_UNKNOWN",
        });
      } catch {
        /* best effort */
      }
    } else {
      try {
        await this.repo.finishTurn({
          turnId,
          status: "failed",
          finalState: "failed",
          finalVersion: currentVersion,
          messageId: null,
          safeErrorCode: "INTERNAL_ERROR",
        });
      } catch {
        /* best effort */
      }
    }
  }
}

function versionConflictStream(actualVersion: number): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encodeStreamEvent({
          version: 1,
          type: "error",
          code: "VERSION_CONFLICT",
          retryable: true,
        }),
      );
      controller.enqueue(
        encodeStreamEvent({
          version: 1,
          type: "done",
          messageId: null,
          finalState: "failed",
          snapshotVersion: actualVersion,
        }),
      );
      controller.close();
    },
  });
}

function mutationUnknownStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encodeStreamEvent({
          version: 1,
          type: "error",
          code: "MUTATION_UNKNOWN",
          retryable: true,
        }),
      );
      controller.enqueue(
        encodeStreamEvent({
          version: 1,
          type: "done",
          messageId: null,
          finalState: "failed",
          snapshotVersion: 0,
        }),
      );
      controller.close();
    },
  });
}

const PERSISTED_ERROR_RETRYABILITY: Partial<Record<SafeStreamErrorCode, boolean>> = {
  VERSION_CONFLICT: true,
  OLLAMA_UNAVAILABLE: true,
  RETRIEVAL_EMPTY: false,
  MCP_UNAVAILABLE: true,
  SCOPE_VIOLATION: false,
  SNAPSHOT_INVALID: false,
  ATTACHMENT_CONTEXT_NOT_READY: false,
  INTERNAL_ERROR: true,
};

function persistedFailureStream(
  conversationId: string,
  turn: PersistedTurn,
): ReadableStream<Uint8Array> | null {
  const code = turn.safeErrorCode as SafeStreamErrorCode | null;
  if (
    !code ||
    !Object.prototype.hasOwnProperty.call(PERSISTED_ERROR_RETRYABILITY, code) ||
    code === "MUTATION_UNKNOWN"
  ) {
    return null;
  }

  const snapshotVersion = turn.finalVersion ?? 0;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encodeStreamEvent({
          version: 1,
          type: "error",
          code,
          retryable: PERSISTED_ERROR_RETRYABILITY[code] ?? false,
        }),
      );
      controller.enqueue(
        encodeStreamEvent({
          version: 1,
          type: "done",
          messageId: null,
          finalState: "failed",
          snapshotVersion,
        }),
      );
      controller.close();
    },
  });
}

import "server-only";

import type { GovAgentRepository, ConversationRecord } from "./repository";
import { loadLiveGovAgent, resolveConfiguredLiveGovAgent } from "./live-agent";
import type { LiveGovAgent } from "./live-agent";
import { sessionExpiry } from "./session";
import type {
  TurnRequest,
  ConversationView,
  StreamEvent,
  WorkflowSnapshot,
  PublicWorkflowState,
} from "./contracts";
import { runGovAgentWorkflow, type WorkflowBoundary } from "./workflow";
import { encodeStreamEvent } from "./stream";
import { confirmAndDispatchMcp } from "./runtime-mcp";
import { sanitizeTrace } from "@/lib/mcp/sanitize";
import { resolveTurnAttachments } from "./attachments/runtime";

export type ConfirmAndDispatchFn = (input: {
  conversationId: string;
  live: LiveGovAgent;
  snapshot: WorkflowSnapshot;
  operation: string;
  reviewVersion: number;
}) => Promise<{
  outcome: "submitted" | "handoff";
  message: string;
  mutationActionId: string | null;
}>;

function hexFromBuffer(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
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
    private confirmAndDispatchFn?: ConfirmAndDispatchFn,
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
      state: "routing",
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

  async getConversation(
    conversationId: string,
    bindingHash: string,
  ): Promise<ConversationView> {
    const view = await this.repo.loadView({ conversationId, bindingHash });
    if (!view) throw new Error("CONVERSATION_NOT_FOUND");
    return view;
  }

  async deleteConversation(conversationId: string, bindingHash: string): Promise<void> {
    await this.repo.deleteConversation({ conversationId, bindingHash });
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
      return this.handleExistingTurn(
        conversationId,
        bindingHash,
        beginResult.turn,
      );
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

  private async handleExistingTurn(
    conversationId: string,
    bindingHash: string,
    turn: { status: string; finalState: string | null; finalVersion: number | null; messageId: string | null },
  ): Promise<ReadableStream<Uint8Array>> {
    if (turn.status === "completed" && turn.finalState && turn.finalVersion !== null) {
      const snapshotVersion = turn.finalVersion;
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encodeStreamEvent({
            version: 1,
            type: "session",
            conversationId,
            snapshotVersion,
          }));
          controller.enqueue(encodeStreamEvent({
            version: 1,
            type: "state",
            state: turn.finalState as PublicWorkflowState,
          }));
          controller.enqueue(encodeStreamEvent({
            version: 1,
            type: "done",
            messageId: turn.messageId,
            finalState: turn.finalState as PublicWorkflowState,
            snapshotVersion,
          }));
          controller.close();
        },
      });
    }

    return mutationUnknownStream();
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
    const live = await loadLiveGovAgent(
      conversation.institutionId,
      conversation.agentId,
    );

    let boundary: WorkflowBoundary | null = null;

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
          const turnAttachments = request.input.type === "message"
            ? await resolveTurnAttachments({
                conversationId,
                bindingHash,
                attachmentIds: request.input.attachmentIds,
              })
            : [];

          boundary = await runGovAgentWorkflow({
            snapshot: storedSnapshot
              ? (storedSnapshot.workflowSnapshot as WorkflowSnapshot)
              : null,
            engineSnapshot: storedSnapshot?.workflowEngineSnapshot ?? null,
            turn: request.input,
            live,
            conversationId,
            correlationId,
            signal,
            turnAttachments,
            onEvent: (event) => {
              liveEvents.add(event);
              enqueue(event);
            },
            confirmAndDispatch:
              this.confirmAndDispatchFn ?? confirmAndDispatchMcp,
          });

          for (const event of boundary.events) {
            if (
              event.type !== "session" &&
              event.type !== "done" &&
              !liveEvents.has(event)
            ) enqueue(event);
          }

          if (signal.aborted) {
            await this.cleanupAbortedTurn(
              conversationId,
              turnId,
              conversation.version,
              boundary,
            );
            return;
          }

          const commitResult = await this.repo.commitBoundary({
            conversationId,
            turnId,
            expectedVersion: conversation.version,
            state: boundary.snapshot.state,
            workflowSnapshot: boundary.snapshot,
            workflowEngineSnapshot:
              (boundary.engineSnapshot as Record<string, unknown> | null) ?? {},
            messages: boundary.messages.map((m) => ({
              id: m.id,
              role: m.role,
              content: m.content,
              citations: m.citations.map((c) => ({
                sourceId: c.sourceId,
                title: c.title,
                location: c.location as Record<string, unknown>,
              })),
            })),
            event: {
              correlationId,
              eventType: boundary.audit.action,
              outcome: boundary.terminal ? "completed" : "in_progress",
              metadata: {
                state: boundary.audit.state,
                timestamp: boundary.audit.timestamp,
              },
            },
          });

          await this.repo.touchSession({ conversationId, bindingHash }).catch(() => {});

          const lastMessage = boundary.messages[boundary.messages.length - 1] ?? null;
          await this.repo.finishTurn({
            turnId,
            status: boundary.terminal ? "completed" : "unknown",
            finalState: boundary.snapshot.state,
            finalVersion: commitResult.version,
            messageId: lastMessage?.id ?? null,
            safeErrorCode: null,
          });

          enqueue({
            version: 1,
            type: "done",
            messageId: lastMessage?.id ?? null,
            finalState: boundary.snapshot.state,
            snapshotVersion: commitResult.version,
          });
        } catch (err) {
          // Keep diagnostics safe: client messages and model prompts may carry
          // personal data, while the sanitized error is enough to investigate
          // a failed turn without exposing either of them in server logs.
          console.error("Gov-Agent turn failed", sanitizeTrace({
            conversationId,
            correlationId,
            name: err instanceof Error ? err.name : "UnknownError",
            message: err instanceof Error ? err.message : String(err),
            code:
              err && typeof err === "object" && "code" in err
                ? (err as { code?: unknown }).code
                : undefined,
          }));

          if (boundary) {
            await this.cleanupAbortedTurn(
              conversationId,
              turnId,
              conversation.version,
              boundary,
            );
          } else {
            try {
              await this.repo.finishTurn({
                turnId,
                status: "failed",
                finalState: "failed",
                finalVersion: conversation.version,
                messageId: null,
                safeErrorCode: "INTERNAL_ERROR",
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
                code: "INTERNAL_ERROR",
                retryable: true,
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
    boundary: WorkflowBoundary,
  ): Promise<void> {
    if (boundary.mutationOutcome !== "none") {
      try {
        await this.repo.commitBoundary({
          conversationId,
          turnId,
          expectedVersion: currentVersion,
          state: boundary.snapshot.state,
          workflowSnapshot: boundary.snapshot,
          workflowEngineSnapshot:
            (boundary.engineSnapshot as Record<string, unknown> | null) ?? {},
          messages: [],
          event: {
            correlationId: "",
            eventType: "abort_handoff",
            outcome: "handoff",
            metadata: {
              state: boundary.snapshot.state,
              timestamp: new Date().toISOString(),
            },
          },
        });
      } catch {
        /* best effort */
      }
      try {
        await this.repo.finishTurn({
          turnId,
          status: "unknown",
          finalState: boundary.snapshot.state,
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
      controller.enqueue(encodeStreamEvent({
        version: 1,
        type: "error",
        code: "VERSION_CONFLICT",
        retryable: true,
      }));
      controller.enqueue(encodeStreamEvent({
        version: 1,
        type: "done",
        messageId: null,
        finalState: "failed",
        snapshotVersion: actualVersion,
      }));
      controller.close();
    },
  });
}

function mutationUnknownStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encodeStreamEvent({
        version: 1,
        type: "error",
        code: "MUTATION_UNKNOWN",
        retryable: true,
      }));
      controller.enqueue(encodeStreamEvent({
        version: 1,
        type: "done",
        messageId: null,
        finalState: "failed",
        snapshotVersion: 0,
      }));
      controller.close();
    },
  });
}

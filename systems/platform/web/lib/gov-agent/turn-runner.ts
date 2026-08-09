import "server-only";

import { MaxTurnsExceededError, ModelRefusalError, RunState, run, type AgentInputItem, type Session } from "@openai/agents";
import { ensureGovAgentSdkBootstrap } from "./sdk-bootstrap";
import {
  buildGovConversationAgent,
  type AgentFactoryDeps,
  type RunControl,
  shouldForceKnowledgeSearch,
  shouldForceStatusLookup,
} from "./agent-factory";
import {
  assertExecutionAuthorized,
  handleMutationInterruption,
  initialGateState,
  transitionGate,
} from "./gatekeeper";
import { submitToolName } from "./skill-tools";
import { mapSdkStreamEvent } from "./stream-mapper";
import {
  GovConversationSession,
  type StoredConversationMessage,
} from "./conversation-session";
import { answerInformation } from "@/lib/lightrag/information";
import type { DispatchMutationFn } from "./mutation-dispatch";
import type { TurnAttachment, PreparedTurnModelInput } from "./attachments/runtime";
import { buildTurnModelInput } from "./attachments/runtime";
import {
  isUnreadableAttachmentContext,
  isUnreadableAttachmentReadRequest,
  UNREADABLE_ATTACHMENT_MESSAGE,
} from "./attachments/routing";
import { serializeRunStateWithoutBinary } from "./run-state-sanitizer";
import type { PreparedAttachment } from "./attachments/repository";
import { toGovAgentStreamToolName } from "./tool-names";
import {
  extractOrderedMutationArguments,
  type OrderedMutationArguments,
} from "./ordered-field-extraction";
import type {
  Citation,
  GateState,
  PromptDescriptor,
  PublicWorkflowState,
  StreamEvent,
  TurnInput,
} from "./contracts";
import type { LiveGovAgent } from "./live-agent";
import type { Model } from "@openai/agents";

export type NewSafeMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "committed";
  attachmentIds: string[];
  citations: Citation[];
};

export type SafeAuditEvent = {
  action: string;
  state: string;
  timestamp: string;
  correlationId?: string;
};

export type TurnBoundary = {
  gateState: GateState;
  runState: string | null;
  publicState: PublicWorkflowState;
  events: StreamEvent[];
  messages: NewSafeMessage[];
  audit: SafeAuditEvent;
  terminal: boolean;
  mutationOutcome: "none" | "known" | "unknown";
};

export type TurnRunnerDeps = {
  model?: Model;
  session?: Session;
  dispatch: DispatchMutationFn;
  answerInformation?: typeof answerInformation;
  mcpServerFactory?: AgentFactoryDeps["mcpServerFactory"];
  listLinkedFormAttachments: (input: {
    conversationId: string;
    operation: string;
  }) => Promise<Array<{ attachmentId: string; fieldKey: string }>>;
  listPreparedAttachments: (input: {
    conversationId: string;
    operation: string;
    reviewVersion?: number;
    lockedOnly?: boolean;
  }) => Promise<PreparedAttachment[]>;
  lockAttachmentReview: (input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
  }) => Promise<void>;
  invalidateAttachmentReview: (input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
  }) => Promise<void>;
  readAttachments: (input: {
    query: string;
    attachmentIds: string[];
  }) => Promise<{
    text: string;
    citations: Citation[];
    images?: Array<{
      attachmentId: string;
      dataUrl: string;
      mimeType: string;
    }>;
  }>;
  prepareAttachments: (input: {
    operation: string;
    assignments: Array<{
      attachmentId: string;
      fieldKey: string;
    }>;
  }) => Promise<string>;
  loadHistory: (conversationId: string) => Promise<StoredConversationMessage[]>;
};

const MAX_TURNS_PER_CITIZEN_TURN = 10;

function parseApprovalArguments(raw: unknown): Record<string, unknown> {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function newMessage(
  role: "user" | "assistant",
  content: string,
  citations: NewSafeMessage["citations"] = [],
  attachmentIds: string[] = [],
): NewSafeMessage {
  return {
    id: crypto.randomUUID(),
    role,
    content,
    status: "committed",
    attachmentIds,
    citations,
  };
}

function shouldRefuseUnreadableAttachmentRead(input: {
  turn: TurnInput;
  attachments: TurnAttachment[];
}): boolean {
  return input.turn.type === "message"
    && input.attachments.length > 0
    && isUnreadableAttachmentReadRequest(input.turn.text)
    && input.attachments.every((attachment) =>
      isUnreadableAttachmentContext(attachment.contextState),
    );
}

async function inferOrderedMutationArguments(input: {
  live: LiveGovAgent;
  turn: TurnInput;
  conversationId: string;
  loadHistory: (conversationId: string) => Promise<StoredConversationMessage[]>;
}): Promise<OrderedMutationArguments | null> {
  if (input.turn.type !== "message") return null;
  const history = await input.loadHistory(input.conversationId);
  const texts = [
    ...history.filter((message) => message.role === "user").map((message) => message.content),
    input.turn.text,
  ];
  for (let index = texts.length - 1; index >= 0; index -= 1) {
    const result = extractOrderedMutationArguments(input.live, texts[index]!);
    if (result) return result;
  }
  return null;
}

function documentFieldsForOperation(
  live: LiveGovAgent,
  operation: string,
) {
  const tool = live.tools.find(
    (candidate) => candidate.available && candidate.mutation && candidate.runtimeName === operation,
  );
  const policies = tool && tool.documentPolicies.length > 0
    ? tool.documentPolicies
    : live.documentPolicies.filter((policy) => policy.operation === operation);
  return policies.flatMap((policy) => policy.documentFields);
}

function hasAttachmentIntent(text: string, currentTurnAttachmentIds: string[]): boolean {
  return currentTurnAttachmentIds.length > 0
    || /\b(?:unggah|diunggah|terunggah|upload|lampiran|dilampirkan|terlampir|gunakan|pakai|kirimkan|sertakan)\b/i.test(text);
}

function inferAttachmentAssignments(input: {
  live: LiveGovAgent;
  operation: string;
  text: string;
  currentTurnAttachmentIds: string[];
  availableAttachments: TurnAttachment[];
  linkedDocumentFieldKeys: string[];
  preparedAttachments: PreparedAttachment[];
}): Array<{ attachmentId: string; fieldKey: string }> {
  if (!hasAttachmentIntent(input.text, input.currentTurnAttachmentIds)) return [];

  const fields = documentFieldsForOperation(input.live, input.operation);
  if (fields.length === 0) return [];

  const linkedFields = new Set([
    ...input.linkedDocumentFieldKeys,
    ...input.preparedAttachments.map((attachment) => attachment.fieldKey),
  ]);
  const assignedIds = new Set<string>();
  const normalizedText = input.text.toLowerCase();
  const currentIds = new Set(input.currentTurnAttachmentIds);
  const attachments = [...new Map(
    input.availableAttachments.map((attachment) => [attachment.id, attachment]),
  ).values()]
    .sort((left, right) => Number(currentIds.has(right.id)) - Number(currentIds.has(left.id)));

  const assignments: Array<{ attachmentId: string; fieldKey: string }> = [];
  for (const field of fields) {
    if (linkedFields.has(field.fieldKey)) continue;
    const explicitlyMentioned = normalizedText.includes(field.fieldKey.toLowerCase())
      || normalizedText.includes(field.label.toLowerCase());
    if (!explicitlyMentioned && !field.required) continue;

    const matching = attachments.filter((attachment) =>
      !assignedIds.has(attachment.id)
      && field.allowedMimeTypes.some((mime) => mime.toLowerCase() === attachment.detectedMime.toLowerCase()),
    );
    if (matching.length !== 1) continue;

    const attachment = matching[0]!;
    assignedIds.add(attachment.id);
    assignments.push({ attachmentId: attachment.id, fieldKey: field.fieldKey });
  }

  return assignments;
}

export async function runGovAgentTurn(input: {
  gateState: GateState | null;
  runState: string | null;
  turn: TurnInput;
  live: LiveGovAgent;
  conversationId: string;
  correlationId: string;
  signal: AbortSignal;
  attachments: TurnAttachment[];
  availableAttachments?: TurnAttachment[];
  deps: TurnRunnerDeps;
  onEvent?: (event: StreamEvent) => void;
}): Promise<TurnBoundary> {
  ensureGovAgentSdkBootstrap();
  const {
    live,
    conversationId,
    correlationId,
    signal,
    attachments,
    availableAttachments = attachments,
    deps,
  } = input;

  const events: StreamEvent[] = [];
  const emit = (event: StreamEvent) => {
    events.push(event);
    input.onEvent?.(event);
  };

  const messages: NewSafeMessage[] = [];
  let gate: GateState = input.gateState ?? initialGateState();
  let publicState: PublicWorkflowState = "active";
  let terminal = false;
  let mutationOutcome: TurnBoundary["mutationOutcome"] = "none";
  let serializedRunState: string | null = null;
  let lastFinalOutput: unknown = "";
  let suppressFinalOutput = false;

  const finish = (overrides?: Partial<TurnBoundary>): TurnBoundary => ({
    gateState: gate,
    runState: serializedRunState,
    publicState,
    events,
    messages,
    audit: {
      action: terminal ? "turn_terminal" : "turn_pending",
      state: publicState,
      timestamp: new Date().toISOString(),
      correlationId,
    },
    terminal,
    mutationOutcome,
    ...overrides,
  });

  const failSnapshotInvalid = (): TurnBoundary => {
    publicState = "failed";
    terminal = true;
    gate = initialGateState();
    emit({ version: 1, type: "error", code: "SNAPSHOT_INVALID", retryable: false });
    return finish({ gateState: gate, runState: null });
  };

  const emitState = (state: PublicWorkflowState) => {
    if (state === publicState) return;
    publicState = state;
    emit({ version: 1, type: "state", state });
  };

  const emitPrompt = (prompt: PromptDescriptor) => {
    emit({ version: 1, type: "prompt", prompt });
  };

  const control: RunControl = {
    handoffRequested: null,
    knowledgeAnswer: null,
    attachmentAnswer: null,
    mutationOutcome: null,
  };
  const refuseUnreadableAttachmentRead = shouldRefuseUnreadableAttachmentRead({
    turn: input.turn,
    attachments,
  });
  const routeToKnowledge = input.turn.type === "message"
    && input.runState === null
    && attachments.length === 0
    && availableAttachments.length === 0
    && shouldForceKnowledgeSearch(input.turn.text);
  const routeToStatus = input.turn.type === "message"
    && input.runState === null
    && attachments.length === 0
    && shouldForceStatusLookup(input.turn.text);
  const gateRef = { current: gate };
  const built = buildGovConversationAgent({
    live,
    conversationId,
    gate: gateRef,
    attachments,
    availableAttachments,
    signal,
    sink: { emit },
    control,
    forceKnowledgeSearch: routeToKnowledge,
    forceStatusLookup: routeToStatus,
    deps: {
      dispatch: deps.dispatch,
      answerInformation: deps.answerInformation,
      mcpServerFactory: deps.mcpServerFactory,
      model: deps.model,
      readAttachments: deps.readAttachments,
      prepareAttachments: deps.prepareAttachments,
    },
  });
  const session = deps.session ?? new GovConversationSession({
    sessionId: conversationId,
    load: () => deps.loadHistory(conversationId),
  });

  const resumeWithDecision = async (
    decision: "approve" | { rejectWith: string },
  ): Promise<void> => {
    let state: RunState<unknown, never>;
    try {
      state = await RunState.fromString(built.agent as never, input.runState!);
    } catch {
      throw new SnapshotInvalidError();
    }
    const interruptions = state.getInterruptions();
    if (interruptions.length === 0) {
      throw new SnapshotInvalidError();
    }
    if (decision !== "approve") {
      for (const interruption of interruptions) {
        state.reject(interruption, { message: decision.rejectWith });
      }
    }
    await driveRun(state);
  };

  const driveRun = async (
    runInput: string | RunState<unknown, never> | AgentInputItem[],
  ): Promise<void> => {
    let stream = await run(built.agent, runInput as never, {
      stream: true,
      session,
      ...(typeof runInput === "string" ? { maxTurns: MAX_TURNS_PER_CITIZEN_TURN } : {}),
    });
    for await (const sdkEvent of stream) {
      for (const mapped of mapSdkStreamEvent(sdkEvent)) emit(mapped);
    }
    await stream.completed;
    lastFinalOutput = stream.finalOutput;

    while (stream.interruptions.length > 0) {
      const interruption = stream.interruptions[0];
      const operation =
        live.tools.find(
          (candidate) =>
            candidate.mutation && submitToolName(candidate.runtimeName) === interruption.name,
        )?.runtimeName ?? null;
      if (!operation) {
        stream.state.reject(interruption, {
          message: "Tool ini tidak tersedia untuk warga.",
        });
      } else {
        const args = parseApprovalArguments(
          (interruption as { arguments?: unknown }).arguments,
        );
        const linked = await deps.listLinkedFormAttachments({ conversationId, operation });
        const prepared = await deps.listPreparedAttachments({
          conversationId,
          operation,
          ...(gateRef.current.reviewVersion > 0
            ? { reviewVersion: gateRef.current.reviewVersion }
            : {}),
        });
        const { gate: updated, decision } = handleMutationInterruption({
          gate: gateRef.current,
          live,
          operation,
          args,
          linkedDocumentFieldKeys: linked.map((entry) => entry.fieldKey),
          preparedAttachments: prepared,
        });
        gateRef.current = updated;
        if (decision.kind === "reject") {
          emit({ version: 1, type: "tool_status", tool: toGovAgentStreamToolName(interruption.name ?? "submit"), status: "started" });
          stream.state.reject(interruption, { message: decision.message });
        } else if (decision.kind === "prompt") {
          emit({ version: 1, type: "tool_status", tool: toGovAgentStreamToolName(interruption.name ?? "submit"), status: "started" });
          emitState(decision.publicState);
          emitPrompt(decision.prompt);
          serializedRunState = serializeRunStateWithoutBinary({ toString: () => stream.state.toString() });
          return;
        } else if (decision.kind === "approve-and-resume") {
          emitState("executing_tool");
          stream.state.approve(interruption);
          const checkedArgs = gateRef.current.pendingArguments;
          if (operation && checkedArgs) {
            assertExecutionAuthorized(gateRef.current, operation, checkedArgs);
            const dispatchResult = await deps.dispatch({
              conversationId,
              live,
              operation,
              arguments: checkedArgs,
              confirmationId: gateRef.current.confirmationId ?? crypto.randomUUID(),
              reviewVersion: gateRef.current.reviewVersion,
            });
            control.mutationOutcome = dispatchResult.outcome;
            emit({
              version: 1,
              type: "tool_status",
              tool: toGovAgentStreamToolName(interruption.name ?? "submit"),
              status: dispatchResult.outcome === "submitted" ? "succeeded" : "unknown",
            });
            lastFinalOutput = dispatchResult.message;
          }
          return;
        }
      }
      stream = await run(built.agent, stream.state, { stream: true, session });
      for await (const sdkEvent of stream) {
        for (const mapped of mapSdkStreamEvent(sdkEvent)) emit(mapped);
      }
      await stream.completed;
      lastFinalOutput = stream.finalOutput;
    }
  };

  const applyDeterministicMutationGate = async (input: {
    inferred: OrderedMutationArguments;
    text: string;
    currentTurnAttachmentIds: string[];
  }): Promise<boolean> => {
    const linkedBefore = await deps.listLinkedFormAttachments({
      conversationId,
      operation: input.inferred.operation,
    });
    let prepared = await deps.listPreparedAttachments({
      conversationId,
      operation: input.inferred.operation,
    });
    const assignments = inferAttachmentAssignments({
      live,
      operation: input.inferred.operation,
      text: input.text,
      currentTurnAttachmentIds: input.currentTurnAttachmentIds,
      availableAttachments,
      linkedDocumentFieldKeys: linkedBefore.map((entry) => entry.fieldKey),
      preparedAttachments: prepared,
    });

    if (assignments.length > 0) {
      try {
        await deps.prepareAttachments({
          operation: input.inferred.operation,
          assignments,
        });
      } catch {
        // The gate below produces the safe, actionable missing-document response.
      }
      prepared = await deps.listPreparedAttachments({
        conversationId,
        operation: input.inferred.operation,
      });
    }

    const linked = await deps.listLinkedFormAttachments({
      conversationId,
      operation: input.inferred.operation,
    });
    const decision = handleMutationInterruption({
      gate: gateRef.current,
      live,
      operation: input.inferred.operation,
      args: input.inferred.arguments,
      linkedDocumentFieldKeys: linked.map((entry) => entry.fieldKey),
      preparedAttachments: prepared,
    });
    gateRef.current = decision.gate;
    gate = decision.gate;

    if (decision.decision.kind === "reject") {
      suppressFinalOutput = true;
      lastFinalOutput = "";
      messages.push(newMessage("assistant", decision.decision.message));
      return true;
    }
    if (decision.decision.kind === "prompt") {
      suppressFinalOutput = true;
      lastFinalOutput = "";
      emitState(decision.decision.publicState);
      emitPrompt(decision.decision.prompt);
      return true;
    }

    return false;
  };

  try {
    if (!refuseUnreadableAttachmentRead) await built.connect();
    try {
      let preparedForTransition: PreparedAttachment[] | undefined;
      if (gateRef.current.pendingPrompt?.kind === "consent" && gateRef.current.operation) {
        preparedForTransition = await deps.listPreparedAttachments({
          conversationId,
          operation: gateRef.current.operation,
          ...(gateRef.current.reviewVersion > 0
            ? { reviewVersion: gateRef.current.reviewVersion }
            : {}),
        });
      }
      const { gate: transitioned, transition } = transitionGate({
        gate: gateRef.current,
        live,
        turn: input.turn,
        preparedAttachments: preparedForTransition,
      });
      gateRef.current = transitioned;
      gate = transitioned;

      if (transition.kind === "invalid-turn") {
        if (transition.prompt) emitPrompt(transition.prompt);
        publicState = gateRef.current.pendingPrompt
          ? publicStateFor(gateRef.current.pendingPrompt)
          : "active";
        return finish();
      }

      if (transition.kind === "prompt") {
        emitState(transition.publicState);
        emitPrompt(transition.prompt);
        serializedRunState = input.runState;
        return finish();
      }

      if (transition.kind === "approve-and-resume") {
        emitState("executing_tool");

        // Chat replies reach this branch only after the confirmation message has
        // been accepted. Lock the persisted review immediately before dispatch,
        // regardless of whether the boundary was typed or free-chat.
        if (gateRef.current.operation && gateRef.current.reviewVersion > 0) {
          try {
            await deps.lockAttachmentReview({
              conversationId,
              operation: gateRef.current.operation,
              reviewVersion: gateRef.current.reviewVersion,
            });
          } catch (lockError) {
            // Lock failure - reload current assignments and re-prompt
            const prepared = await deps.listPreparedAttachments({
              conversationId,
              operation: gateRef.current.operation,
            });
            gateRef.current.checklist.reviewAcknowledged = false;
            gateRef.current.checklist.confirmationAccepted = false;
            gateRef.current.pendingPrompt = null;
            const { decision: reloadDecision } = handleMutationInterruption({
              gate: gateRef.current,
              live,
              operation: gateRef.current.operation,
              args: gateRef.current.pendingArguments ?? {},
              linkedDocumentFieldKeys: prepared.map((entry) => entry.fieldKey),
              preparedAttachments: prepared,
            });
            gate = gateRef.current;
            if (reloadDecision.kind === "prompt") {
              emitState(reloadDecision.publicState);
              emitPrompt(reloadDecision.prompt);
              serializedRunState = input.runState;
              return finish();
            }
            throw lockError;
          }
        }

        if (input.runState === null) {
          const directOperation = gateRef.current.operation;
          const directArguments = gateRef.current.pendingArguments;
          if (!directOperation || !directArguments) throw new SnapshotInvalidError();
          const dispatchResult = await deps.dispatch({
            conversationId,
            live,
            operation: directOperation,
            arguments: directArguments,
            confirmationId: gateRef.current.confirmationId ?? crypto.randomUUID(),
            reviewVersion: gateRef.current.reviewVersion,
          });
          control.mutationOutcome = dispatchResult.outcome;
          emit({
            version: 1,
            type: "tool_status",
            tool: toGovAgentStreamToolName(submitToolName(directOperation)),
            status: dispatchResult.outcome === "submitted" ? "succeeded" : "unknown",
          });
          lastFinalOutput = dispatchResult.message;
        } else {
          await resumeWithDecision("approve");
        }
      } else if (transition.kind === "reject-and-resume") {
        // Invalidate review on rejection/edit
        if (
          gateRef.current.operation
          && gateRef.current.reviewVersion > 0
          && gateRef.current.pendingPrompt?.kind === "review"
        ) {
          await deps.invalidateAttachmentReview({
            conversationId,
            operation: gateRef.current.operation,
            reviewVersion: gateRef.current.reviewVersion,
          }).catch(() => {});
        }
        await resumeWithDecision({ rejectWith: transition.message });
      } else {
        if (input.turn.type === "message") {
          const preservedRunState = input.runState;
          messages.push(newMessage("user", input.turn.text, [], input.turn.attachmentIds));
          const inferred = !refuseUnreadableAttachmentRead
            ? await inferOrderedMutationArguments({
              live,
              turn: input.turn,
              conversationId,
              loadHistory: deps.loadHistory,
            })
            : null;
          const deterministicHandled = inferred
            ? await applyDeterministicMutationGate({
              inferred,
              text: input.turn.text,
              currentTurnAttachmentIds: input.turn.attachmentIds,
            })
            : false;

          if (refuseUnreadableAttachmentRead) {
            messages.push(newMessage("assistant", UNREADABLE_ATTACHMENT_MESSAGE));
          } else if (!deterministicHandled && (attachments.length > 0 || availableAttachments.length > 0)) {
            const preparedInput: PreparedTurnModelInput = await buildTurnModelInput({
              text: input.turn.text,
              conversationId,
              attachments,
              availableAttachments,
              currentTurnAttachmentIds: input.turn.attachmentIds,
            });
            try {
              await driveRun(preparedInput.input as AgentInputItem[]);
            } finally {
              preparedInput.cleanup();
            }
          } else if (!deterministicHandled) {
            await driveRun(input.turn.text);
          }

          if (serializedRunState === null && gateRef.current.pendingPrompt !== null) {
            emitState(publicStateFor(gateRef.current.pendingPrompt));
            serializedRunState = preservedRunState;
          }
        }
      }

      if (serializedRunState !== null) {
        return finish();
      }

      if (control.handoffRequested) {
        emit({ version: 1, type: "prompt", prompt: { kind: "handoff", reason: control.handoffRequested.reason } });
        emitState("handoff");
        terminal = true;
      } else if (control.mutationOutcome === "submitted") {
        emit({ version: 1, type: "tool_status", tool: toGovAgentStreamToolName(gateRef.current.operation ?? "submit"), status: "succeeded" });
        emitState("completed");
        terminal = true;
        mutationOutcome = "known";
      } else if (control.mutationOutcome === "handoff") {
        emit({ version: 1, type: "tool_status", tool: toGovAgentStreamToolName(gateRef.current.operation ?? "submit"), status: "unknown" });
        emit({ version: 1, type: "error", code: "MUTATION_UNKNOWN", retryable: false });
        emit({ version: 1, type: "prompt", prompt: { kind: "handoff", reason: "Hasil pengajuan tidak dapat dipastikan; diteruskan ke petugas." } });
        emitState("handoff");
        terminal = true;
        mutationOutcome = "unknown";
      }

      const cancelled =
        transition.kind === "reject-and-resume" && control.mutationOutcome === null && !control.handoffRequested;
      if (cancelled) {
        emitState("completed");
        terminal = true;
      }

      const assistantText = suppressFinalOutput
        ? ""
        : control.knowledgeAnswer?.text
          || (typeof lastFinalOutput === "string" ? lastFinalOutput : "");

      const citations: NewSafeMessage["citations"] = [];

      if (control.attachmentAnswer?.citations) {
        citations.push(...control.attachmentAnswer.citations);
      }
      if (control.knowledgeAnswer?.citations) {
        citations.push(...control.knowledgeAnswer.citations);
      }

      if (assistantText.trim().length > 0 || citations.length > 0) {
        messages.push(
          newMessage("assistant", assistantText, citations),
        );
      }

      if (terminal || cancelled) {
        gate = initialGateState();
        gateRef.current = gate;
      }
      return finish();
    } finally {
      await built.close();
    }
  } catch (error) {
    if (error instanceof SnapshotInvalidError) {
      return failSnapshotInvalid();
    }
    if (error instanceof MaxTurnsExceededError || error instanceof ModelRefusalError) {
      emit({ version: 1, type: "error", code: "INTERNAL_ERROR", retryable: true });
      return finish({ runState: null });
    }
    if (!isModelConnectivityError(error) && !isRetryableDependencyError(error)) {
      throw error;
    }
    if (!events.some((event) => event.type === "error" && event.code === "OLLAMA_UNAVAILABLE")) {
      emit({ version: 1, type: "error", code: "OLLAMA_UNAVAILABLE", retryable: true });
    }
    return finish({ runState: null });
  }
}

function isModelConnectivityError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return (
    message.includes("fetch") ||
    message.includes("econnrefused") ||
    message.includes("etimedout") ||
    message.includes("timeout") ||
    message.includes("connection") ||
    message.includes("socket")
  );
}

function isRetryableDependencyError(error: unknown): boolean {
  const code =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  return code === "DEPENDENCY_UNAVAILABLE"
    || message.toUpperCase().includes("DEPENDENCY_UNAVAILABLE");
}

class SnapshotInvalidError extends Error {}

function publicStateFor(prompt: PromptDescriptor): PublicWorkflowState {
  if (prompt.kind === "consent") return "awaiting_consent";
  if (prompt.kind === "review") return "awaiting_review";
  if (prompt.kind === "confirmation") return "awaiting_confirmation";
  return "active";
}

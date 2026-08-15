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
import {
  openingServiceTokenEvents,
  renderOpeningServiceRequirements,
} from "./service-requirements";
import {
  classifyGovAgentIntent,
  classifyGovAgentIntentFallback,
  INTENT_CLARIFICATION_MESSAGE,
  preferSafeGovAgentIntent,
  serviceCodeForRouting,
  shouldAttemptIntentClassification,
  type GovAgentIntent,
  type GovAgentIntentClassifier,
} from "./intent-router";
import {
  extractStatusLookupInput,
  parseStatusLookupResponse,
  renderStatusLookupResponse,
  STATUS_LOOKUP_MISSING_INPUT_MESSAGE,
} from "./status-lookup";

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
  classifyIntent?: GovAgentIntentClassifier;
  lookupStatus?: (input: {
    qualifiedName: string;
    arguments: Record<string, unknown>;
    signal: AbortSignal;
  }) => Promise<unknown>;
  dispatch: DispatchMutationFn;
  validateSubmission: (input: {
    operation: string;
    arguments: Record<string, unknown>;
    preparedAttachments: PreparedAttachment[];
    signal: AbortSignal;
  }) => Promise<
    | { status: "valid"; fingerprint: string }
    | { status: "invalid"; message: string }
    | { status: "unavailable"; message: string }
  >;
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
  }) => Promise<string | {
    message: string;
    reviewVersion?: number;
  }>;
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

function finalMutationMessage(
  result: RunControl["mutationResult"],
  modelText: string,
): string {
  if (!result) return modelText;
  if (result.outcome === "handoff") return result.message;
  if (result.outcome === "submitted" && result.ticketNumber) {
    return modelText.includes(result.ticketNumber) ? modelText : result.message;
  }
  return modelText;
}

function operationAliases(value: string): Set<string> {
  const aliases = new Set([value]);
  const separator = value.lastIndexOf("/");
  if (separator >= 0 && separator < value.length - 1) {
    aliases.add(value.slice(separator + 1));
  }
  return aliases;
}

function statusToolForRoute(
  live: LiveGovAgent,
  routedSkill?: LiveGovAgent["skills"][number],
): LiveGovAgent["tools"][number] | undefined {
  const candidates: LiveGovAgent["skills"][number][] = [
    ...(routedSkill ? [routedSkill] : []),
    ...live.skills.filter((skill) =>
      skill.runtimeMetadata?.serviceCode === "status_lookup"
      || /status|lacak|pelacakan/i.test(skill.name),
    ),
  ].filter((skill, index, skills) =>
    skills.findIndex((candidate) => candidate.id === skill.id) === index,
  );

  for (const skill of candidates) {
    const binding = skill.runtimeMetadata?.statusTool;
    if (!binding) continue;
    const aliases = operationAliases(binding);
    const tool = live.tools.find((candidate) => {
      if (!candidate.available || candidate.mutation) return false;
      const toolAliases = new Set([
        ...operationAliases(candidate.name),
        ...operationAliases(candidate.runtimeName),
      ]);
      return [...aliases].some((alias) => toolAliases.has(alias));
    });
    if (tool) return tool;
  }

  // Keep legacy installations safe: only accept the PPID status operation as
  // a fallback. Never pick an unrelated institution's generic status tool.
  return live.tools.find((tool) =>
    tool.available
    && !tool.mutation
    && /^ppid\/.*lookup_status$/i.test(tool.runtimeName),
  );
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

export async function runGovAgentTurn(input: {
  gateState: GateState | null;
  runState: string | null;
  isFirstTurn?: boolean;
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

  let routedIntent: GovAgentIntent | null = null;
  let intentRoutingAttempted = false;
  // Routing is intentionally independent of the value of conversation.version.
  // The service supplies the lifecycle flag for every production turn, so a
  // citizen can start a new service after a knowledge answer in the same
  // conversation. Legacy internal callers that omit the flag retain the
  // general-agent path. Pending consent/review/confirmation turns remain
  // owned by the gatekeeper.
  if (input.turn.type === "message" && input.isFirstTurn !== undefined) {
    const canClassifyIntent = input.runState === null
      && !input.gateState?.pendingPrompt
      && shouldAttemptIntentClassification(input.turn.text);
    if (canClassifyIntent) {
      intentRoutingAttempted = true;
      const classifyIntent = deps.classifyIntent ?? classifyGovAgentIntent;
      const fallbackIntent = classifyGovAgentIntentFallback({
        text: input.turn.text,
        live,
      });
      try {
        const candidateIntent = await classifyIntent({
          text: input.turn.text,
          live,
          model: deps.model,
          signal,
        });
        routedIntent = preferSafeGovAgentIntent(
          fallbackIntent,
          candidateIntent,
          input.turn.text,
        );
      } catch {
        routedIntent = fallbackIntent;
      }

      console.info("gov-agent intent routed", {
        correlationId,
        kind: routedIntent.kind,
        source: routedIntent.source,
        confidence: routedIntent.confidence,
        serviceCode: routedIntent.skill ? serviceCodeForRouting(routedIntent.skill) : null,
      });

      if (routedIntent.kind === "service_start" && routedIntent.skill) {
        const content = renderOpeningServiceRequirements(live, routedIntent.skill);
        messages.push(
          newMessage("user", input.turn.text, [], input.turn.attachmentIds),
          newMessage("assistant", content),
        );
        for (const event of openingServiceTokenEvents(content)) emit(event);
        return finish();
      }

      // Ambiguity is an explicit terminal route for this turn. Do not let a
      // generic conversation agent turn uncertainty into an unsupported
      // knowledge answer or an accidental workflow/tool invocation.
      if (
        routedIntent.kind === "ambiguous"
        && input.turn.type === "message"
        && input.runState === null
        && attachments.length === 0
        && availableAttachments.length === 0
      ) {
        const content = INTENT_CLARIFICATION_MESSAGE;
        messages.push(
          newMessage("user", input.turn.text, [], input.turn.attachmentIds),
          newMessage("assistant", content),
        );
        for (const event of openingServiceTokenEvents(content)) emit(event);
        return finish();
      }
    }
  }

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
    mutationResult: null,
  };
  const refuseUnreadableAttachmentRead = shouldRefuseUnreadableAttachmentRead({
    turn: input.turn,
    attachments,
  });
  const routeToKnowledge = input.turn.type === "message"
    && input.runState === null
    && attachments.length === 0
    && availableAttachments.length === 0
    && (routedIntent?.kind === "knowledge_question"
      || (!intentRoutingAttempted
        && !input.gateState?.pendingPrompt
        && shouldForceKnowledgeSearch(input.turn.text)));
  const routeToStatus = input.turn.type === "message"
    && input.runState === null
    && attachments.length === 0
    && (routedIntent?.kind === "status_lookup"
      || (!intentRoutingAttempted
        && !input.gateState?.pendingPrompt
      && shouldForceStatusLookup(input.turn.text)));
  const selectedStatusTool = statusToolForRoute(live, routedIntent?.skill ?? undefined);

  // Status is a read-only institutional lookup, so the final wording must not
  // be regenerated by the language model. Call PPID directly and render only
  // the validated payload, preserving the exact ticket returned by PPID.
  if (routeToStatus && input.turn.type === "message" && deps.lookupStatus) {
    const userMessage = newMessage("user", input.turn.text, [], input.turn.attachmentIds);
    messages.push(userMessage);
    const lookupInput = extractStatusLookupInput(input.turn.text);
    if (!lookupInput) {
      const content = STATUS_LOOKUP_MISSING_INPUT_MESSAGE;
      messages.push(newMessage("assistant", content));
      for (const event of openingServiceTokenEvents(content)) emit(event);
      return finish();
    }

    const statusTool = selectedStatusTool;
    if (!statusTool) {
      const content = "Tool status PPID belum tersedia pada runtime ini.";
      messages.push(newMessage("assistant", content));
      for (const event of openingServiceTokenEvents(content)) emit(event);
      return finish();
    }

    const streamToolName = toGovAgentStreamToolName(statusTool.name);
    emit({ version: 1, type: "tool_status", tool: streamToolName, status: "started" });
    try {
      const rawResult = await deps.lookupStatus({
        qualifiedName: statusTool.runtimeName,
        arguments: lookupInput,
        signal,
      });
      const response = parseStatusLookupResponse(rawResult);
      if (response.kind === "error") {
        emit({ version: 1, type: "tool_status", tool: streamToolName, status: "failed" });
      } else {
        emit({ version: 1, type: "tool_status", tool: streamToolName, status: "succeeded" });
      }
      const content = renderStatusLookupResponse(response);
      messages.push(newMessage("assistant", content));
      for (const event of openingServiceTokenEvents(content)) emit(event);
      return finish();
    } catch {
      emit({ version: 1, type: "tool_status", tool: streamToolName, status: "failed" });
      const content = "Maaf, status permohonan belum dapat diambil dari sistem PPID saat ini.";
      messages.push(newMessage("assistant", content));
      for (const event of openingServiceTokenEvents(content)) emit(event);
      return finish();
    }
  }

  const gateRef = { current: gate };
  const submitToolNames = new Set(
    live.tools
      .filter((tool) => tool.available && tool.mutation)
      .map((tool) => submitToolName(tool.runtimeName)),
  );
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
      for (const mapped of mapSdkStreamEvent(sdkEvent, { submitToolNames })) emit(mapped);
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
        const prepared = await deps.listPreparedAttachments({
          conversationId,
          operation,
          ...(gateRef.current.reviewVersion > 0
            ? { reviewVersion: gateRef.current.reviewVersion }
            : {}),
        });
        const validation = await deps.validateSubmission({
          operation,
          arguments: args,
          preparedAttachments: prepared,
          signal,
        });
        if (validation.status !== "valid") {
          stream.state.reject(interruption, { message: validation.message });
          stream = await run(built.agent, stream.state, { stream: true, session });
          for await (const sdkEvent of stream) {
            for (const mapped of mapSdkStreamEvent(sdkEvent, { submitToolNames })) emit(mapped);
          }
          await stream.completed;
          lastFinalOutput = stream.finalOutput;
          continue;
        }
        const linked = await deps.listLinkedFormAttachments({ conversationId, operation });
        const { gate: updated, decision } = handleMutationInterruption({
          gate: gateRef.current,
          live,
          operation,
          args,
          linkedDocumentFieldKeys: linked.map((entry) => entry.fieldKey),
          preparedAttachments: prepared,
          validationFingerprint: validation.fingerprint,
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
          if (gateRef.current.operation && gateRef.current.reviewVersion > 0) {
            await deps.lockAttachmentReview({
              conversationId,
              operation: gateRef.current.operation,
              reviewVersion: gateRef.current.reviewVersion,
            });
          }
          stream.state.approve(interruption);
          // The approved interruption is resumed through the SDK so the
          // submit tool's execute function dispatches the MCP call and returns
          // its result to the model. A validation_failed result is therefore a
          // normal tool turn: the model can correct the arguments and emit a
          // fresh submit call, while the safety gate will re-review changed
          // arguments before the next mutation.
        }
      }
      stream = await run(built.agent, stream.state, { stream: true, session });
      for await (const sdkEvent of stream) {
        for (const mapped of mapSdkStreamEvent(sdkEvent, { submitToolNames })) emit(mapped);
      }
      await stream.completed;
      lastFinalOutput = stream.finalOutput;
    }
  };

  try {
    if (!refuseUnreadableAttachmentRead) await built.connect();
    try {
      let preparedForTransition: PreparedAttachment[] | undefined;
      if (
        (gateRef.current.pendingPrompt?.kind === "review_consent"
          || gateRef.current.pendingPrompt?.kind === "consent")
        && gateRef.current.operation
      ) {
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

        // Chat replies reach this branch only after the review summary has been
        // accepted. Lock the persisted review immediately before dispatch,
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
            gateRef.current.checklist.consentRecorded = false;
            gateRef.current.checklist.confirmationAccepted = false;
            gateRef.current.consentId = null;
            gateRef.current.pendingPrompt = null;
            gateRef.current.validationFingerprint = null;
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

        if (input.runState === null) throw new SnapshotInvalidError();
        await resumeWithDecision("approve");
      } else if (transition.kind === "reject-and-resume") {
        // Invalidate review on rejection/edit.
        if (
          gateRef.current.operation
          && gateRef.current.reviewVersion > 0
          && (
            gateRef.current.pendingPrompt?.kind === "review"
            || gateRef.current.pendingPrompt?.kind === "review_consent"
          )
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

          if (refuseUnreadableAttachmentRead) {
            messages.push(newMessage("assistant", UNREADABLE_ATTACHMENT_MESSAGE));
          } else if (attachments.length > 0 || availableAttachments.length > 0) {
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
          } else {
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

      const modelText = typeof lastFinalOutput === "string" ? lastFinalOutput : "";
      const assistantText = control.knowledgeAnswer?.text
        || finalMutationMessage(control.mutationResult, modelText);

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
  if (prompt.kind === "consent" || prompt.kind === "review_consent") return "awaiting_consent";
  if (prompt.kind === "review") return "awaiting_review";
  if (prompt.kind === "confirmation") return "awaiting_confirmation";
  return "active";
}

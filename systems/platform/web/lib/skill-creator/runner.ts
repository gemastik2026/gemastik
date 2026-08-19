import "server-only";

import {
  MaxTurnsExceededError,
  ModelRefusalError,
  run as sdkRun,
  type Model,
} from "@openai/agents";
import { randomUUID } from "node:crypto";
import { validateSkillWorkingFiles } from "@/lib/skills/validator";
import { ensureCreatorAgentsSdkBootstrap } from "@/lib/gov-agent/sdk-bootstrap";
import {
  CREATOR_PROTOCOL_VERSION,
  creatorEventEnvelopeSchema,
  creatorRunRequestSchema,
  type CreatorContextItem,
  type CreatorEventEnvelope,
  type CreatorEventPayloadByType,
  type CreatorEventType,
  type CreatorEvaluationResult,
  type CreatorIntent,
  type CreatorRunRequest,
  type CreatorStatus,
  type CreatorTestCase,
} from "./contracts";
import {
  buildCreatorAgent,
  type BuiltCreatorAgent,
  type CreatorRunContext,
} from "./agent-factory";
import { CreatorMemorySession } from "./session";
import {
  errorCodeOf,
  creatorTestCasesFingerprint,
  isAbortError,
  sanitizeCreatorValue,
  snapshotWorkingFiles,
  type CreatorToolEvent,
  type CreatorToolPorts,
} from "./tools";
import type { PinnedCreatorWorkflow } from "./workflow";
import {
  CreatorWorkspaceError,
  type CreatorSessionInfo,
  type CreatorWorkspaceManager,
  type CreatorWorkspaceSnapshot,
} from "./workspace-contracts";
import type { ResourceScope, SkillValidationResult } from "@/lib/skills/types";

const MAX_CREATOR_TURNS = 12;

export type CreatorOperationResult = {
  status: CreatorStatus;
  continue: boolean;
  snapshot: CreatorWorkspaceSnapshot;
  workspaceVersion: number;
  validation: SkillValidationResult | null;
  testCases: CreatorTestCase[];
  evaluationResults: CreatorEvaluationResult[];
  contextItems: CreatorContextItem[];
};

type StreamEvent = {
  type?: unknown;
  name?: unknown;
  data?: unknown;
  item?: unknown;
};

type CreatorSdkStream = AsyncIterable<StreamEvent> & {
  completed: Promise<void>;
  finalOutput?: unknown;
  interruptions?: unknown[];
};

export type CreatorRunnerDeps = {
  buildAgent?: typeof buildCreatorAgent;
  run?: (
    agent: BuiltCreatorAgent["agent"],
    input: string,
    options: { stream: true; session: CreatorMemorySession; maxTurns: number; signal: AbortSignal },
  ) => Promise<CreatorSdkStream>;
};

export type RunCreatorAgentInput = {
  session: CreatorSessionInfo;
  request: CreatorRunRequest;
  workflow: PinnedCreatorWorkflow;
  ports: CreatorToolPorts;
  manager: CreatorWorkspaceManager;
  sdkSession?: CreatorMemorySession;
  model?: Model;
  runnerDeps?: CreatorRunnerDeps;
  signal: AbortSignal;
  actorId: string;
  scope: ResourceScope;
};

export type CreatorEventBody = {
  [K in CreatorEventType]: { type: K } & CreatorEventPayloadByType[K];
}[CreatorEventType];

function textFromUnknown(value: unknown, depth = 0): string {
  if (depth > 4 || value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((entry) => textFromUnknown(entry, depth + 1)).join("");
  if (typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  for (const key of ["text", "output_text", "content", "output", "message"]) {
    const text = textFromUnknown(record[key], depth + 1);
    if (text.length > 0) return text;
  }
  return "";
}

function toolNameOf(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const rawItem = (item as { rawItem?: unknown }).rawItem;
  const source = rawItem && typeof rawItem === "object" ? rawItem : item;
  const name = (source as { name?: unknown }).name;
  return typeof name === "string" ? name : null;
}

function runInputText(
  request: CreatorRunRequest,
  snapshot: CreatorWorkspaceSnapshot,
  validation: SkillValidationResult,
  intent: CreatorIntent,
): string {
  const safeContext = sanitizeCreatorValue(request.context) as CreatorContextItem[];
  const safeTranscript = sanitizeCreatorValue(request.transcript) as unknown[];
  return [
    "CREATOR OPERATION",
    `Mode: ${request.mode}`,
    `Run reason: ${request.runReason}`,
    `Creator target intent: ${intent}`,
    `Workspace version: ${snapshot.workspaceVersion}`,
    `Workspace root checksum: ${snapshot.rootChecksum}`,
    `Files: ${snapshot.files.map((file) => `${file.path} (${file.byteSize} bytes)`).join(", ")}`,
    `Validation status: ${validation.status}`,
    `Transcript: ${JSON.stringify(safeTranscript)}`,
    `Context: ${JSON.stringify(safeContext)}`,
    request.boundaryInstruction
      ? `Admin instruction: ${request.boundaryInstruction}`
      : "Automatic continuation: lanjutkan quality loop dari ledger server. Periksa paket terbaru, panggil run_validation, lalu run_behavioral_evaluation untuk seluruh kasus uji aktif. Jika ada kegagalan, perbaiki dengan exec_shell dan ulangi urutan validasi-evaluasi; panggil report_ready hanya setelah semua bukti segar dan lulus.",
  ].join("\n");
}

function creatorErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ModelRefusalError) return "Provider menolak menyelesaikan operasi Creator.";
  if (error instanceof MaxTurnsExceededError) return "Operasi Creator mencapai batas turn yang diizinkan.";
  return sanitizeCreatorValue(errorCodeOf(error, fallback)) as string;
}

function isCreatorToolTransportMessage(text: string): boolean {
  try {
    const value = JSON.parse(text) as { kind?: unknown; status?: unknown };
    return value !== null
      && typeof value === "object"
      && typeof value.kind === "string"
      && ["executed", "denied", "failed", "waiting_admin", "ready"].includes(value.kind)
      && typeof value.status === "string";
  } catch {
    return false;
  }
}

function errorSubsystem(error: unknown): Extract<CreatorEventBody, { type: "error" }>["subsystem"] {
  return error instanceof CreatorWorkspaceError ? "workflow" : "provider";
}

function terminalStatus(context: CreatorRunContext, sawToolCall: boolean): { status: CreatorStatus; continue: boolean } {
  if (context.terminalIntent?.kind === "waiting_admin") return { status: "waiting_admin", continue: false };
  if (context.terminalIntent?.kind === "ready") return { status: "ready", continue: false };
  // A model response without a tool call is a conversational checkpoint, not
  // a reason for the browser to spin another automatic boundary forever. The
  // admin can provide the missing detail in the next explicit instruction.
  return sawToolCall
    ? { status: "running", continue: true }
    : { status: "waiting_admin", continue: false };
}

/**
 * Runs one Creator operation through the Agents SDK. The SDK owns model turns,
 * tool sequencing, session history, and cancellation; the domain registry
 * remains the authority for workspace and capability side effects.
 */
export async function* runCreatorAgent(
  input: RunCreatorAgentInput,
): AsyncGenerator<CreatorEventEnvelope, CreatorOperationResult> {
  const operationId = input.request.operationId;
  const createdAt = new Date().toISOString();
  let sequence = 0;
  let latestSnapshot = input.session.snapshot;
  let latestValidation: SkillValidationResult | null = null;
  let latestTestCases = input.request.testCases;
  let latestEvaluationResults = input.request.evaluationResults;
  let latestContextItems = [...input.request.context];

  const emit = (body: CreatorEventBody): CreatorEventEnvelope => {
    let safeBody: CreatorEventBody = body;
    if (body.type === "assistant_message") {
      safeBody = { ...body, content: sanitizeCreatorValue(body.content) as string };
    } else if (body.type === "activity_completed") {
      safeBody = { ...body, result: sanitizeCreatorValue(body.result) as Record<string, unknown> };
    } else if (body.type === "evaluation_result") {
      safeBody = sanitizeCreatorValue(body) as CreatorEventBody;
    }
    return creatorEventEnvelopeSchema.parse({
      ...safeBody,
      version: CREATOR_PROTOCOL_VERSION,
      eventId: randomUUID(),
      sessionId: input.request.sessionId,
      sequence: sequence++,
      operationId,
      createdAt,
    });
  };

  const result: CreatorOperationResult = {
    status: "running",
    continue: true,
    snapshot: latestSnapshot,
    workspaceVersion: latestSnapshot.workspaceVersion,
    validation: null,
    testCases: latestTestCases,
    evaluationResults: latestEvaluationResults,
    contextItems: latestContextItems,
  };

  const finish = async function* (
    status: CreatorStatus,
    continueFlag: boolean,
  ): AsyncGenerator<CreatorEventEnvelope, CreatorOperationResult> {
    result.status = status;
    result.continue = continueFlag;
    result.snapshot = latestSnapshot;
    result.workspaceVersion = latestSnapshot.workspaceVersion;
    result.validation = latestValidation;
    result.testCases = latestTestCases;
    result.evaluationResults = latestEvaluationResults;
    result.contextItems = latestContextItems;
    yield emit({
      type: "operation_completed",
      continue: continueFlag,
      workspaceVersion: latestSnapshot.workspaceVersion,
      snapshot: latestSnapshot,
      rootChecksum: latestSnapshot.rootChecksum,
    });
    return result;
  };

  const parsed = creatorRunRequestSchema.safeParse(input.request);
  if (!parsed.success) {
    yield emit({ type: "error", code: "CREATOR_REQUEST_INVALID", message: "Permintaan Creator tidak valid.", retryable: false, subsystem: "workflow" });
    return yield* finish("error", false);
  }
  const request = parsed.data;
  const intent: CreatorIntent = input.session.target.skillId === null ? "create" : "edit";

  if (input.signal.aborted) {
    yield emit({ type: "stopped", reason: "admin" });
    return yield* finish("stopped", false);
  }

  try {
    const current = await input.manager.getSession({ actorId: input.actorId, scope: input.scope, sessionId: request.sessionId });
    latestSnapshot = current.snapshot;
    if (current.snapshot.workspaceVersion !== request.expectedWorkspaceVersion) {
      yield emit({ type: "error", code: "CREATOR_WORKSPACE_CONFLICT", message: "Versi workspace sudah berubah.", retryable: false, subsystem: "workflow" });
      return yield* finish("error", false);
    }
  } catch (error) {
    if (input.signal.aborted || isAbortError(error)) {
      yield emit({ type: "stopped", reason: "admin" });
      return yield* finish("stopped", false);
    }
    yield emit({ type: "error", code: errorCodeOf(error, "CREATOR_SESSION_GONE"), message: "Sesi workspace tidak tersedia.", retryable: false, subsystem: "workflow" });
    return yield* finish("error", false);
  }

  const quality = input.manager.getQualityLedger?.({
    actorId: input.actorId,
    scope: input.scope,
    sessionId: request.sessionId,
  });
  if (quality !== undefined) {
    latestTestCases = quality.testCases.length > 0 ? quality.testCases : request.testCases;
    const fingerprint = creatorTestCasesFingerprint(latestTestCases);
    latestEvaluationResults = quality.evaluation !== null
      && quality.evaluation.rootChecksum === latestSnapshot.rootChecksum
      && quality.evaluation.testFingerprint === fingerprint
      ? quality.evaluation.results
      : request.evaluationResults;
    if (quality.validation !== null && quality.validation.rootChecksum === latestSnapshot.rootChecksum) {
      latestValidation = quality.validation.result;
    }
  }

  const packageValidation = validateSkillWorkingFiles(snapshotWorkingFiles(latestSnapshot));
  if (packageValidation.status === "invalid") {
    yield emit({ type: "error", code: "CREATOR_WORKING_TREE_INVALID", message: "Snapshot workspace tidak valid.", retryable: false, subsystem: "workflow" });
    return yield* finish("error", false);
  }
  latestValidation = packageValidation;

  // Creating a session is not an instruction to let the model act. The UI
  // uses one empty boundary as a handshake; park it at an admin checkpoint so
  // a provider cannot invent edits before the admin has described the goal.
  if (request.runReason === "handshake") {
    yield emit({
      type: "session_started",
      mode: request.mode,
      workflowRevisionId: input.session.workflowRevisionId,
    });
    return yield* finish("waiting_admin", false);
  }

  const sdkSession = input.sdkSession
    ?? input.manager.getAgentSession?.({ actorId: input.actorId, scope: input.scope, sessionId: request.sessionId })
    ?? new CreatorMemorySession(request.sessionId);
  const queuedToolEvents: CreatorToolEvent[] = [];
  let sawToolProgress = false;
  const context: CreatorRunContext = {
    actorId: input.actorId,
    scope: input.scope,
    signal: input.signal,
    sessionId: request.sessionId,
    workspaceVersion: latestSnapshot.workspaceVersion,
    snapshot: latestSnapshot,
    validation: packageValidation,
    testCases: latestTestCases,
    evaluationResults: latestEvaluationResults,
    target: { skillId: input.session.target.skillId, baselineRevisionId: input.session.target.baselineRevisionId },
    terminalIntent: null,
    contextItems: [...request.context],
    emit: (event) => {
      if (["working_files_changed", "test_cases_defined", "validation_result", "evaluation_result"].includes(event.type)) {
        sawToolProgress = true;
      }
      queuedToolEvents.push(event);
    },
  };

  const deps = input.runnerDeps ?? {};
  const buildAgent = deps.buildAgent ?? buildCreatorAgent;
  const run = deps.run ?? (sdkRun as unknown as CreatorRunnerDeps["run"]);
  let assistantOutput = "";
  let sawToolCall = false;
  try {
    if (!deps.run && !deps.buildAgent) ensureCreatorAgentsSdkBootstrap();
    const built = buildAgent({
      workflow: input.workflow,
      ports: input.ports,
      runContext: context,
      mode: request.mode,
      intent,
      boundaryInstruction: request.boundaryInstruction,
      model: input.model,
    });
    const stream = await run!(built.agent, runInputText(request, latestSnapshot, packageValidation, intent), {
      stream: true,
      session: sdkSession,
      maxTurns: MAX_CREATOR_TURNS,
      signal: input.signal,
    });

    for await (const sdkEvent of stream) {
      const candidate = sdkEvent as StreamEvent;
      if (candidate.type === "raw_model_stream_event") {
        const data = candidate.data as { delta?: unknown } | undefined;
        const delta = textFromUnknown(data?.delta);
        if (delta) assistantOutput += delta;
      }
      if (candidate.type === "run_item_stream_event" && candidate.name === "message_output_created") {
        const text = textFromUnknown(candidate.item);
        if (text) assistantOutput += text;
      }
      if (candidate.type === "run_item_stream_event" && candidate.name === "tool_called") {
        sawToolCall = true;
      }
      while (queuedToolEvents.length > 0) {
        const event = queuedToolEvents.shift()!;
        yield emit(event);
      }
    }
    await stream.completed;
    const finalText = textFromUnknown(stream.finalOutput);
    if (finalText && assistantOutput.trim().length === 0) assistantOutput = finalText;
    // Tool results are transport JSON for the model, not admin-facing prose.
    // Terminal tool results in particular must never be copied into the chat.
    if (
      context.terminalIntent === null
      && assistantOutput.trim().length > 0
      && !isCreatorToolTransportMessage(assistantOutput.trim())
    ) {
      yield emit({ type: "assistant_message", messageId: randomUUID(), content: assistantOutput.trim().slice(0, 32_000) });
    }
    while (queuedToolEvents.length > 0) yield emit(queuedToolEvents.shift()!);

    latestValidation = context.validation;
    latestTestCases = context.testCases;
    latestEvaluationResults = context.evaluationResults;
    latestContextItems = context.contextItems ?? latestContextItems;
    try {
      const current = await input.manager.getSession({ actorId: input.actorId, scope: input.scope, sessionId: request.sessionId });
      latestSnapshot = current.snapshot;
    } catch (error) {
      if (input.signal.aborted || isAbortError(error)) {
        yield emit({ type: "stopped", reason: "admin" });
        return yield* finish("stopped", false);
      }
      yield emit({ type: "error", code: errorCodeOf(error, "CREATOR_SESSION_GONE"), message: "Sesi workspace tidak tersedia.", retryable: false, subsystem: "workflow" });
      return yield* finish("error", false);
    }
    const terminal = terminalStatus(context, sawToolCall);
    return yield* finish(terminal.status, terminal.continue);
  } catch (error) {
    while (queuedToolEvents.length > 0) yield emit(queuedToolEvents.shift()!);
    if (input.signal.aborted || isAbortError(error)) {
      yield emit({ type: "stopped", reason: "admin" });
      return yield* finish("stopped", false);
    }
    // A tool may have promoted files before the provider failed. Refresh the
    // server-owned session so the terminal snapshot (and a queued admin
    // boundary on the client) carries the promoted workspace version instead
    // of the pre-tool version that entered this operation.
    try {
      const current = await input.manager.getSession({ actorId: input.actorId, scope: input.scope, sessionId: request.sessionId });
      latestSnapshot = current.snapshot;
    } catch (refreshError) {
      if (input.signal.aborted || isAbortError(refreshError)) {
        yield emit({ type: "stopped", reason: "admin" });
        return yield* finish("stopped", false);
      }
    }
    latestValidation = context.validation;
    latestTestCases = context.testCases;
    latestEvaluationResults = context.evaluationResults;
    latestContextItems = context.contextItems ?? latestContextItems;
    if (error instanceof MaxTurnsExceededError && sawToolProgress) {
      // The logical loop is intentionally unbounded across browser boundaries.
      // A single SDK operation remains bounded, then the client starts the next
      // automatic continuation with the server-owned session and quality ledger.
      // The context ledger is the reliable progress signal: some providers do
      // not emit a normalized `tool_called` stream item even though a tool has
      // already promoted files or quality evidence.
      return yield* finish("running", true);
    }
    const code = error instanceof MaxTurnsExceededError
      ? "CREATOR_MAX_TURNS"
      : error instanceof ModelRefusalError
        ? "CREATOR_PROVIDER_REFUSAL"
        : errorCodeOf(error, "CREATOR_PROVIDER_FAILURE");
    yield emit({
      type: "error",
      code,
      message: creatorErrorMessage(error, "Gagal menghubungi provider model."),
      retryable: code !== "CREATOR_WORKSPACE_CONFLICT",
      subsystem: errorSubsystem(error),
    });
    return yield* finish("error", false);
  }
}

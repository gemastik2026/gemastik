import { randomUUID } from "node:crypto";
import { validateSkillWorkingFiles } from "@/lib/skills/validator";
import type { ResourceScope, SkillValidationResult } from "@/lib/skills/types";
import {
  CREATOR_PROTOCOL_VERSION,
  creatorEventEnvelopeSchema,
  creatorRunRequestSchema,
  type CreatorContextItem,
  type CreatorEventEnvelope,
  type CreatorEventPayloadByType,
  type CreatorEventType,
  type CreatorEvaluationResult,
  type CreatorRunRequest,
  type CreatorStatus,
  type CreatorTestCase,
} from "./contracts";
import type { CreatorModelPort, CreatorModelTurn } from "./model";
import { errorCodeOf, isAbortError, sanitizeCreatorValue, snapshotWorkingFiles, type CreatorToolRegistry } from "./tools";
import type { PinnedCreatorWorkflow } from "./workflow";
import {
  CreatorWorkspaceError,
  type CreatorSessionInfo,
  type CreatorWorkspaceManager,
  type CreatorWorkspaceSnapshot,
} from "./workspace-contracts";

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

export type RunCreatorOperationInput = {
  session: CreatorSessionInfo;
  request: CreatorRunRequest;
  workflow: PinnedCreatorWorkflow;
  model: CreatorModelPort;
  tools: CreatorToolRegistry;
  manager: CreatorWorkspaceManager;
  signal: AbortSignal;
  actorId: string;
  scope: ResourceScope;
};

export type CreatorEventBody = {
  [K in CreatorEventType]: { type: K } & CreatorEventPayloadByType[K];
}[CreatorEventType];

export async function* runCreatorOperation(
  input: RunCreatorOperationInput,
): AsyncGenerator<CreatorEventEnvelope, CreatorOperationResult> {
  const operationId = input.request.operationId;
  const createdAt = new Date().toISOString();
  let sequence = 0;

  const emit = (body: CreatorEventBody): CreatorEventEnvelope => {
    let safeBody: CreatorEventBody = body;
    if (body.type === "activity_completed") {
      safeBody = {
        ...body,
        result: sanitizeCreatorValue(body.result) as Record<string, unknown>,
      };
    } else if (body.type === "evaluation_result") {
      safeBody = sanitizeCreatorValue(body) as CreatorEventBody;
    }
    const envelope = {
      ...safeBody,
      version: CREATOR_PROTOCOL_VERSION,
      eventId: randomUUID(),
      sessionId: input.request.sessionId,
      sequence: sequence++,
      operationId,
      createdAt,
    } as CreatorEventEnvelope;
    return creatorEventEnvelopeSchema.parse(envelope);
  };

  let latestSnapshot: CreatorWorkspaceSnapshot = input.session.snapshot;

  const result: CreatorOperationResult = {
    status: "running",
    continue: true,
    snapshot: input.session.snapshot,
    workspaceVersion: input.session.snapshot.workspaceVersion,
    validation: null,
    testCases: input.request.testCases,
    evaluationResults: input.request.evaluationResults,
    contextItems: input.request.context,
  };

  const finish = async function* (
    status: CreatorStatus,
    continueFlag: boolean,
    snapshot: CreatorWorkspaceSnapshot = latestSnapshot,
  ): AsyncGenerator<CreatorEventEnvelope, CreatorOperationResult> {
    result.status = status;
    result.continue = continueFlag;
    result.snapshot = snapshot;
    result.workspaceVersion = snapshot.workspaceVersion;
    yield emit({
      type: "operation_completed",
      continue: continueFlag,
      workspaceVersion: snapshot.workspaceVersion,
      snapshot,
      rootChecksum: snapshot.rootChecksum,
    });
    return result;
  };

  const parsed = creatorRunRequestSchema.safeParse(input.request);
  if (!parsed.success) {
    yield emit({
      type: "error",
      code: "CREATOR_REQUEST_INVALID",
      message: "Permintaan Creator tidak valid.",
      retryable: false,
      subsystem: "workflow",
    });
    return yield* finish("error", false);
  }
  const request = parsed.data;

  if (input.signal.aborted) {
    yield emit({ type: "stopped", reason: "admin" });
    return yield* finish("stopped", false);
  }

  let session: CreatorSessionInfo;
  try {
    session = await input.manager.getSession({
      actorId: input.actorId,
      scope: input.scope,
      sessionId: request.sessionId,
    });
  } catch (error) {
    if (input.signal.aborted || isAbortError(error)) {
      yield emit({ type: "stopped", reason: "admin" });
      return yield* finish("stopped", false);
    }
    if (error instanceof CreatorWorkspaceError) {
      yield emit({
        type: "error",
        code: error.code,
        message: "Sesi workspace tidak tersedia.",
        retryable: false,
        subsystem: "workflow",
      });
      return yield* finish("error", false);
    }
    yield emit({
      type: "error",
      code: errorCodeOf(error, "CREATOR_SESSION_GONE"),
      message: "Sesi workspace tidak tersedia.",
      retryable: false,
      subsystem: "workflow",
    });
    return yield* finish("error", false);
  }
  latestSnapshot = session.snapshot;

  if (session.snapshot.workspaceVersion !== request.expectedWorkspaceVersion) {
    yield emit({
      type: "error",
      code: "CREATOR_WORKSPACE_CONFLICT",
      message: "Versi workspace sudah berubah.",
      retryable: false,
      subsystem: "workflow",
    });
    return yield* finish("error", false);
  }

  const packageValidation = validateSkillWorkingFiles(snapshotWorkingFiles(session.snapshot));
  if (packageValidation.status === "invalid") {
    yield emit({
      type: "error",
      code: "CREATOR_WORKING_TREE_INVALID",
      message: "Snapshot workspace tidak valid.",
      retryable: false,
      subsystem: "workflow",
    });
    return yield* finish("error", false);
  }
  result.validation = packageValidation;

  if (input.signal.aborted) {
    yield emit({ type: "stopped", reason: "admin" });
    return yield* finish("stopped", false);
  }

  let turn: CreatorModelTurn;
  try {
    turn = await input.model.decide({
      request,
      workflow: input.workflow,
      snapshot: latestSnapshot,
      validation: packageValidation,
      tools: input.tools.definitions,
      signal: input.signal,
    });
  } catch (error) {
    if (input.signal.aborted || isAbortError(error)) {
      yield emit({ type: "stopped", reason: "admin" });
      return yield* finish("stopped", false);
    }
    yield emit({
      type: "error",
      code: "CREATOR_PROVIDER_FAILURE",
      message: "Gagal menghubungi provider model.",
      retryable: true,
      subsystem: "provider",
    });
    return yield* finish("error", false);
  }

  const assistantContent = turn.assistantContent.trim();
  if (assistantContent.length > 0) {
    yield emit({
      type: "assistant_message",
      messageId: randomUUID(),
      content: assistantContent.slice(0, 32_000),
    });
  }

  if (turn.toolCalls.length > 1) {
    yield emit({
      type: "error",
      code: "CREATOR_MULTIPLE_TOOL_CALLS",
      message: "Model meminta lebih dari satu tool dalam satu batas operasi.",
      retryable: false,
      subsystem: "workflow",
    });
    return yield* finish("error", false);
  }

  if (turn.toolCalls.length === 0) {
    return yield* finish("running", true);
  }

  const [call] = turn.toolCalls;
  let execution;
  try {
    execution = await input.tools.execute(call, {
      actorId: input.actorId,
      scope: input.scope,
      signal: input.signal,
      sessionId: request.sessionId,
      workspaceVersion: latestSnapshot.workspaceVersion,
      snapshot: latestSnapshot,
      validation: result.validation,
      testCases: result.testCases,
      evaluationResults: result.evaluationResults,
      target: {
        skillId: session.target.skillId,
        baselineRevisionId: session.target.baselineRevisionId,
      },
    });
  } catch (error) {
    if (input.signal.aborted || isAbortError(error)) {
      yield emit({ type: "stopped", reason: "admin" });
      return yield* finish("stopped", false);
    }
    if (error instanceof CreatorWorkspaceError) {
      yield emit({
        type: "error",
        code: error.code,
        message: "Workspace sesi tidak dapat digunakan untuk operasi ini.",
        retryable: false,
        subsystem: "workflow",
      });
      return yield* finish("error", false);
    }
    yield emit({
      type: "error",
      code: "CREATOR_TOOL_ARGUMENTS_INVALID",
      message: "Argumen tool Creator tidak valid.",
      retryable: false,
      subsystem: "workflow",
    });
    return yield* finish("error", false);
  }

  for (const event of execution.events) {
    yield emit(event);
  }

  result.validation = execution.validation;
  result.testCases = execution.testCases;
  result.evaluationResults = execution.evaluationResults;
  result.contextItems = [
    ...result.contextItems,
    ...execution.contextItems.map((item) => ({
      ...item,
      content: sanitizeCreatorValue(item.content) as Record<string, unknown>,
    })),
  ];

  let current: CreatorSessionInfo;
  try {
    current = await input.manager.getSession({
      actorId: input.actorId,
      scope: input.scope,
      sessionId: request.sessionId,
    });
    latestSnapshot = current.snapshot;
  } catch (error) {
    if (input.signal.aborted || isAbortError(error)) {
      yield emit({ type: "stopped", reason: "admin" });
      return yield* finish("stopped", false);
    }
    yield emit({
      type: "error",
      code: errorCodeOf(error, "CREATOR_SESSION_GONE"),
      message: "Sesi workspace tidak tersedia.",
      retryable: false,
      subsystem: "workflow",
    });
    return yield* finish("error", false);
  }

  if (execution.kind === "waiting_admin") {
    return yield* finish("waiting_admin", false);
  }
  if (execution.kind === "ready") {
    return yield* finish("ready", false);
  }
  return yield* finish("running", true);
}

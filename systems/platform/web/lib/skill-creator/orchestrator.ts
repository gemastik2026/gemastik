import { randomUUID } from "node:crypto";
import { rootChecksum } from "@/lib/skills/checksum";
import { validateSkillWorkingFiles } from "@/lib/skills/validator";
import type { ResourceScope, SkillValidationResult, SkillWorkingFile } from "@/lib/skills/types";
import {
  creatorEventEnvelopeSchema,
  creatorRequestSchema,
  creatorWorkingFilesSnapshotSchema,
  type CreatorContextItem,
  type CreatorEventEnvelope,
  type CreatorEventPayloadByType,
  type CreatorEventType,
  type CreatorEvaluationResult,
  type CreatorRequest,
  type CreatorStatus,
  type CreatorTestCase,
} from "./contracts";
import type { CreatorModelPort, CreatorModelTurn } from "./model";
import { isAbortError, sanitizeCreatorValue, type CreatorToolRegistry } from "./tools";
import type { PinnedCreatorWorkflow } from "./workflow";

export type CreatorOperationResult = {
  status: CreatorStatus;
  continue: boolean;
  workingFiles: SkillWorkingFile[];
  validation: SkillValidationResult | null;
  testCases: CreatorTestCase[];
  evaluationResults: CreatorEvaluationResult[];
  contextItems: CreatorContextItem[];
};

export type RunCreatorOperationInput = {
  request: CreatorRequest;
  workflow: PinnedCreatorWorkflow;
  model: CreatorModelPort;
  tools: CreatorToolRegistry;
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
      eventId: randomUUID(),
      sequence: sequence++,
      operationId,
      createdAt,
    } as CreatorEventEnvelope;
    return creatorEventEnvelopeSchema.parse(envelope);
  };

  const result: CreatorOperationResult = {
    status: "running",
    continue: true,
    workingFiles: input.request.workingFiles,
    validation: input.request.validation,
    testCases: input.request.testCases,
    evaluationResults: input.request.evaluationResults,
    contextItems: input.request.context,
  };

  const finish = async function* (
    status: CreatorStatus,
    continueFlag: boolean,
  ): AsyncGenerator<CreatorEventEnvelope, CreatorOperationResult> {
    result.status = status;
    result.continue = continueFlag;
    if (creatorWorkingFilesSnapshotSchema.safeParse(result.workingFiles).success) {
      yield emit({
        type: "operation_completed",
        continue: continueFlag,
        workingFiles: result.workingFiles,
        rootChecksum: rootChecksum(result.workingFiles),
      });
    }
    return result;
  };

  const parsed = creatorRequestSchema.safeParse(input.request);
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

  const packageValidation = validateSkillWorkingFiles(request.workingFiles);
  if (packageValidation.status === "invalid") {
    yield emit({
      type: "error",
      code: "CREATOR_WORKING_TREE_INVALID",
      message: "Working package tidak valid.",
      retryable: false,
      subsystem: "workflow",
    });
    return yield* finish("error", false);
  }
  result.workingFiles = request.workingFiles;
  result.validation = packageValidation;
  result.testCases = request.testCases;
  result.evaluationResults = request.evaluationResults;
  result.contextItems = request.context;

  if (request.emitSessionStarted) {
    yield emit({
      type: "session_started",
      mode: request.mode,
      workflowRevisionId: request.workflowRevisionId,
    });
  }

  if (input.signal.aborted) {
    yield emit({ type: "stopped", reason: "admin" });
    return yield* finish("stopped", false);
  }

  let turn: CreatorModelTurn;
  try {
    turn = await input.model.decide({
      request,
      workflow: input.workflow,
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
      files: result.workingFiles,
      validation: result.validation,
      testCases: result.testCases,
      evaluationResults: result.evaluationResults,
      target: request.target,
    });
  } catch (error) {
    if (input.signal.aborted || isAbortError(error)) {
      yield emit({ type: "stopped", reason: "admin" });
      return yield* finish("stopped", false);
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

  result.workingFiles = execution.files;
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

  if (execution.kind === "waiting_admin") {
    return yield* finish("waiting_admin", false);
  }
  if (execution.kind === "ready") {
    return yield* finish("ready", false);
  }
  return yield* finish("running", true);
}

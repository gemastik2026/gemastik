import { z } from "zod";
import type { Citation } from "@/lib/gov-agent/contracts";
import {
  normalizedSkillPathSchema,
  skillValidationResultSchema,
} from "@/lib/skills/schema";
import {
  creatorWorkspaceDiffSchema,
  creatorWorkspaceSnapshotSchema,
} from "./workspace-contracts";

export const CREATOR_PROTOCOL_VERSION = 1 as const;

export const creatorModeSchema = z.literal("autopilot");
export const creatorIntentSchema = z.enum(["create", "edit"]);
export const creatorRunReasonSchema = z.enum([
  "handshake",
  "admin_instruction",
  "automatic_continuation",
]);
export const creatorStatusSchema = z.enum([
  "idle", "running", "waiting_admin", "ready", "stopped", "error",
]);

export const CREATOR_TOOL_NAMES = [
  "ask_admin",
  "exec_shell",
  "search_knowledge",
  "call_read_only_mcp",
  "define_test_cases",
  "run_validation",
  "run_behavioral_evaluation",
  "report_ready",
] as const;

export const creatorToolNameSchema = z.enum(CREATOR_TOOL_NAMES);

export const creatorCriterionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("contains"), value: z.string().min(1).max(2_000) }).strict(),
  z.object({ kind: z.literal("not_contains"), value: z.string().min(1).max(2_000) }).strict(),
  z.object({ kind: z.literal("regex"), pattern: z.string().min(1).max(2_000), flags: z.enum(["", "i", "m", "im"]) }).strict(),
  z.object({ kind: z.literal("tool_called"), toolName: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("tool_not_called"), toolName: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("rubric"), description: z.string().min(1).max(2_000) }).strict(),
]);

export const creatorTestCaseSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(160),
  prompt: z.string().trim().min(1).max(8_000),
  criteria: z.array(creatorCriterionSchema).min(1),
}).strict();

export function rejectDuplicateTestCaseIds(
  value: { testCases: Array<{ id: string }> },
  ctx: z.RefinementCtx,
) {
  const seen = new Set<string>();
  value.testCases.forEach((testCase, index) => {
    if (!seen.has(testCase.id)) seen.add(testCase.id);
    else ctx.addIssue({
      code: "custom",
      path: ["testCases", index, "id"],
      message: "Test case IDs must be unique",
    });
  });
}

export const creatorTranscriptItemSchema = z.object({
  id: z.uuid(),
  role: z.enum(["admin", "assistant"]),
  content: z.string().min(1).max(32_000),
  createdAt: z.iso.datetime({ offset: true }),
}).strict();

export const creatorContextItemSchema = z.object({
  id: z.uuid(),
  kind: z.enum([
    "tool_result",
    "tool_error",
    "assumption",
    "evaluation",
    "validation",
    "local_edit_conflict",
  ]),
  content: z.record(z.string(), z.unknown()),
}).strict();

export const creatorCriterionResultSchema = z.object({
  criterion: creatorCriterionSchema,
  passed: z.boolean(),
  evidence: z.string().max(8_000),
}).strict();

export const creatorEvaluationSideSchema = z.object({
  configuration: z.enum(["candidate", "baseline"]),
  response: z.string().max(32_000),
  toolCalls: z.array(z.string().max(240)),
  criteria: z.array(creatorCriterionResultSchema),
  passed: z.boolean(),
  errorCode: z.string().max(120).nullable(),
}).strict();

export const creatorEvaluationResultSchema = z.object({
  id: z.uuid(),
  testCaseId: z.uuid(),
  candidate: creatorEvaluationSideSchema,
  baseline: creatorEvaluationSideSchema,
  comparison: z.object({
    candidatePassed: z.boolean(),
    baselinePassed: z.boolean(),
    improved: z.boolean(),
    summary: z.string().max(8_000),
  }).strict(),
}).strict();

export const creatorReadyQualitySchema = z.object({
  skillName: z.string().trim().min(1).max(160).optional(),
  validation: z.literal("valid"),
  passedTests: z.number().int().nonnegative(),
  totalTests: z.number().int().positive(),
}).strict();

export const creatorScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("platform") }).strict(),
  z.object({ kind: z.literal("workspace"), institutionSlug: z.string().min(1).max(120) }).strict(),
]);

export const creatorRunRequestSchema = z.object({
  version: z.literal(CREATOR_PROTOCOL_VERSION),
  sessionId: z.string().min(16).max(128),
  operationId: z.uuid(),
  expectedWorkspaceVersion: z.number().int().positive(),
  scope: creatorScopeSchema,
  mode: creatorModeSchema,
  transcript: z.array(creatorTranscriptItemSchema),
  context: z.array(creatorContextItemSchema),
  testCases: z.array(creatorTestCaseSchema),
  evaluationResults: z.array(creatorEvaluationResultSchema),
  boundaryInstruction: z.string().trim().min(1).max(32_000).nullable(),
  runReason: creatorRunReasonSchema,
}).strict().superRefine(rejectDuplicateTestCaseIds);

export type CreatorRunRequest = z.infer<typeof creatorRunRequestSchema>;

export const creatorSessionCreateRequestSchema = z.object({
  version: z.literal(CREATOR_PROTOCOL_VERSION),
  scope: creatorScopeSchema,
  target: z.object({
    agentId: z.string().min(1).max(200),
    skillId: z.uuid().nullable(),
    baselineRevisionId: z.uuid().nullable(),
  }).strict(),
  initialSnapshot: creatorWorkspaceSnapshotSchema.nullable(),
}).strict();

export type CreatorSessionCreateRequest = z.infer<typeof creatorSessionCreateRequestSchema>;

export type CreatorMode = z.infer<typeof creatorModeSchema>;
export type CreatorRunReason = z.infer<typeof creatorRunReasonSchema>;
export type CreatorIntent = z.infer<typeof creatorIntentSchema>;
export type CreatorStatus = z.infer<typeof creatorStatusSchema>;
export type CreatorToolName = z.infer<typeof creatorToolNameSchema>;
export type CreatorCriterion = z.infer<typeof creatorCriterionSchema>;
export type CreatorTestCase = z.infer<typeof creatorTestCaseSchema>;
export type CreatorTranscriptItem = z.infer<typeof creatorTranscriptItemSchema>;
export type CreatorContextItem = z.infer<typeof creatorContextItemSchema>;
export type CreatorEvaluationResult = z.infer<typeof creatorEvaluationResultSchema>;
export type CreatorReadyQuality = z.infer<typeof creatorReadyQualitySchema>;
export type CreatorScope = z.infer<typeof creatorScopeSchema>;

export type CreatorKnowledgeResult = {
  availability: "available" | "empty";
  text: string;
  citations: Citation[];
};

export type CreatorMcpResult = {
  qualifiedName: string;
  result: unknown;
};

export const creatorEventTypeSchema = z.enum([
  "session_started", "assistant_message", "admin_question", "assumption",
  "activity_started", "activity_completed", "activity_failed",
  "working_files_changed", "validation_result", "test_cases_defined",
  "evaluation_result", "ready", "stopped", "error", "operation_completed",
]);

export type CreatorEventType = z.infer<typeof creatorEventTypeSchema>;

export const creatorSessionStartedPayloadSchema = z.object({
  mode: creatorModeSchema,
  workflowRevisionId: z.uuid(),
}).strict();

export const creatorAssistantMessagePayloadSchema = z.object({
  messageId: z.uuid(),
  content: z.string().min(1).max(32_000),
}).strict();

export const creatorAdminQuestionPayloadSchema = z.object({
  messageId: z.uuid(),
  question: z.string().min(1).max(8_000),
  context: z.string().max(32_000).nullable(),
}).strict();

export const creatorAssumptionPayloadSchema = z.object({
  summary: z.string().min(1).max(2_000),
}).strict();

export const creatorActivityStartedPayloadSchema = z.object({
  activityId: z.uuid(),
  capability: creatorToolNameSchema,
  title: z.string().min(1).max(240),
  detail: z.string().max(8_000).nullable(),
}).strict();

export const creatorActivityCompletedPayloadSchema = z.object({
  activityId: z.uuid(),
  capability: creatorToolNameSchema,
  title: z.string().min(1).max(240),
  result: z.record(z.string(), z.unknown()),
}).strict();

export const creatorActivityFailedPayloadSchema = z.object({
  activityId: z.uuid(),
  capability: creatorToolNameSchema,
  title: z.string().min(1).max(240),
  errorCode: z.string().min(1).max(120),
}).strict();

export const creatorWorkingFilesChangedPayloadSchema = z.object({
  workspaceVersion: z.number().int().positive(),
  rootChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  changedPaths: z.array(normalizedSkillPathSchema),
  diff: creatorWorkspaceDiffSchema,
}).strict();

export const creatorValidationResultPayloadSchema = skillValidationResultSchema;

export const creatorTestCasesDefinedPayloadSchema = z.object({
  testCases: z.array(creatorTestCaseSchema),
}).strict();

export const creatorEvaluationResultPayloadSchema = creatorEvaluationResultSchema;

export const creatorReadyPayloadSchema = z.object({
  summary: z.string().min(1).max(8_000),
  caveats: z.array(z.string().max(2_000)),
  quality: creatorReadyQualitySchema.optional(),
}).strict();

export const creatorStoppedPayloadSchema = z.object({
  reason: z.enum(["admin", "page_unload"]),
}).strict();

export const creatorErrorPayloadSchema = z.object({
  code: z.string().min(1).max(120),
  message: z.string().min(1).max(8_000),
  retryable: z.boolean(),
  subsystem: z.enum(["provider", "knowledge", "mcp", "evaluator", "shell", "workflow"]),
}).strict();

export const creatorOperationCompletedPayloadSchema = z.object({
  continue: z.boolean(),
  workspaceVersion: z.number().int().positive(),
  snapshot: creatorWorkspaceSnapshotSchema,
  rootChecksum: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export const creatorEventPayloadSchemas = {
  session_started: creatorSessionStartedPayloadSchema,
  assistant_message: creatorAssistantMessagePayloadSchema,
  admin_question: creatorAdminQuestionPayloadSchema,
  assumption: creatorAssumptionPayloadSchema,
  activity_started: creatorActivityStartedPayloadSchema,
  activity_completed: creatorActivityCompletedPayloadSchema,
  activity_failed: creatorActivityFailedPayloadSchema,
  working_files_changed: creatorWorkingFilesChangedPayloadSchema,
  validation_result: creatorValidationResultPayloadSchema,
  test_cases_defined: creatorTestCasesDefinedPayloadSchema,
  evaluation_result: creatorEvaluationResultPayloadSchema,
  ready: creatorReadyPayloadSchema,
  stopped: creatorStoppedPayloadSchema,
  error: creatorErrorPayloadSchema,
  operation_completed: creatorOperationCompletedPayloadSchema,
} as const;

export type CreatorEventPayloadByType = {
  [K in keyof typeof creatorEventPayloadSchemas]: z.infer<(typeof creatorEventPayloadSchemas)[K]>;
};

const creatorEventEnvelopeSharedFields = {
  version: z.literal(CREATOR_PROTOCOL_VERSION),
  eventId: z.uuid(),
  sessionId: z.string().min(16).max(128),
  operationId: z.uuid(),
  sequence: z.number().int().nonnegative(),
  createdAt: z.iso.datetime({ offset: true }),
};

function buildCreatorEventEnvelopeSchema<K extends CreatorEventType, Shape extends z.ZodRawShape>(
  type: K,
  payloadSchema: z.ZodObject<Shape>,
) {
  return z.object({
    type: z.literal(type),
    ...creatorEventEnvelopeSharedFields,
    ...payloadSchema.shape,
  }).strict();
}

export const creatorEventEnvelopeEntries = [
  buildCreatorEventEnvelopeSchema("session_started", creatorSessionStartedPayloadSchema),
  buildCreatorEventEnvelopeSchema("assistant_message", creatorAssistantMessagePayloadSchema),
  buildCreatorEventEnvelopeSchema("admin_question", creatorAdminQuestionPayloadSchema),
  buildCreatorEventEnvelopeSchema("assumption", creatorAssumptionPayloadSchema),
  buildCreatorEventEnvelopeSchema("activity_started", creatorActivityStartedPayloadSchema),
  buildCreatorEventEnvelopeSchema("activity_completed", creatorActivityCompletedPayloadSchema),
  buildCreatorEventEnvelopeSchema("activity_failed", creatorActivityFailedPayloadSchema),
  buildCreatorEventEnvelopeSchema("working_files_changed", creatorWorkingFilesChangedPayloadSchema),
  buildCreatorEventEnvelopeSchema("validation_result", creatorValidationResultPayloadSchema),
  buildCreatorEventEnvelopeSchema("test_cases_defined", creatorTestCasesDefinedPayloadSchema),
  buildCreatorEventEnvelopeSchema("evaluation_result", creatorEvaluationResultPayloadSchema),
  buildCreatorEventEnvelopeSchema("ready", creatorReadyPayloadSchema),
  buildCreatorEventEnvelopeSchema("stopped", creatorStoppedPayloadSchema),
  buildCreatorEventEnvelopeSchema("error", creatorErrorPayloadSchema),
  buildCreatorEventEnvelopeSchema("operation_completed", creatorOperationCompletedPayloadSchema),
] as const;

export const creatorEventEnvelopeSchema = z.discriminatedUnion("type", creatorEventEnvelopeEntries);

export type CreatorEventEnvelope = z.infer<typeof creatorEventEnvelopeSchema>;

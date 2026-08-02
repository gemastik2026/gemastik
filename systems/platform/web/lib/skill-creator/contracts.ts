import { z } from "zod";
import {
  normalizedSkillPathSchema,
  skillValidationResultSchema,
  skillWorkingFileSchema,
} from "@/lib/skills/schema";

export const CREATOR_PROTOCOL_VERSION = 1 as const;

export const creatorModeSchema = z.enum(["collaborative", "autopilot"]);
export const creatorStatusSchema = z.enum([
  "idle", "running", "waiting_admin", "ready", "stopped", "error",
]);

export const creatorToolNameSchema = z.enum([
  "ask_admin",
  "read_working_files",
  "apply_working_file_operations",
  "search_knowledge",
  "call_read_only_mcp",
  "define_test_cases",
  "run_validation",
  "run_behavioral_evaluation",
  "run_closed_sandbox_check",
  "report_ready",
]);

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

export const creatorRequestSchema = z.object({
  version: z.literal(CREATOR_PROTOCOL_VERSION),
  sessionId: z.uuid(),
  operationId: z.uuid(),
  emitSessionStarted: z.boolean(),
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("platform") }).strict(),
    z.object({ kind: z.literal("workspace"), institutionSlug: z.string().min(1).max(120) }).strict(),
  ]),
  workflowRevisionId: z.uuid(),
  target: z.object({
    skillId: z.uuid().nullable(),
    baselineRevisionId: z.uuid().nullable(),
  }).strict(),
  mode: creatorModeSchema,
  transcript: z.array(creatorTranscriptItemSchema),
  context: z.array(creatorContextItemSchema),
  workingFiles: z.array(skillWorkingFileSchema).min(1),
  validation: skillValidationResultSchema.nullable(),
  testCases: z.array(creatorTestCaseSchema),
  evaluationResults: z.array(creatorEvaluationResultSchema),
  boundaryInstruction: z.string().trim().min(1).max(32_000).nullable(),
}).strict().superRefine(rejectDuplicateTestCaseIds);

export type CreatorMode = z.infer<typeof creatorModeSchema>;
export type CreatorStatus = z.infer<typeof creatorStatusSchema>;
export type CreatorToolName = z.infer<typeof creatorToolNameSchema>;
export type CreatorCriterion = z.infer<typeof creatorCriterionSchema>;
export type CreatorTestCase = z.infer<typeof creatorTestCaseSchema>;
export type CreatorTranscriptItem = z.infer<typeof creatorTranscriptItemSchema>;
export type CreatorContextItem = z.infer<typeof creatorContextItemSchema>;
export type CreatorEvaluationResult = z.infer<typeof creatorEvaluationResultSchema>;
export type CreatorRequest = z.infer<typeof creatorRequestSchema>;

export type CreatorKnowledgeResult = {
  availability: "available" | "empty" | "no_platform_knowledge_model";
  text: string;
  citations: Array<{
    sourceId: string;
    title: string;
    location: Record<string, unknown>;
  }>;
};

export type CreatorMcpResult = {
  qualifiedName: string;
  result: unknown;
};

export type CreatorSandboxResult = {
  requestId: string;
  status: "passed" | "failed" | "unavailable";
  exitCode: number | null;
  stdout: string;
  stderr: string;
  errorCode: string | null;
};

export const creatorFileOperationSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.uuid(), kind: z.literal("create"), path: normalizedSkillPathSchema,
    text: z.string(), mimeType: z.string().min(1).max(255),
  }).strict(),
  z.object({
    id: z.uuid(), kind: z.literal("update"), path: normalizedSkillPathSchema,
    beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/), text: z.string(),
  }).strict(),
  z.object({
    id: z.uuid(), kind: z.literal("rename"), from: normalizedSkillPathSchema,
    to: normalizedSkillPathSchema,
    beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
  z.object({
    id: z.uuid(), kind: z.literal("delete"), path: normalizedSkillPathSchema,
    beforeChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
]);

export type CreatorFileOperation = z.infer<typeof creatorFileOperationSchema>;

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
  operations: z.array(creatorFileOperationSchema),
  rootChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  changedPaths: z.array(normalizedSkillPathSchema),
}).strict();

export const creatorValidationResultPayloadSchema = skillValidationResultSchema;

export const creatorTestCasesDefinedPayloadSchema = z.object({
  testCases: z.array(creatorTestCaseSchema),
}).strict();

export const creatorEvaluationResultPayloadSchema = creatorEvaluationResultSchema;

export const creatorReadyPayloadSchema = z.object({
  summary: z.string().min(1).max(8_000),
  caveats: z.array(z.string().max(2_000)),
}).strict();

export const creatorStoppedPayloadSchema = z.object({
  reason: z.enum(["admin", "page_unload"]),
}).strict();

export const creatorErrorPayloadSchema = z.object({
  code: z.string().min(1).max(120),
  message: z.string().min(1).max(8_000),
  retryable: z.boolean(),
  subsystem: z.enum(["provider", "knowledge", "mcp", "evaluator", "sandbox", "workflow"]),
}).strict();

export const creatorWorkingFilesSnapshotSchema = z.array(skillWorkingFileSchema).min(1).superRefine((files, context) => {
  if (!files.some((file) => file.path === "SKILL.md")) {
    context.addIssue({
      code: "custom",
      path: [],
      message: "Snapshot wajib memuat SKILL.md.",
    });
  }
});

export const creatorOperationCompletedPayloadSchema = z.object({
  continue: z.boolean(),
  workingFiles: creatorWorkingFilesSnapshotSchema,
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
  eventId: z.uuid(),
  sequence: z.number().int().nonnegative(),
  operationId: z.uuid(),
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

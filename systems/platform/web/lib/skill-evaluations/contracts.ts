import { z } from "zod";

export const evaluationStateSchema = z.enum([
  "created",
  "preparing",
  "running",
  "waiting_confirmation",
  "reviewing",
  "improving",
  "ready_for_promotion",
  "completed",
  "cancelling",
  "cancelled",
  "failed",
  "expired",
]);
export type EvaluationState = z.infer<typeof evaluationStateSchema>;

export const evalAssertionSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum([
    "contains", "not_contains", "regex", "json_path", "tool_called", "tool_not_called", "semantic",
  ]),
  expected: z.string(),
}).strict();
export type EvalAssertion = z.infer<typeof evalAssertionSchema>;

export const evalCaseSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  prompt: z.string().min(1).max(8000),
  expectedOutput: z.string().max(8000),
  inputIds: z.array(z.string().uuid()).max(10),
  assertions: z.array(evalAssertionSchema).min(1).max(20),
}).strict();
export type EvalCase = z.infer<typeof evalCaseSchema>;

export const runMetricsSchema = z.object({
  durationMs: z.number().int().nonnegative(),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
}).strict();
export type RunMetrics = z.infer<typeof runMetricsSchema>;

export const evaluationArtifactSchema = z.object({
  output: z.string().max(200_000),
  toolNames: z.array(z.string()).max(100),
  scriptCalls: z.number().int().min(0).max(100),
  selectedSkillId: z.string().uuid().nullable(),
}).strict();
export type EvaluationArtifact = z.infer<typeof evaluationArtifactSchema>;

export const promotionFileSchema = z.object({
  path: z.string().regex(/^(SKILL\.md|scripts\/[^/].*|references\/[^/].*|assets\/[^/].*)$/),
  mimeType: z.string().max(200),
  byteSize: z.number().int().min(0).max(20_971_520),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type PromotionFile = z.infer<typeof promotionFileSchema>;

export const promotionBundleSchema = z.object({
  candidateId: z.string().uuid(),
  sourceRevisionId: z.string().uuid(),
  rootChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  archiveChecksum: z.string().regex(/^[a-f0-9]{64}$/),
  archiveBase64: z.string(),
  files: z.array(promotionFileSchema).min(1).max(500),
}).strict();
export type PromotionBundle = z.infer<typeof promotionBundleSchema>;

const mcpToolRequestSchema = z.object({
  requestId: z.string().uuid(),
  skillId: z.string().uuid(),
  toolName: z.string(),
  arguments: z.record(z.string(), z.string()),
}).strict();

const scriptToolRequestSchema = z.object({
  requestId: z.string().uuid(),
  script: z.string(),
  args: z.array(z.string()),
}).strict();

const evaluationToolResultSchema = z.object({
  requestId: z.string().uuid(),
  output: z.string(),
}).strict();

export const createEvaluationRequestSchema = z.object({
  sessionId: z.string().uuid().optional(),
  institutionId: z.string().uuid(),
  agentId: z.string().uuid(),
  skillRevisionId: z.string().uuid(),
  callbackUrl: z.string(),
}).strict();
export type CreateEvaluationRequest = z.infer<typeof createEvaluationRequestSchema>;

export const inputAcceptedSchema = z.object({
  inputId: z.string().uuid(),
  filename: z.string(),
  byteSize: z.number().int().min(0),
}).strict();
export type InputAccepted = z.infer<typeof inputAcceptedSchema>;

export const sessionCreatedSchema = z.object({
  sessionId: z.string().uuid(),
  apiVersion: z.literal("1"),
  status: z.literal("created"),
}).strict();
export type SessionCreated = z.infer<typeof sessionCreatedSchema>;

export const adminFeedbackSchema = z.object({
  caseId: z.string().uuid(),
  preferred: z.enum(["A", "B", "tie"]),
  comment: z.string().max(2000),
  criticalAssertionIds: z.array(z.string().uuid()).max(20),
}).strict();
export type AdminFeedback = z.infer<typeof adminFeedbackSchema>;

export const triggerCaseSchema = z.object({
  id: z.string().uuid(),
  query: z.string().min(1).max(2000),
  expected: z.enum(["should_trigger", "should_not_trigger"]),
}).strict();
export type TriggerCase = z.infer<typeof triggerCaseSchema>;

export const evaluationCommandSchema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("generate_eval_set") }).strict(),
  z.object({ intent: z.literal("approve_eval_set"), evalSet: z.array(evalCaseSchema).min(1).max(20) }).strict(),
  z.object({ intent: z.literal("run_benchmark"), repetitions: z.number().int().min(1).max(5).default(3) }).strict(),
  z.object({ intent: z.literal("submit_feedback"), feedback: z.array(adminFeedbackSchema).min(1) }).strict(),
  z.object({ intent: z.literal("generate_candidates") }).strict(),
  z.object({ intent: z.literal("approve_trigger_eval_set"), cases: z.array(triggerCaseSchema).min(1).max(20) }).strict(),
  z.object({ intent: z.literal("optimize_description"), candidateId: z.string().uuid() }).strict(),
  z.object({ intent: z.literal("prepare_promotion"), candidateId: z.string().uuid() }).strict(),
  z.object({ intent: z.literal("cancel") }).strict(),
]);
export type EvaluationCommand = z.infer<typeof evaluationCommandSchema>;

export const commandResponseSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("accepted"), commandId: z.string().uuid() }).strict(),
  z.object({ type: z.literal("rejected"), reason: z.string() }).strict(),
]);
export type CommandResponse = z.infer<typeof commandResponseSchema>;

export const platformTurnResponseSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assistant_response"), content: z.string() }).strict(),
  z.object({ type: z.literal("mcp_requested"), request: mcpToolRequestSchema }).strict(),
  z.object({ type: z.literal("script_requested"), request: scriptToolRequestSchema }).strict(),
]);
export type PlatformTurnResponse = z.infer<typeof platformTurnResponseSchema>;

export const platformMcpResponseSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("result"), output: z.string() }).strict(),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }).strict(),
]);
export type PlatformMcpResponse = z.infer<typeof platformMcpResponseSchema>;

const baseEventFields = {
  eventId: z.number().int().min(1),
  sessionId: z.string().uuid(),
  occurredAt: z.string().datetime(),
};

export const evaluationEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session_state"), ...baseEventFields, state: evaluationStateSchema }).strict(),
  z.object({ type: z.literal("eval_set_proposed"), ...baseEventFields, cases: z.array(evalCaseSchema) }).strict(),
  z.object({ type: z.literal("run_progress"), ...baseEventFields, progress: z.number().int().min(0).max(100) }).strict(),
  z.object({
    type: z.literal("confirmation_required"),
    ...baseEventFields,
    confirmationId: z.string().uuid(),
    toolName: z.string(),
    arguments: z.record(z.string(), z.string()),
  }).strict(),
  z.object({ type: z.literal("run_completed"), ...baseEventFields, metrics: runMetricsSchema }).strict(),
  z.object({ type: z.literal("benchmark_ready"), ...baseEventFields, artifacts: z.array(evaluationArtifactSchema) }).strict(),
  z.object({ type: z.literal("candidate_ready"), ...baseEventFields, candidateId: z.string().uuid(), bundle: promotionBundleSchema }).strict(),
  z.object({ type: z.literal("optimization_progress"), ...baseEventFields, iteration: z.number().int().min(1), score: z.number().nullable().optional() }).strict(),
  z.object({ type: z.literal("promotion_ready"), ...baseEventFields, bundle: promotionBundleSchema }).strict(),
  z.object({ type: z.literal("error"), ...baseEventFields, code: z.string(), message: z.string() }).strict(),
]);
export type EvaluationEvent = z.infer<typeof evaluationEventSchema>;

import { z } from "zod";
import type { McpCallResult } from "@/lib/mcp/types";

export const sandboxTargetSchema = z.enum(["draft", "active_version"]);
export type SandboxTarget = z.infer<typeof sandboxTargetSchema>;

export const modelDecisionSchema = z.object({
  skillId: z.uuid(),
  procedural: z.boolean(),
  answerIntent: z.string().max(500),
  toolRequest: z.object({
    name: z.string().trim().min(1).max(120),
    input: z.record(z.string(), z.unknown()),
  }).nullable(),
});
export type ModelDecision = z.infer<typeof modelDecisionSchema>;

export type SandboxCitation = {
  sourceId: string;
  title: string;
  location: Record<string, unknown>;
};

export type SandboxRetrievalTrace = SandboxCitation & {
  chunkId: string;
  content: string;
  similarity: number;
};

export type SandboxToolTrace = {
  toolId?: string;
  skillId?: string;
  name: string;
  decision: "denied" | "pending" | "called";
  reason?: string;
  answerIntent?: string;
  input: unknown;
  output?: unknown;
  status?: McpCallResult["status"];
};

export type SandboxSafeError = {
  code: string;
  message: string;
  subsystem: "ollama" | "retrieval" | "mcp" | "validation" | "persistence";
};

export type AssertionCheck = { name: string; passed: boolean; message: string };
export type AssertionEvaluation = { passed: boolean; checks: AssertionCheck[] };

type SandboxResultBase = {
  runId: string;
  target: SandboxTarget;
  response: string;
  citations: SandboxCitation[];
  retrievalTrace: SandboxRetrievalTrace[];
  toolTrace: SandboxToolTrace[];
  latencyMs: number;
  assertions: AssertionEvaluation | null;
};

export type CompletedSandboxResult = SandboxResultBase & { status: "completed"; error: null };
export type FailedSandboxResult = SandboxResultBase & { status: "failed"; error: SandboxSafeError };
export type UnknownSandboxResult = SandboxResultBase & { status: "unknown"; error: SandboxSafeError };
export type ConfirmationRequiredSandboxResult = SandboxResultBase & { status: "confirmation_required"; error: null };
export type SandboxRunResult = CompletedSandboxResult | FailedSandboxResult | UnknownSandboxResult | ConfirmationRequiredSandboxResult;

export type ScenarioAssertions = {
  citationRequired: boolean;
  expectedSkillId?: string;
  allowedToolIds: string[];
  deniedToolIds: string[];
  expectedStatus: "passed" | "failed";
};

export type SandboxToolConfiguration = {
  id: string;
  skillId: string;
  name: string;
  description: string;
  inputSchema: object;
  active: boolean;
  mutation: boolean;
  requiresConfirmation: boolean;
};

export type LoadedSandboxTarget = {
  institutionId: string;
  agentId: string;
  target: SandboxTarget;
  versionId: string | null;
  agent: {
    id: string;
    institutionId: string;
    name: string;
    description: string;
    instructions: string;
    fallbackMessage: string;
    knowledgeSourceIds: string[];
    skills: Array<{ id: string; name: string; description: string; instructions: string; active: boolean; knowledgeSourceIds: string[] }>;
  };
  tools: SandboxToolConfiguration[];
  scenario: { id: string; assertions: ScenarioAssertions } | null;
  ingestionBatchIds: string[];
  revisionIds: string[];
};

export type PendingMutation = {
  skillId: string;
  tool: Pick<SandboxToolConfiguration, "id" | "name">;
  input: Record<string, unknown>;
  answerIntent: string;
  procedural: boolean;
};

export type StoredSandboxRun = SandboxRunResult & {
  actorId: string;
  institutionId: string;
  agentId: string;
  versionId: string | null;
  scenarioId: string | null;
  input: string;
  selectedSkillId: string | null;
  pendingMutation: PendingMutation | null;
};

export type RunSandboxInput = {
  actorId: string;
  institutionId: string;
  agentId: string;
  target: SandboxTarget;
  versionId?: string;
  scenarioId?: string;
  input: string;
};

export type ConfirmSandboxMutationInput = {
  actorId: string;
  institutionId: string;
  runId: string;
  idempotencyKey: string;
};

import "server-only";

export type EvaluationAuditMetadata = {
  sessionId: string;
  agentId: string;
  sourceRevisionId?: string;
  resultRevisionId?: string;
  mcpServerName?: string;
  toolName?: string;
  decision?: "approve" | "reject";
};

const ALLOWED_KEYS = new Set([
  "sessionId", "agentId", "sourceRevisionId", "resultRevisionId",
  "mcpServerName", "toolName", "decision",
]);

export function evaluationAuditMetadata(input: Record<string, unknown>): EvaluationAuditMetadata {
  const output: Record<string, unknown> = {};
  for (const key of ALLOWED_KEYS) {
    if (key in input) {
      output[key] = input[key];
    }
  }
  return output as EvaluationAuditMetadata;
}

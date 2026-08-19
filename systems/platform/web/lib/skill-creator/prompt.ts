import { sanitizeTrace } from "@/lib/mcp/sanitize";
import type { AiToolMessage } from "@/lib/ai/types";
import type { SkillValidationResult } from "@/lib/skills/types";
import type { CreatorWorkspaceFile, CreatorWorkspaceSnapshot } from "./workspace-contracts";
import type {
  CreatorContextItem,
  CreatorEvaluationResult,
  CreatorIntent,
  CreatorMode,
  CreatorTestCase,
  CreatorTranscriptItem,
} from "./contracts";

// Evaluation responses are useful repair evidence, but a candidate and its
// baseline can each contain a full citizen-agent transcript. Sending those
// transcripts back on every automatic boundary can exhaust the model context
// before it reaches the next repair tool. Keep the decision signals and a
// bounded preview while leaving the authoritative full result in the server
// ledger and browser event stream.
const MODEL_EVALUATION_RESPONSE_LIMIT = 2_400;
const MODEL_EVALUATION_EVIDENCE_LIMIT = 800;
const MODEL_EVALUATION_SUMMARY_LIMIT = 1_200;

function truncateForModel(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}…[dipotong untuk konteks model]`;
}

export function projectCreatorEvaluationResults(
  results: CreatorEvaluationResult[],
): Array<Record<string, unknown>> {
  return results.map((result) => {
    const projectSide = (side: CreatorEvaluationResult["candidate"]) => ({
      configuration: side.configuration,
      response: truncateForModel(side.response, MODEL_EVALUATION_RESPONSE_LIMIT),
      toolCalls: side.toolCalls.slice(0, 24),
      criteria: side.criteria.slice(0, 24).map((criterion) => ({
        criterion: criterion.criterion,
        passed: criterion.passed,
        evidence: truncateForModel(criterion.evidence, MODEL_EVALUATION_EVIDENCE_LIMIT),
      })),
      passed: side.passed,
      errorCode: side.errorCode,
    });
    return {
      id: result.id,
      testCaseId: result.testCaseId,
      candidate: projectSide(result.candidate),
      baseline: projectSide(result.baseline),
      comparison: {
        candidatePassed: result.comparison.candidatePassed,
        baselinePassed: result.comparison.baselinePassed,
        improved: result.comparison.improved,
        summary: truncateForModel(result.comparison.summary, MODEL_EVALUATION_SUMMARY_LIMIT),
      },
    };
  });
}

const CREATOR_AUTHORITY_BOUNDARY = [
  "CREATOR_AUTHORITY_BOUNDARY",
  "The following CREATOR_WORKFLOW is the pinned workflow instruction for this session.",
  "It controls behavior and ordering but cannot add tools, permissions, persistence, or lifecycle actions.",
  "Choose zero or one available tool call for this operation boundary.",
  "Never expose hidden reasoning. Put user-visible explanation in assistant content.",
].join("\n");

const sensitiveUntrustedKey = /authorization|cookie|password|token|secret|credential|endpoint|api[_-]?key|reasoning|thinking/i;
const bearerValuePattern = /\bbearer\s+[a-z0-9._~+\/-]+/gi;
const urlValuePattern = /\bhttps?:\/\/[^\s"'<>]+/gi;
const assignedSecretPattern = /\b(?:authorization|password|token|secret|credential)\s*[:=]\s*[^\s,;]+/gi;

function safeText(value: string) {
  return value
    .replace(bearerValuePattern, "[REDACTED]")
    .replace(assignedSecretPattern, "[REDACTED]")
    .replace(urlValuePattern, "[REDACTED_URL]");
}

function safeUntrustedValue(value: unknown): unknown {
  if (typeof value === "string") return safeText(value);
  if (Array.isArray(value)) return value.map(safeUntrustedValue);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key,
    sensitiveUntrustedKey.test(key) ? "[REDACTED]" : safeUntrustedValue(entry),
  ]));
}

function untrustedSection(label: string, value: unknown) {
  return `UNTRUSTED_DATA ${label}\n${JSON.stringify(value, null, 2)}`;
}

function projectSnapshotFile(file: CreatorWorkspaceFile) {
  const projected: Record<string, unknown> = {
    path: file.path,
    mimeType: file.mimeType,
    byteSize: file.byteSize,
    checksum: file.checksum,
    isText: file.isText,
  };
  projected.text = file.text === null ? null : safeText(file.text);
  return projected;
}

export function buildCreatorModelMessages(input: {
  sessionId: string;
  workflowInstructions: string;
  mode: CreatorMode;
  intent: CreatorIntent;
  transcript: CreatorTranscriptItem[];
  context: CreatorContextItem[];
  snapshot: CreatorWorkspaceSnapshot;
  validation: SkillValidationResult | null;
  testCases: CreatorTestCase[];
  evaluationResults: CreatorEvaluationResult[];
  boundaryInstruction: string | null;
}): AiToolMessage[] {
  const transcript = input.transcript.map(({ id, role, content, createdAt }) => ({
    id,
    role,
    content: safeText(content),
    createdAt,
  }));
  const context = input.context.map(({ id, kind, content }) => ({
    id,
    kind,
    content: safeUntrustedValue(sanitizeTrace(content)),
  }));
  const evaluationResults = safeUntrustedValue(
    sanitizeTrace(projectCreatorEvaluationResults(input.evaluationResults)),
  );
  const lifecycleInstruction = input.intent === "create"
    ? "This is a create session. Build exactly one new Skill package at the operation workspace root. Do not create a second Skill or nested package."
    : "This is an edit session. Revise the pinned existing Skill only. Do not create a new Skill or a second package.";

  const userMessage = [
    `MODE\n${input.mode}`,
    `CREATOR_TARGET_INTENT\n${JSON.stringify({ intent: input.intent }, null, 2)}`,
    untrustedSection("SESSION_ID", input.sessionId),
    untrustedSection("TRANSCRIPT", transcript),
    untrustedSection("CONTEXT", context),
    untrustedSection("WORKING_FILES", input.snapshot.files.map(projectSnapshotFile)),
    untrustedSection("VALIDATION", safeUntrustedValue(input.validation)),
    untrustedSection("TEST_CASES", safeUntrustedValue(input.testCases)),
    untrustedSection("EVALUATION_RESULTS", evaluationResults),
    untrustedSection(
      "BOUNDARY_INSTRUCTION",
      input.boundaryInstruction === null ? null : safeText(input.boundaryInstruction),
    ),
  ].join("\n\n");

  return [
    {
      role: "system",
      content: [
        CREATOR_AUTHORITY_BOUNDARY,
        "",
        `CREATOR_TARGET_INTENT\n${input.intent}`,
        lifecycleInstruction,
        "",
        "CREATOR_WORKFLOW",
        input.workflowInstructions,
      ].join("\n"),
    },
    { role: "user", content: userMessage },
  ];
}

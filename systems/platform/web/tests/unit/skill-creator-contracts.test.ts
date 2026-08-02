import { describe, expect, it } from "vitest";
import {
  CREATOR_PROTOCOL_VERSION,
  creatorCriterionSchema,
  creatorEventEnvelopeSchema,
  creatorEventTypeSchema,
  creatorEvaluationResultSchema,
  creatorEvaluationSideSchema,
  creatorModeSchema,
  creatorRequestSchema,
  creatorStatusSchema,
  creatorTestCaseSchema,
  creatorToolNameSchema,
  type CreatorEventEnvelope,
  type CreatorRequest,
} from "@/lib/skill-creator/contracts";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import type { SkillWorkingFile } from "@/lib/skills/types";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

function file(path: string, text: string): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id: uuid(),
    path,
    mimeType: path.endsWith(".md") ? "text/markdown" : "text/plain",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "inline" },
  };
}

const validRequest: CreatorRequest = {
  version: CREATOR_PROTOCOL_VERSION,
  sessionId: uuid(),
  operationId: uuid(),
  emitSessionStarted: true,
  scope: { kind: "platform" },
  workflowRevisionId: uuid(),
  target: { skillId: null, baselineRevisionId: null },
  mode: "collaborative",
  transcript: [],
  context: [],
  workingFiles: [file("SKILL.md", SKILL_MD)],
  validation: null,
  testCases: [],
  evaluationResults: [],
  boundaryInstruction: null,
};

const TEN_TOOLS = [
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
] as const;

describe("Skill Creator request contracts", () => {
  it("accepts protocol version 1, the six generic statuses, both modes, and the exact ten tool names", () => {
    expect(creatorRequestSchema.safeParse(validRequest).success).toBe(true);

    for (const status of ["idle", "running", "waiting_admin", "ready", "stopped", "error"]) {
      expect(creatorStatusSchema.safeParse(status).success).toBe(true);
    }

    for (const mode of ["collaborative", "autopilot"]) {
      expect(creatorModeSchema.safeParse(mode).success).toBe(true);
    }

    for (const name of TEN_TOOLS) {
      expect(creatorToolNameSchema.safeParse(name).success).toBe(true);
    }
  });

  it("rejects version 2, fixed-stage statuses, unknown event types, unexpected request keys, and lifecycle-like tool names", () => {
    expect(creatorRequestSchema.safeParse({ ...validRequest, version: 2 }).success).toBe(false);
    expect(creatorRequestSchema.safeParse({ ...validRequest, unexpectedKey: true }).success).toBe(false);

    for (const status of ["interview", "draft", "evaluation", "collecting"]) {
      expect(creatorStatusSchema.safeParse(status).success).toBe(false);
    }

    expect(creatorEventTypeSchema.safeParse("mystery_event").success).toBe(false);

    for (const name of ["save", "publish", "commit_revision", "apply_for_publication", "archive", "lifecycle"]) {
      expect(creatorToolNameSchema.safeParse(name).success).toBe(false);
    }
  });

  it("accepts deterministic criteria plus semantic rubric", () => {
    const criteria = [
      { kind: "contains", value: "PPID" },
      { kind: "not_contains", value: "rahasia" },
      { kind: "regex", pattern: "^\\d{4}$", flags: "i" },
      { kind: "tool_called", toolName: "search_knowledge" },
      { kind: "tool_not_called", toolName: "call_read_only_mcp" },
      { kind: "rubric", description: "Menjawab dengan sumber resmi." },
    ];
    for (const criterion of criteria) {
      expect(creatorCriterionSchema.safeParse(criterion).success).toBe(true);
    }
  });

  it("rejects empty test prompts, empty criterion arrays, invalid regex flags, and duplicate test-case IDs", () => {
    expect(creatorTestCaseSchema.safeParse({
      id: uuid(),
      name: "case",
      prompt: "   ",
      criteria: [{ kind: "contains", value: "x" }],
    }).success).toBe(false);

    expect(creatorTestCaseSchema.safeParse({
      id: uuid(),
      name: "case",
      prompt: "prompt",
      criteria: [],
    }).success).toBe(false);

    expect(creatorCriterionSchema.safeParse({ kind: "regex", pattern: "x", flags: "g" }).success).toBe(false);
    expect(creatorCriterionSchema.safeParse({ kind: "regex", pattern: "x", flags: "im" }).success).toBe(true);

    const duplicateId = uuid();
    const duplicated = creatorRequestSchema.safeParse({
      ...validRequest,
      testCases: [
        { id: duplicateId, name: "a", prompt: "p1", criteria: [{ kind: "contains", value: "x" }] },
        { id: duplicateId, name: "b", prompt: "p2", criteria: [{ kind: "contains", value: "y" }] },
      ],
    });
    expect(duplicated.success).toBe(false);
    if (!duplicated.success) {
      expect(duplicated.error.issues.some((issue) => issue.message === "Test case IDs must be unique")).toBe(true);
    }
  });

  it("accepts platform scope without an institution and workspace scope with institutionSlug", () => {
    expect(creatorRequestSchema.safeParse({
      ...validRequest,
      scope: { kind: "platform" },
    }).success).toBe(true);

    expect(creatorRequestSchema.safeParse({
      ...validRequest,
      scope: { kind: "workspace", institutionSlug: "kabupaten-malang" },
    }).success).toBe(true);
  });

  it("rejects a browser-supplied institution UUID on the scope", () => {
    expect(creatorRequestSchema.safeParse({
      ...validRequest,
      scope: { kind: "workspace", institutionSlug: "kabupaten-malang", institutionId: uuid() },
    }).success).toBe(false);

    expect(creatorRequestSchema.safeParse({
      ...validRequest,
      scope: { kind: "platform", institutionId: uuid() },
    }).success).toBe(false);
  });
});

function readySummaryOf(event: CreatorEventEnvelope): string | null {
  switch (event.type) {
    case "ready":
      return event.summary;
    default:
      return null;
  }
}

describe("Skill Creator operation_completed events", () => {
  const operationId = uuid();
  const snapshot = [file("SKILL.md", SKILL_MD)];

  function envelope(overrides: Record<string, unknown> = {}) {
    return {
      type: "operation_completed",
      eventId: uuid(),
      sequence: 0,
      operationId,
      createdAt: "2026-08-01T00:00:00.000Z",
      continue: false,
      workingFiles: snapshot,
      rootChecksum: rootChecksum(snapshot),
      ...overrides,
    };
  }

  it("accepts operation_completed with a full valid snapshot and a lowercase root checksum", () => {
    expect(creatorEventEnvelopeSchema.safeParse(envelope()).success).toBe(true);
  });

  it("rejects operation_completed without a full valid snapshot", () => {
    expect(creatorEventEnvelopeSchema.safeParse(envelope({ workingFiles: [] })).success).toBe(false);
    expect(creatorEventEnvelopeSchema.safeParse(envelope({
      workingFiles: [file("references/extra.txt", "x")],
    })).success).toBe(false);
  });

  it("rejects operation_completed without a 64-character lowercase root checksum", () => {
    expect(creatorEventEnvelopeSchema.safeParse(envelope({ rootChecksum: "A".repeat(64) })).success).toBe(false);
    expect(creatorEventEnvelopeSchema.safeParse(envelope({ rootChecksum: "abc" })).success).toBe(false);
    expect(creatorEventEnvelopeSchema.safeParse(envelope({ rootChecksum: undefined })).success).toBe(false);
  });
});

describe("CreatorEventEnvelope discriminated union", () => {
  it("narrows on type so a ready envelope exposes summary", () => {
    const envelope = {
      type: "ready",
      eventId: uuid(),
      sequence: 0,
      operationId: uuid(),
      createdAt: "2026-08-01T00:00:00.000Z",
      summary: "Skill siap.",
      caveats: [],
    } satisfies CreatorEventEnvelope;
    expect(envelope.type).toBe("ready");
    expect(readySummaryOf(envelope)).toBe("Skill siap.");
  });

  it("round-trips every event type through the envelope schema", () => {
    const operationId = uuid();
    const snapshot = [file("SKILL.md", SKILL_MD)];

    const fixtures: Array<CreatorEventEnvelope> = [
      { type: "session_started", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", mode: "autopilot", workflowRevisionId: uuid() },
      { type: "assistant_message", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", messageId: uuid(), content: "Halo" },
      { type: "admin_question", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", messageId: uuid(), question: "Lanjut?", context: null },
      { type: "assumption", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", summary: "Asumsi" },
      { type: "activity_started", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", activityId: uuid(), capability: "run_validation", title: "Validasi", detail: null },
      { type: "activity_completed", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", activityId: uuid(), capability: "run_validation", title: "Validasi", result: { valid: true } },
      { type: "activity_failed", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", activityId: uuid(), capability: "run_validation", title: "Validasi", errorCode: "provider_timeout" },
      {
        type: "working_files_changed", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z",
        operations: [{ id: uuid(), kind: "create", path: "SKILL.md", text: SKILL_MD, mimeType: "text/markdown" }],
        rootChecksum: rootChecksum(snapshot),
        changedPaths: ["SKILL.md"],
      },
      { type: "validation_result", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", status: "valid", errors: [], warnings: [] },
      { type: "test_cases_defined", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", testCases: [] },
      {
        type: "evaluation_result", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", id: uuid(), testCaseId: uuid(),
        candidate: { configuration: "candidate", response: "A", toolCalls: [], criteria: [], passed: true, errorCode: null },
        baseline: { configuration: "baseline", response: "B", toolCalls: [], criteria: [], passed: false, errorCode: null },
        comparison: { candidatePassed: true, baselinePassed: false, improved: true, summary: "Lebih baik." },
      },
      { type: "ready", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", summary: "Siap.", caveats: [] },
      { type: "stopped", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", reason: "admin" },
      { type: "error", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", code: "boom", message: "Gagal", retryable: false, subsystem: "workflow" },
      { type: "operation_completed", eventId: uuid(), sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", continue: false, workingFiles: snapshot, rootChecksum: rootChecksum(snapshot) },
    ];

    expect(fixtures).toHaveLength(15);
    for (const fixture of fixtures) {
      const parsed = creatorEventEnvelopeSchema.safeParse(fixture);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual(fixture);
        expect(parsed.data.type).toBe(fixture.type);
      }
    }
  });
});

describe("Skill Creator evaluation result contracts", () => {
  const evaluationResult = {
    id: uuid(),
    testCaseId: uuid(),
    candidate: {
      configuration: "candidate" as const,
      response: "PPID melayani publik transparan.",
      toolCalls: ["ppid_search"],
      criteria: [
        {
          criterion: { kind: "contains", value: "PPID" },
          passed: true,
          evidence: "Respons memuat teks yang diharapkan.",
        },
      ],
      passed: true,
      errorCode: null,
    },
    baseline: {
      configuration: "baseline" as const,
      response: "Maaf.",
      toolCalls: [],
      criteria: [],
      passed: false,
      errorCode: null,
    },
    comparison: {
      candidatePassed: true,
      baselinePassed: false,
      improved: true,
      summary: "Hasil kasus: kandidat lolos; baseline gagal.",
    },
  };

  it("accepts the exact evaluation result shape", () => {
    expect(creatorEvaluationResultSchema.safeParse(evaluationResult).success).toBe(true);
  });

  it("accepts evaluation_result events carrying this exact shape", () => {
    const parsed = creatorEventEnvelopeSchema.safeParse({
      type: "evaluation_result",
      eventId: uuid(),
      sequence: 0,
      operationId: uuid(),
      createdAt: "2026-08-01T00:00:00.000Z",
      ...evaluationResult,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a result missing the candidate or baseline side", () => {
    const { candidate, ...withoutCandidate } = evaluationResult;
    expect(creatorEvaluationResultSchema.safeParse(withoutCandidate).success).toBe(false);
    const { baseline, ...withoutBaseline } = evaluationResult;
    expect(creatorEvaluationResultSchema.safeParse(withoutBaseline).success).toBe(false);
  });

  it("rejects unknown keys on the result, sides, and comparison", () => {
    expect(creatorEvaluationResultSchema.safeParse({ ...evaluationResult, extra: true }).success).toBe(false);
    expect(creatorEvaluationSideSchema.safeParse({ ...evaluationResult.candidate, extra: true }).success).toBe(false);
    expect(creatorEvaluationResultSchema.safeParse({
      ...evaluationResult,
      comparison: { ...evaluationResult.comparison, cause: "x" },
    }).success).toBe(false);
  });

  it("enforces comparison.improved only as a syntactic boolean", () => {
    expect(creatorEvaluationResultSchema.safeParse({
      ...evaluationResult,
      comparison: { ...evaluationResult.comparison, improved: true },
    }).success).toBe(true);
    expect(creatorEvaluationResultSchema.safeParse({
      ...evaluationResult,
      comparison: { ...evaluationResult.comparison, improved: "true" },
    }).success).toBe(false);
    expect(creatorEvaluationResultSchema.safeParse({
      ...evaluationResult,
      comparison: { ...evaluationResult.comparison, improved: undefined },
    }).success).toBe(false);
  });
});

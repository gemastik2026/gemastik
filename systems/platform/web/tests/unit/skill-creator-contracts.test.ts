import { describe, expect, it } from "vitest";
import {
  CREATOR_PROTOCOL_VERSION,
  CREATOR_TOOL_NAMES,
  creatorCriterionSchema,
  creatorEventEnvelopeSchema,
  creatorEventTypeSchema,
  creatorEvaluationResultSchema,
  creatorEvaluationSideSchema,
  creatorModeSchema,
  creatorRunReasonSchema,
  creatorRunRequestSchema,
  creatorStatusSchema,
  creatorTestCaseSchema,
  creatorToolNameSchema,
  type CreatorEventEnvelope,
  type CreatorRunRequest,
} from "@/lib/skill-creator/contracts";
import {
  CREATOR_WORKSPACE_LIMITS,
  creatorWorkspacePatchOperationSchema,
  creatorWorkspaceSnapshotSchema,
  execShellInputSchema,
  type CreatorWorkspaceFile,
  type CreatorWorkspaceSnapshot,
} from "@/lib/skill-creator/workspace-contracts";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { skillWorkingFileSchema } from "@/lib/skills/schema";
import type { SkillWorkingFile } from "@/lib/skills/types";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

const SESSION_ID = "creator-session-test";

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

function workingFile(path: string, text: string): CreatorWorkspaceFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id: uuid(),
    path,
    mimeType: path.endsWith(".md") ? "text/markdown" : "text/plain",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    contentBase64: null,
  };
}

function binaryFile(path: string, bytes: Uint8Array): CreatorWorkspaceFile {
  return {
    id: uuid(),
    path,
    mimeType: "application/octet-stream",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: false,
    text: null,
    contentBase64: Buffer.from(bytes).toString("base64"),
  };
}

function skillWorkingFile(path: string, text: string): SkillWorkingFile {
  const file = workingFile(path, text);
  return {
    id: file.id,
    path: file.path,
    mimeType: file.mimeType,
    byteSize: file.byteSize,
    checksum: file.checksum,
    isText: file.isText,
    text: file.text,
    stagedFileToken: null,
    origin: { kind: "inline" },
  };
}

const validRunRequest: CreatorRunRequest = {
  version: CREATOR_PROTOCOL_VERSION,
  sessionId: SESSION_ID,
  operationId: uuid(),
  expectedWorkspaceVersion: 1,
  scope: { kind: "platform" },
  mode: "autopilot",
  transcript: [],
  context: [],
  testCases: [],
  evaluationResults: [],
  boundaryInstruction: null,
  runReason: "handshake",
};

describe("Skill Creator request contracts", () => {
  it("exposes only the eight current Creator capabilities", () => {
    expect(CREATOR_TOOL_NAMES).toEqual([
      "ask_admin", "exec_shell", "search_knowledge", "call_read_only_mcp",
      "define_test_cases", "run_validation", "run_behavioral_evaluation", "report_ready",
    ]);
    for (const name of CREATOR_TOOL_NAMES) {
      expect(creatorToolNameSchema.safeParse(name).success).toBe(true);
    }
  });

  it("accepts a run request without a client working package", () => {
    const result = creatorRunRequestSchema.safeParse({
      version: CREATOR_PROTOCOL_VERSION,
      sessionId: SESSION_ID,
      operationId: crypto.randomUUID(),
      expectedWorkspaceVersion: 1,
      scope: { kind: "platform" },
      mode: "autopilot",
      transcript: [],
      context: [],
      testCases: [],
      evaluationResults: [],
      boundaryInstruction: null,
      runReason: "handshake",
    });
    expect(result.success).toBe(true);
    expect(result.success && "workingFiles" in result.data).toBe(false);
  });

  it("accepts protocol version 1, the six generic statuses, and autopilot only", () => {
    expect(creatorRunRequestSchema.safeParse(validRunRequest).success).toBe(true);

    for (const status of ["idle", "running", "waiting_admin", "ready", "stopped", "error"]) {
      expect(creatorStatusSchema.safeParse(status).success).toBe(true);
    }

    expect(creatorModeSchema.safeParse("autopilot").success).toBe(true);
    expect(creatorModeSchema.safeParse("collaborative").success).toBe(false);
    expect(creatorRunRequestSchema.safeParse({ ...validRunRequest, mode: "collaborative" }).success).toBe(false);
  });

  it("accepts only explicit handshake, admin, and automatic continuation run reasons", () => {
    for (const reason of ["handshake", "admin_instruction", "automatic_continuation"] as const) {
      expect(creatorRunReasonSchema.safeParse(reason).success).toBe(true);
      expect(creatorRunRequestSchema.safeParse({ ...validRunRequest, runReason: reason }).success).toBe(true);
    }
    expect(creatorRunReasonSchema.safeParse("unknown").success).toBe(false);
    expect(creatorRunRequestSchema.safeParse({
      ...validRunRequest,
      runReason: undefined,
    }).success).toBe(false);
  });

  it("rejects version 2, fixed-stage statuses, unknown event types, unexpected request keys, and lifecycle-like tool names", () => {
    expect(creatorRunRequestSchema.safeParse({ ...validRunRequest, version: 2 }).success).toBe(false);
    expect(creatorRunRequestSchema.safeParse({ ...validRunRequest, unexpectedKey: true }).success).toBe(false);
    expect(creatorRunRequestSchema.safeParse({ ...validRunRequest, workingFiles: [] }).success).toBe(false);
    expect(creatorRunRequestSchema.safeParse({ ...validRunRequest, emitSessionStarted: true }).success).toBe(false);
    expect(creatorRunRequestSchema.safeParse({ ...validRunRequest, workflowRevisionId: uuid() }).success).toBe(false);

    for (const status of ["interview", "draft", "evaluation", "collecting"]) {
      expect(creatorStatusSchema.safeParse(status).success).toBe(false);
    }

    expect(creatorEventTypeSchema.safeParse("mystery_event").success).toBe(false);

    for (const name of ["save", "publish", "commit_revision", "apply_for_publication", "archive", "lifecycle"]) {
      expect(creatorToolNameSchema.safeParse(name).success).toBe(false);
    }
    for (const name of ["legacy_file_reader", "legacy_file_writer", "legacy_shell_checker"]) {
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
    const duplicated = creatorRunRequestSchema.safeParse({
      ...validRunRequest,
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
    expect(creatorRunRequestSchema.safeParse({
      ...validRunRequest,
      scope: { kind: "platform" },
    }).success).toBe(true);

    expect(creatorRunRequestSchema.safeParse({
      ...validRunRequest,
      scope: { kind: "workspace", institutionSlug: "kabupaten-malang" },
    }).success).toBe(true);
  });

  it("rejects a browser-supplied institution UUID on the scope", () => {
    expect(creatorRunRequestSchema.safeParse({
      ...validRunRequest,
      scope: { kind: "workspace", institutionSlug: "kabupaten-malang", institutionId: uuid() },
    }).success).toBe(false);

    expect(creatorRunRequestSchema.safeParse({
      ...validRunRequest,
      scope: { kind: "platform", institutionId: uuid() },
    }).success).toBe(false);
  });
});

describe("Skill Creator exec_shell contract", () => {
  it("accepts short UTF-8 commands and rejects NUL, whitespace-only, empty, oversized, and extra-key inputs", () => {
    expect(execShellInputSchema.safeParse({ command: "printf 'ok'" }).success).toBe(true);
    expect(execShellInputSchema.safeParse({ command: "x".repeat(CREATOR_WORKSPACE_LIMITS.commandBytes) }).success).toBe(true);

    expect(execShellInputSchema.safeParse({ command: "printf '\0'" }).success).toBe(false);
    expect(execShellInputSchema.safeParse({ command: "   " }).success).toBe(false);
    expect(execShellInputSchema.safeParse({ command: "" }).success).toBe(false);
    expect(execShellInputSchema.safeParse({ command: "x".repeat(CREATOR_WORKSPACE_LIMITS.commandBytes + 1) }).success).toBe(false);
    expect(execShellInputSchema.safeParse({ command: "printf 'ok'", cwd: "/workspace" }).success).toBe(false);
  });

  it("rejects commands that do not survive a lossless UTF-8 round trip and accepts multibyte text", () => {
    expect(execShellInputSchema.safeParse({ command: "printf 'héllo wörld'" }).success).toBe(true);
    expect(execShellInputSchema.safeParse({ command: "echo 😀" }).success).toBe(true);

    expect(execShellInputSchema.safeParse({ command: "\uD800" }).success).toBe(false);
    expect(execShellInputSchema.safeParse({ command: "printf '\uD800'" }).success).toBe(false);
    expect(execShellInputSchema.safeParse({ command: "\uDC00" }).success).toBe(false);
  });
});

describe("Skill Creator workspace snapshot and patch contracts", () => {
  it("accepts text snapshots carrying text and binary snapshots carrying contentBase64", () => {
    const text = workingFile("SKILL.md", SKILL_MD);
    const binary = binaryFile("assets/logo.bin", new Uint8Array([0, 1, 2, 250, 251, 255]));
    const snapshot = {
      workspaceVersion: 1,
      rootChecksum: rootChecksum([text, binary]),
      files: [text, binary],
    };
    expect(creatorWorkspaceSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(text.text).toBe(SKILL_MD);
    expect(text.contentBase64).toBeNull();
    expect(binary.text).toBeNull();
    expect(binary.contentBase64).toBe("AAEC+vv/");
  });

  it("rejects a snapshot with no files or with an inconsistent binary file", () => {
    const text = workingFile("SKILL.md", SKILL_MD);
    expect(creatorWorkspaceSnapshotSchema.safeParse({
      workspaceVersion: 1,
      rootChecksum: rootChecksum([text]),
      files: [],
    }).success).toBe(false);

    expect(creatorWorkspaceSnapshotSchema.safeParse({
      workspaceVersion: 1,
      rootChecksum: rootChecksum([text]),
      files: [{ ...binaryFile("assets/logo.bin", new Uint8Array([0, 1])), text: "x" }],
    }).success).toBe(false);
  });

  it("accepts structured create/update/rename/delete patch operations", () => {
    const ops = [
      { kind: "create", path: "SKILL.md", mimeType: "text/markdown", text: SKILL_MD, contentBase64: null },
      { kind: "update", path: "SKILL.md", beforeChecksum: sha256(new TextEncoder().encode(SKILL_MD)), mimeType: "text/markdown", text: SKILL_MD, contentBase64: null },
      { kind: "rename", from: "old.txt", to: "new.txt", beforeChecksum: "a".repeat(64) },
      { kind: "delete", path: "old.txt", beforeChecksum: "a".repeat(64) },
    ];
    for (const op of ops) {
      expect(creatorWorkspacePatchOperationSchema.safeParse(op).success).toBe(true);
    }
    expect(creatorWorkspacePatchOperationSchema.safeParse({ kind: "delete", path: "SKILL.md" }).success).toBe(false);
  });

  it("accepts a workspace file origin carrying only sessionId and checksum", () => {
    expect(skillWorkingFileSchema.safeParse({
      ...skillWorkingFile("SKILL.md", SKILL_MD),
      origin: { kind: "workspace", sessionId: SESSION_ID, checksum: sha256(new TextEncoder().encode(SKILL_MD)) },
    }).success).toBe(true);

    expect(skillWorkingFileSchema.safeParse({
      ...skillWorkingFile("SKILL.md", SKILL_MD),
      origin: { kind: "workspace", sessionId: SESSION_ID, checksum: "A".repeat(64) },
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
  const files = [workingFile("SKILL.md", SKILL_MD)];
  const snapshot: CreatorWorkspaceSnapshot = {
    workspaceVersion: 1,
    rootChecksum: rootChecksum(files),
    files,
  };

  function envelope(overrides: Record<string, unknown> = {}) {
    return {
      type: "operation_completed",
      version: CREATOR_PROTOCOL_VERSION,
      eventId: uuid(),
      sessionId: SESSION_ID,
      sequence: 0,
      operationId,
      createdAt: "2026-08-01T00:00:00.000Z",
      continue: false,
      workspaceVersion: snapshot.workspaceVersion,
      snapshot,
      rootChecksum: snapshot.rootChecksum,
      ...overrides,
    };
  }

  it("accepts operation_completed with a full valid snapshot and a lowercase root checksum", () => {
    expect(creatorEventEnvelopeSchema.safeParse(envelope()).success).toBe(true);
  });

  it("rejects operation_completed without a full valid snapshot or with a bad workspaceVersion", () => {
    expect(creatorEventEnvelopeSchema.safeParse(envelope({
      snapshot: { workspaceVersion: 1, rootChecksum: snapshot.rootChecksum, files: [] },
    })).success).toBe(false);
    expect(creatorEventEnvelopeSchema.safeParse(envelope({ workspaceVersion: 0 })).success).toBe(false);
  });

  it("rejects operation_completed without a 64-character lowercase root checksum", () => {
    expect(creatorEventEnvelopeSchema.safeParse(envelope({ rootChecksum: "A".repeat(64) })).success).toBe(false);
    expect(creatorEventEnvelopeSchema.safeParse(envelope({ rootChecksum: "abc" })).success).toBe(false);
    expect(creatorEventEnvelopeSchema.safeParse(envelope({ rootChecksum: undefined })).success).toBe(false);
  });

  it("rejects an event without session identity or protocol version", () => {
    const { version, sessionId, ...withoutIdentity } = envelope();
    expect(creatorEventEnvelopeSchema.safeParse(withoutIdentity).success).toBe(false);
    expect(creatorEventEnvelopeSchema.safeParse({ ...envelope(), sessionId: "short" }).success).toBe(false);
  });
});

describe("CreatorEventEnvelope discriminated union", () => {
  it("narrows on type so a ready envelope exposes summary", () => {
    const envelope = {
      type: "ready",
      version: CREATOR_PROTOCOL_VERSION,
      eventId: uuid(),
      sessionId: SESSION_ID,
      sequence: 0,
      operationId: uuid(),
      createdAt: "2026-08-01T00:00:00.000Z",
      summary: "Skill siap.",
      caveats: [],
    } satisfies CreatorEventEnvelope;
    expect(envelope.type).toBe("ready");
    expect(readySummaryOf(envelope)).toBe("Skill siap.");
  });

  it("uses the shell subsystem and rejects the legacy sandbox subsystem", () => {
    const base = {
      version: CREATOR_PROTOCOL_VERSION,
      eventId: uuid(),
      sessionId: SESSION_ID,
      sequence: 0,
      operationId: uuid(),
      createdAt: "2026-08-01T00:00:00.000Z",
      code: "boom",
      message: "Gagal",
      retryable: false,
    };
    expect(creatorEventEnvelopeSchema.safeParse({ ...base, type: "error", subsystem: "shell" }).success).toBe(true);
    expect(creatorEventEnvelopeSchema.safeParse({ ...base, type: "error", subsystem: "sandbox" }).success).toBe(false);
  });

  it("round-trips every event type through the envelope schema", () => {
    const operationId = uuid();
    const files = [workingFile("SKILL.md", SKILL_MD)];
    const snapshot: CreatorWorkspaceSnapshot = {
      workspaceVersion: 1,
      rootChecksum: rootChecksum(files),
      files,
    };

    const fixtures: Array<CreatorEventEnvelope> = [
      { type: "session_started", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", mode: "autopilot", workflowRevisionId: uuid() },
      { type: "assistant_message", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", messageId: uuid(), content: "Halo" },
      { type: "admin_question", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", messageId: uuid(), question: "Lanjut?", context: null },
      { type: "assumption", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", summary: "Asumsi" },
      { type: "activity_started", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", activityId: uuid(), capability: "run_validation", title: "Validasi", detail: null },
      { type: "activity_completed", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", activityId: uuid(), capability: "run_validation", title: "Validasi", result: { valid: true } },
      { type: "activity_failed", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", activityId: uuid(), capability: "run_validation", title: "Validasi", errorCode: "provider_timeout" },
      {
        type: "working_files_changed", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z",
        workspaceVersion: 1,
        rootChecksum: snapshot.rootChecksum,
        changedPaths: ["SKILL.md"],
        diff: { created: ["SKILL.md"], updated: [], deleted: [], renamed: [] },
      },
      { type: "validation_result", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", status: "valid", errors: [], warnings: [] },
      { type: "test_cases_defined", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", testCases: [] },
      {
        type: "evaluation_result", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", id: uuid(), testCaseId: uuid(),
        candidate: { configuration: "candidate", response: "A", toolCalls: [], criteria: [], passed: true, errorCode: null },
        baseline: { configuration: "baseline", response: "B", toolCalls: [], criteria: [], passed: false, errorCode: null },
        comparison: { candidatePassed: true, baselinePassed: false, improved: true, summary: "Lebih baik." },
      },
      { type: "ready", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", summary: "Siap.", caveats: [] },
      { type: "stopped", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", reason: "admin" },
      { type: "error", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", code: "boom", message: "Gagal", retryable: false, subsystem: "shell" },
      { type: "operation_completed", version: CREATOR_PROTOCOL_VERSION, eventId: uuid(), sessionId: SESSION_ID, sequence: 0, operationId, createdAt: "2026-08-01T00:00:00.000Z", continue: false, workspaceVersion: 1, snapshot, rootChecksum: snapshot.rootChecksum },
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
      version: CREATOR_PROTOCOL_VERSION,
      eventId: uuid(),
      sessionId: SESSION_ID,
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

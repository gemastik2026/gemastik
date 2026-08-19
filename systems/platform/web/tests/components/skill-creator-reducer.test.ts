import { describe, expect, it } from "vitest";
import { sha256 } from "@/lib/skills/checksum";
import type {
  CreatorContextItem,
  CreatorEvaluationResult,
  CreatorEventEnvelope,
  CreatorEventType,
  CreatorStatus,
  CreatorTestCase,
} from "@/lib/skill-creator/contracts";
import type { SkillWorkingFile } from "@/lib/skills/types";
import {
  createInitialSkillCreatorState,
  skillCreatorReducer,
  type SkillCreatorState,
} from "@/components/skill-creator/reducer";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000002";
const TARGET_SKILL_ID = "00000000-0000-4000-8000-000000000003";
const BASELINE_REVISION_ID = "00000000-0000-4000-8000-000000000004";
const OPERATION_ID = "00000000-0000-4000-8000-000000000005";

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

function textFile(path: string, text: string, id: string = uuid()): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id,
    path,
    mimeType: "text/markdown",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "inline" },
  };
}

function testCase(id: string): CreatorTestCase {
  return {
    id,
    name: "Kasus uji",
    prompt: "Jawab pertanyaan.",
    criteria: [{ kind: "contains", value: "jawaban" }],
  };
}

function evaluationResult(id: string): CreatorEvaluationResult {
  return {
    id,
    testCaseId: uuid(),
    candidate: {
      configuration: "candidate",
      response: "jawaban kandidat",
      toolCalls: [],
      criteria: [],
      passed: true,
      errorCode: null,
    },
    baseline: {
      configuration: "baseline",
      response: "jawaban baseline",
      toolCalls: [],
      criteria: [],
      passed: false,
      errorCode: null,
    },
    comparison: {
      candidatePassed: true,
      baselinePassed: false,
      improved: true,
      summary: "Kandidat lebih baik.",
    },
  };
}

function makeState(overrides: Partial<SkillCreatorState> = {}): SkillCreatorState {
  const files = [textFile("SKILL.md", "# Demo skill\n", uuid())];
  return {
    ...createInitialSkillCreatorState({
      sessionId: SESSION_ID,
      workflowRevisionId: WORKFLOW_REVISION_ID,
      targetSkillId: TARGET_SKILL_ID,
      baselineRevisionId: BASELINE_REVISION_ID,
      files,
    }),
    ...overrides,
  };
}

function envelope(type: CreatorEventType, overrides: Record<string, unknown> = {}): CreatorEventEnvelope {
  const eventId = uuid();
  const base = {
    type,
    eventId,
    sequence: 0,
    operationId: OPERATION_ID,
    createdAt: "2026-08-01T00:00:00.000Z",
  };
  switch (type) {
    case "session_started":
      return { ...base, mode: "autopilot", workflowRevisionId: WORKFLOW_REVISION_ID, ...overrides } as unknown as CreatorEventEnvelope;
    case "assistant_message":
      return { ...base, messageId: uuid(), content: "Respons asisten.", ...overrides } as unknown as CreatorEventEnvelope;
    case "admin_question":
      return { ...base, messageId: uuid(), question: "Lanjut?", context: null, ...overrides } as unknown as CreatorEventEnvelope;
    case "assumption":
      return { ...base, summary: "Asumsi dicatat.", ...overrides } as unknown as CreatorEventEnvelope;
    case "activity_started":
      return { ...base, activityId: uuid(), capability: "run_validation", title: "Validasi", detail: null, ...overrides } as unknown as CreatorEventEnvelope;
    case "activity_completed":
      return { ...base, activityId: uuid(), capability: "run_validation", title: "Validasi", result: { ok: true }, ...overrides } as unknown as CreatorEventEnvelope;
    case "activity_failed":
      return { ...base, activityId: uuid(), capability: "run_validation", title: "Validasi", errorCode: "CREATOR_PROVIDER_FAILURE", ...overrides } as unknown as CreatorEventEnvelope;
    case "working_files_changed":
      return { ...base, operations: [], rootChecksum: "0".repeat(64), changedPaths: [], ...overrides } as unknown as CreatorEventEnvelope;
    case "validation_result":
      return { ...base, status: "valid", errors: [], warnings: [], ...overrides } as unknown as CreatorEventEnvelope;
    case "test_cases_defined":
      return { ...base, testCases: [], ...overrides } as unknown as CreatorEventEnvelope;
    case "evaluation_result":
      return { ...base, ...evaluationResult(uuid()), ...overrides } as unknown as CreatorEventEnvelope;
    case "ready":
      return { ...base, summary: "Draft siap.", caveats: [], ...overrides } as unknown as CreatorEventEnvelope;
    case "stopped":
      return { ...base, reason: "admin", ...overrides } as unknown as CreatorEventEnvelope;
    case "error":
      return { ...base, code: "CREATOR_TOOL_FAILED", message: "Gagal.", retryable: true, subsystem: "workflow", ...overrides } as unknown as CreatorEventEnvelope;
    case "operation_completed":
      return {
        ...base,
        continue: false,
        workingFiles: [textFile("SKILL.md", "# Next\n")],
        rootChecksum: "0".repeat(64),
        ...overrides,
      } as unknown as CreatorEventEnvelope;
    default:
      throw new Error(`Unhandled event type ${type}`);
  }
}

function contextItem(overrides: Partial<CreatorContextItem> = {}): CreatorContextItem {
  return {
    id: uuid(),
    kind: "tool_result",
    content: { code: "OK" },
    ...overrides,
  };
}

function stateAtVersion(workspaceVersion: number): SkillCreatorState {
  const state = makeState() as SkillCreatorState & { workspaceVersion: number };
  state.workspaceVersion = workspaceVersion;
  return state;
}

function completedEvent(workspaceVersion: number): CreatorEventEnvelope {
  const files = [textFile("SKILL.md", `# Server ${workspaceVersion}\n`)];
  return {
    ...envelope("operation_completed"),
    continue: false,
    workspaceVersion,
    snapshot: {
      workspaceVersion,
      files: files.map(({ id, path, mimeType, byteSize, checksum, isText, text }) => ({
        id,
        path,
        mimeType,
        byteSize,
        checksum,
        isText,
        text,
        contentBase64: null,
      })),
      rootChecksum: "0".repeat(64),
    },
    rootChecksum: "0".repeat(64),
  } as unknown as CreatorEventEnvelope;
}

describe("Skill Creator browser reducer", () => {
  it("accepts a complete operation snapshot after multiple internal promotions", () => {
    const state = stateAtVersion(3);
    const next = skillCreatorReducer(state, { type: "EVENT", event: completedEvent(5) });
    expect(next.workspaceVersion).toBe(5);
    expect(next.lastStableFiles).not.toEqual(state.lastStableFiles);
    expect(next.error).toBeNull();
  });

  it("accepts an operation completion at the current version for a no-op boundary", () => {
    const state = stateAtVersion(3);
    const next = skillCreatorReducer(state, { type: "EVENT", event: completedEvent(3) });

    expect(next.error).toBeNull();
    expect(next.workspaceVersion).toBe(3);
    expect(next.lastStableFiles).toBe(state.lastStableFiles);
  });

  it("marks a gone session recoverable without replacing the stable draft", () => {
    const state = stateAtVersion(3);
    const next = skillCreatorReducer(state, { type: "SESSION_GONE" } as never);
    expect(next.status).toBe("error");
    expect((next as SkillCreatorState & { canRecoverSession: boolean }).canRecoverSession).toBe(true);
    expect((next as SkillCreatorState & { workspaceVersion: number }).workspaceVersion).toBe(3);
    expect(next.lastStableFiles).toBe(state.lastStableFiles);
  });

  it("initializes idle autopilot state and stores the pinned workflow and baseline IDs", () => {
    const state = makeState();
    expect(state.status).toBe("idle");
    expect(state.sessionId).toBe(SESSION_ID);
    expect(state.workflowRevisionId).toBe(WORKFLOW_REVISION_ID);
    expect(state.targetSkillId).toBe(TARGET_SKILL_ID);
    expect(state.baselineRevisionId).toBe(BASELINE_REVISION_ID);
    expect(state.transcript).toEqual([]);
    expect(state.context).toEqual([]);
    expect(state.events).toEqual([]);
    expect(state.timeline).toEqual([]);
    expect(state.activeOperationId).toBeNull();
    expect(state.queuedBoundaryInstructions).toEqual([]);
    expect(state.error).toBeNull();
    expect(state.selectedArtifact).toBeNull();
  });

  it("appends admin messages chronologically with a shared timeline entry", () => {
    let state = makeState();
    state = skillCreatorReducer(state, { type: "COMPOSER_SUBMITTED", instruction: "pertama" });
    state = skillCreatorReducer(state, { type: "COMPOSER_SUBMITTED", instruction: "kedua" });

    expect(state.transcript.map((item) => item.content)).toEqual(["pertama", "kedua"]);
    expect(state.transcript.every((item) => item.role === "admin")).toBe(true);
    expect(state.transcript[0]!.id).not.toBe(state.transcript[1]!.id);
    expect(state.timeline).toEqual([
      { kind: "transcript", id: state.transcript[0]!.id },
      { kind: "transcript", id: state.transcript[1]!.id },
    ]);
  });

  it("queues a composer submission during a running operation without touching the active request", () => {
    const state = makeState({
      status: "running",
      activeOperationId: OPERATION_ID,
      activeOperationBaseRootChecksum: "a".repeat(64),
    });
    const next = skillCreatorReducer(state, { type: "COMPOSER_SUBMITTED", instruction: "koreksi" });

    expect(next.queuedBoundaryInstructions).toEqual(["koreksi"]);
    expect(next.activeOperationId).toBe(OPERATION_ID);
    expect(next.status).toBe("running");
    expect(next.transcript).toHaveLength(1);
  });

  it("maps every display event type onto one of the six generic statuses", () => {
    const cases: Array<[CreatorEventType, CreatorStatus]> = [
      ["session_started", "running"],
      ["assistant_message", "running"],
      ["admin_question", "waiting_admin"],
      ["assumption", "running"],
      ["activity_started", "running"],
      ["activity_completed", "running"],
      ["activity_failed", "running"],
      ["working_files_changed", "running"],
      ["validation_result", "running"],
      ["test_cases_defined", "running"],
      ["evaluation_result", "running"],
      ["ready", "ready"],
      ["stopped", "stopped"],
      ["error", "error"],
    ];
    for (const [type, expected] of cases) {
      const event = envelope(type);
      const next = skillCreatorReducer(makeState(), { type: "EVENT", event });
      expect(next.status, type).toBe(expected);
      if (type === "error") {
        expect(next.error, type).toEqual({
          code: (event as unknown as { code: string }).code,
          message: (event as unknown as { message: string }).message,
          retryable: (event as unknown as { retryable: boolean }).retryable,
        });
      } else {
        expect(next.error, type).toBeNull();
      }
      expect(next.timeline.at(-1), type).not.toBeUndefined();
      if (type === "assistant_message" || type === "admin_question") {
        expect(next.events.some((entry) => entry.eventId === event.eventId), type).toBe(false);
        const messageId = type === "assistant_message"
          ? (event as unknown as { messageId: string }).messageId
          : (event as unknown as { messageId: string }).messageId;
        expect(next.timeline.at(-1)!.id, type).toBe(messageId);
      } else {
        expect(next.events.some((entry) => entry.eventId === event.eventId), type).toBe(true);
        expect(next.timeline.at(-1)!.id, type).toBe(event.eventId);
      }
    }
  });

  it("rejects operation_completed when its workspace version is stale", () => {
    const state = makeState({ status: "running" });
    const next = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("operation_completed", { workspaceVersion: state.workspaceVersion - 1 }),
    });
    expect(next).not.toBe(state);
    expect(next.error?.code).toBe("CREATOR_WORKSPACE_VERSION_GAP");
  });

  it("settles a non-continuing text-only operation at an admin checkpoint", () => {
    const state = makeState({ status: "running" });
    const next = skillCreatorReducer(state, {
      type: "EVENT",
      event: completedEvent(state.workspaceVersion),
    });

    expect(next.status).toBe("waiting_admin");
    expect(next.error).toBeNull();
  });

  it("does not apply a working_files_changed event to the editor files", () => {
    const state = makeState();
    const next = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("working_files_changed"),
    });

    expect(next.studio.files).toBe(state.studio.files);
    expect(next.lastStableFiles).toBe(state.lastStableFiles);
    expect(next.status).toBe("running");
  });

  it("invalidates behavioral evidence when the workspace changes", () => {
    let state = makeState();
    state = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("test_cases_defined", { testCases: [testCase("tc-1")] }),
    });
    state = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("evaluation_result", { ...evaluationResult("tc-1") }),
    });
    const next = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("working_files_changed"),
    });
    expect(next.evaluationResults).toEqual([]);
  });

  it("reflects validation results and defined test cases in the studio", () => {
    let state = makeState();
    state = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("validation_result", {
        status: "invalid",
        errors: [{ code: "E1", message: "rusak", path: "SKILL.md" }],
        warnings: [],
      }),
    });
    expect(state.studio.validation).toEqual({
      status: "invalid",
      errors: [{ code: "E1", message: "rusak", path: "SKILL.md" }],
      warnings: [],
    });

    state = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("test_cases_defined", { testCases: [testCase("tc-1")] }),
    });
    expect(state.testCases).toEqual([testCase("tc-1")]);
    expect(state.evaluationResults).toEqual([]);

    const evaluation = evaluationResult("ev-1");
    state = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("evaluation_result", { ...evaluation }),
    });
    expect(state.evaluationResults).toEqual([evaluation]);
  });

  it("replaces files and lastStableFiles only through a committed operation snapshot", () => {
    const nextFiles = [textFile("SKILL.md", "# Version 2\n", "file-v2")];
    const state = makeState({ selectedArtifact: { kind: "validation" } });
    const next = skillCreatorReducer(state, {
      type: "COMMIT_OPERATION_SNAPSHOT",
      files: nextFiles,
      rootChecksum: "c".repeat(64),
    });

    expect(next.studio.files).toBe(nextFiles);
    expect(next.lastStableFiles).toBe(nextFiles);
    expect(next.studio.dirty).toBe(true);
    expect(next.selectedArtifact).toEqual({ kind: "validation" });
  });

  it("dispatches an error while retaining the last stable files", () => {
    const committed = [textFile("SKILL.md", "# Version 2\n", "file-v2")];
    let state = makeState();
    state = skillCreatorReducer(state, {
      type: "COMMIT_OPERATION_SNAPSHOT",
      files: committed,
      rootChecksum: "c".repeat(64),
    });
    const before = state.lastStableFiles;

    state = skillCreatorReducer(state, {
      type: "ERROR",
      error: { code: "CREATOR_STREAM_INVALID", message: "Stream rusak.", retryable: true },
    });

    expect(state.status).toBe("error");
    expect(state.error).toEqual({
      code: "CREATOR_STREAM_INVALID",
      message: "Stream rusak.",
      retryable: true,
    });
    expect(state.activeOperationId).toBeNull();
    expect(state.lastStableFiles).toBe(before);
  });

  it("clears the active operation and queue on Stop while retaining the stable draft", () => {
    const files = [textFile("SKILL.md", "# Version 2\n", "file-v2")];
    const evaluation = evaluationResult("ev-1");
    const message = {
      id: uuid(),
      role: "admin" as const,
      content: "pertahankan",
      createdAt: "2026-08-01T00:00:00.000Z",
    };
    const initial = createInitialSkillCreatorState({
      sessionId: SESSION_ID,
      workflowRevisionId: WORKFLOW_REVISION_ID,
      targetSkillId: TARGET_SKILL_ID,
      baselineRevisionId: BASELINE_REVISION_ID,
      files,
    });
    let state: SkillCreatorState = {
      ...initial,
      status: "running",
      activeOperationId: OPERATION_ID,
      activeOperationBaseRootChecksum: "a".repeat(64),
      queuedBoundaryInstructions: ["instruksi pending"],
      lastStableFiles: files,
      testCases: [testCase("tc-1")],
      evaluationResults: [evaluation],
      transcript: [message],
      timeline: [{ kind: "transcript", id: message.id }],
      selectedArtifact: { kind: "test_cases" },
    };

    state = skillCreatorReducer(state, { type: "STOPPED" });

    expect(state.status).toBe("stopped");
    expect(state.activeOperationId).toBeNull();
    expect(state.activeOperationBaseRootChecksum).toBeNull();
    expect(state.queuedBoundaryInstructions).toEqual([]);
    expect(state.lastStableFiles).toBe(files);
    expect(state.studio.files).toBe(files);
    expect(state.transcript).toEqual([message]);
    expect(state.timeline).toHaveLength(1);
    expect(state.testCases).toEqual([testCase("tc-1")]);
    expect(state.evaluationResults).toEqual([evaluation]);
    expect(state.error).toBeNull();
  });

  it("returns an error status to running on retry without clearing state", () => {
    const files = [textFile("SKILL.md", "# Version 2\n", "file-v2")];
    const message = {
      id: uuid(),
      role: "admin" as const,
      content: "retry ini",
      createdAt: "2026-08-01T00:00:00.000Z",
    };
    let state = makeState({
      status: "error",
      error: { code: "CREATOR_PROVIDER_FAILURE", message: "Provider turun.", retryable: true },
      lastStableFiles: files,
      transcript: [message],
      context: [contextItem()],
      testCases: [testCase("tc-1")],
    });

    state = skillCreatorReducer(state, { type: "RETRY" });

    expect(state.status).toBe("running");
    expect(state.error).toBeNull();
    expect(state.lastStableFiles).toBe(files);
    expect(state.transcript).toEqual([message]);
    expect(state.context).toHaveLength(1);
    expect(state.testCases).toHaveLength(1);
  });

  it("appends context items", () => {
    const item = contextItem({
      kind: "local_edit_conflict",
      content: { code: "CREATOR_LOCAL_EDIT_CONFLICT", submittedRootChecksum: "a", currentRootChecksum: "b" },
    });
    const next = skillCreatorReducer(makeState(), { type: "CONTEXT_APPENDED", item });
    expect(next.context).toEqual([item]);
  });

  it("restarts from the saved page snapshot and clears session content", () => {
    const saved = [textFile("SKILL.md", "# Saved\n", "file-saved")];
    const working = [textFile("SKILL.md", "# Edited\n", "file-edited")];
    const message = {
      id: uuid(),
      role: "admin" as const,
      content: "sebelumnya",
      createdAt: "2026-08-01T00:00:00.000Z",
    };
    let state = makeState({
      savedFiles: saved,
      lastStableFiles: working,
      status: "error",
      error: { code: "CREATOR_PROVIDER_FAILURE", message: "Turun.", retryable: true },
      queuedBoundaryInstructions: ["pending"],
      transcript: [message],
      context: [contextItem()],
      events: [envelope("assumption")],
      timeline: [{ kind: "transcript", id: message.id }],
      testCases: [testCase("tc-1")],
      evaluationResults: [evaluationResult("ev-1")],
      selectedArtifact: { kind: "validation" },
    });

    state = skillCreatorReducer(state, { type: "RESTART_FROM_SAVED" });

    expect(state.status).toBe("idle");
    expect(state.studio.files).toBe(saved);
    expect(state.lastStableFiles).toBe(saved);
    expect(state.transcript).toEqual([]);
    expect(state.context).toEqual([]);
    expect(state.events).toEqual([]);
    expect(state.timeline).toEqual([]);
    expect(state.testCases).toEqual([]);
    expect(state.evaluationResults).toEqual([]);
    expect(state.queuedBoundaryInstructions).toEqual([]);
    expect(state.selectedArtifact).toBeNull();
    expect(state.error).toBeNull();
  });

  it("interleaves transcript and event ids on one timeline in arrival order", () => {
    let state = makeState();
    state = skillCreatorReducer(state, { type: "COMPOSER_SUBMITTED", instruction: "a" });
    state = skillCreatorReducer(state, { type: "EVENT", event: envelope("activity_started") });
    state = skillCreatorReducer(state, {
      type: "EVENT",
      event: envelope("assistant_message", { content: "balasan asisten" }),
    });
    state = skillCreatorReducer(state, { type: "EVENT", event: envelope("evaluation_result") });

    expect(state.timeline.map((entry) => entry.kind)).toEqual([
      "transcript",
      "event",
      "transcript",
      "event",
    ]);
    expect(state.timeline[0]!.id).toBe(state.transcript[0]!.id);
    expect(state.timeline[1]!.id).toBe(state.events[0]!.eventId);
    expect(state.timeline[2]!.id).toBe(state.transcript[1]!.id);
    expect(state.timeline[3]!.id).toBe(state.events[1]!.eventId);
    expect(state.transcript[1]!.role).toBe("assistant");
  });

  it("reuses the studio reducer while keeping manual edits optimistic", () => {
    let state = makeState();
    state = skillCreatorReducer(state, {
      type: "STUDIO_ACTION",
      action: { type: "UPDATE_FILE", path: "SKILL.md", text: "# Edited\n" },
    });

    expect(state.studio.files[0]!.text).toBe("# Edited\n");
    expect(state.lastStableFiles[0]!.text).toBe("# Demo skill\n");
    expect(state.studio.dirty).toBe(true);
    expect(state.studio.validation).toBeNull();
  });

  it("tracks a started operation and its base checksum", () => {
    const next = skillCreatorReducer(makeState(), {
      type: "OPERATION_STARTED",
      operationId: OPERATION_ID,
      baseRootChecksum: "d".repeat(64),
    });
    expect(next.status).toBe("running");
    expect(next.activeOperationId).toBe(OPERATION_ID);
    expect(next.activeOperationBaseRootChecksum).toBe("d".repeat(64));
    expect(next.error).toBeNull();
  });

  it("selects an artifact", () => {
    const next = skillCreatorReducer(makeState(), {
      type: "SELECT_ARTIFACT",
      artifact: { kind: "evaluation", resultId: "ev-1" },
    });
    expect(next.selectedArtifact).toEqual({ kind: "evaluation", resultId: "ev-1" });
  });

  it("reload behavior is naturally empty because no persistence read/write action exists", () => {
    const files = [textFile("SKILL.md", "# Reload\n", "file-reload")];
    let busy = createInitialSkillCreatorState({
      sessionId: SESSION_ID,
      workflowRevisionId: WORKFLOW_REVISION_ID,
      targetSkillId: null,
      baselineRevisionId: null,
      files,
    });
    busy = skillCreatorReducer(busy, { type: "COMPOSER_SUBMITTED", instruction: "halo" });
    busy = skillCreatorReducer(busy, {
      type: "EVENT",
      event: envelope("assistant_message", { content: "hai" }),
    });
    expect(busy.transcript).toHaveLength(2);
    expect(busy.timeline).toHaveLength(2);

    const reloaded = createInitialSkillCreatorState({
      sessionId: SESSION_ID,
      workflowRevisionId: WORKFLOW_REVISION_ID,
      targetSkillId: null,
      baselineRevisionId: null,
      files,
    });
    expect(reloaded.transcript).toEqual([]);
    expect(reloaded.context).toEqual([]);
    expect(reloaded.events).toEqual([]);
    expect(reloaded.timeline).toEqual([]);
    expect(reloaded.testCases).toEqual([]);
    expect(reloaded.status).toBe("idle");
    expect(reloaded.error).toBeNull();
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  runCreatorOperation,
  type CreatorOperationResult,
  type RunCreatorOperationInput,
} from "@/lib/skill-creator/orchestrator";
import type { CreatorModelTurn, CreatorModelPort } from "@/lib/skill-creator/model";
import {
  CREATOR_PROTOCOL_VERSION,
  creatorEventEnvelopeSchema,
  type CreatorEventEnvelope,
  type CreatorRunRequest,
  type CreatorToolName,
} from "@/lib/skill-creator/contracts";
import type {
  CreatorToolExecutionResult,
  CreatorToolExecutionContext,
} from "@/lib/skill-creator/tools";
import type { PinnedCreatorWorkflow } from "@/lib/skill-creator/workflow";
import { CreatorWorkspaceError } from "@/lib/skill-creator/workspace-contracts";
import type {
  CreatorSessionInfo,
  CreatorWorkspaceCommandOutcome,
  CreatorWorkspaceManager,
  CreatorWorkspaceSnapshot,
} from "@/lib/skill-creator/workspace-contracts";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type { SkillWorkingFile } from "@/lib/skills/types";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

const WORKFLOW_TEXT = `You coordinate creation and revision of an Agent Skill package.`;

const SESSION_ID = "creator-session-test-0001";
const ACTOR_ID = "00000000-0000-4000-8000-0000000000a1";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-0000000000b3";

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

function snapshot(version = 1, files: SkillWorkingFile[] = [file(SKILL_ENTRYPOINT, SKILL_MD)]): CreatorWorkspaceSnapshot {
  return {
    workspaceVersion: version,
    rootChecksum: rootChecksum(files),
    files: files.map((entry) => ({
      id: entry.id,
      path: entry.path,
      mimeType: entry.mimeType,
      byteSize: entry.byteSize,
      checksum: entry.checksum,
      isText: entry.isText,
      text: entry.text,
      contentBase64: null,
    })),
  };
}

function makeSession(overrides: Partial<CreatorSessionInfo> = {}): CreatorSessionInfo {
  return {
    sessionId: SESSION_ID,
    workflowRevisionId: WORKFLOW_REVISION_ID,
    target: {
      agentId: "agent-1",
      skillId: null,
      packageId: null,
      baselineRevisionId: null,
      expectedLockVersion: 1,
    },
    snapshot: snapshot(1),
    ...overrides,
  };
}

function makeRequest(overrides: Partial<CreatorRunRequest> = {}): CreatorRunRequest {
  return {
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
    ...overrides,
  };
}

function makeWorkflow(): PinnedCreatorWorkflow {
  return {
    skillId: uuid(),
    revisionId: WORKFLOW_REVISION_ID,
    rootChecksum: rootChecksum([file(SKILL_ENTRYPOINT, SKILL_MD)]),
    instructions: WORKFLOW_TEXT,
    files: [file(SKILL_ENTRYPOINT, SKILL_MD)],
  };
}

type ScriptedTurn = {
  assistantContent?: string;
  toolCalls?: Array<{ name: CreatorToolName; arguments: unknown }>;
  reject?: Error;
};

function scriptedModel(turns: ScriptedTurn[]) {
  const queue = [...turns];
  const decide = vi.fn<CreatorModelPort["decide"]>(async () => {
    const turn = queue.shift();
    if (!turn) throw new Error("Model script exhausted");
    if (turn.reject) throw turn.reject;
    return {
      assistantContent: turn.assistantContent ?? "",
      toolCalls: turn.toolCalls ?? [],
      usage: { promptTokens: 1, completionTokens: 1 },
    };
  });
  return { decide };
}

function executedResult(
  name: CreatorToolName,
  events: CreatorToolExecutionResult["events"],
  overrides: Partial<Pick<CreatorToolExecutionResult, "validation" | "testCases" | "evaluationResults" | "contextItems">> = {},
): CreatorToolExecutionResult {
  return {
    kind: "executed",
    status: "continue",
    events,
    validation: { status: "valid", errors: [], warnings: [] },
    testCases: [],
    evaluationResults: [],
    contextItems: [],
    ...overrides,
  };
}

function activityEvents(name: CreatorToolName) {
  const activityId = uuid();
  return [
    { type: "activity_started" as const, activityId, capability: name, title: "Aktivitas", detail: null },
    { type: "activity_completed" as const, activityId, capability: name, title: "Aktivitas", result: { ok: true } },
  ];
}

function shellEvents() {
  const activityId = uuid();
  return [
    { type: "activity_started" as const, activityId, capability: "exec_shell" as const, title: "Menjalankan command shell", detail: "binary shell, kategori pendek, 9 karakter" },
    {
      type: "working_files_changed" as const,
      workspaceVersion: 2,
      rootChecksum: "a".repeat(64),
      changedPaths: [SKILL_ENTRYPOINT],
      diff: { created: [], updated: [SKILL_ENTRYPOINT], deleted: [], renamed: [] },
    },
    { type: "activity_completed" as const, activityId, capability: "exec_shell" as const, title: "Menjalankan command shell", result: { exitCode: 0, workspaceVersion: 2, promoted: true } },
  ];
}

function scriptedRegistry(
  script: Partial<Record<CreatorToolName, CreatorToolExecutionResult>> & {
    dynamic?: (call: { name: CreatorToolName; arguments: unknown }, ctx: CreatorToolExecutionContext) => Promise<CreatorToolExecutionResult> | CreatorToolExecutionResult;
  } = {},
) {
  const execute = vi.fn(async (
    call: { name: CreatorToolName; arguments: unknown },
    ctx: CreatorToolExecutionContext,
  ): Promise<CreatorToolExecutionResult> => {
    if (script.dynamic) return script.dynamic(call, ctx);
    const entry = script[call.name];
    if (!entry) throw new Error(`No scripted result for ${call.name}`);
    return entry;
  });
  return {
    definitions: [{ name: "exec_shell", description: "x", inputSchema: { type: "object" } }],
    execute,
  };
}

function makeManager(getSessionImpl?: CreatorWorkspaceManager["getSession"]): CreatorWorkspaceManager {
  const latestSnapshot = snapshot(1);
  return {
    createSession: vi.fn(),
    getSession: getSessionImpl ?? vi.fn(async () => makeSession({ snapshot: latestSnapshot })),
    readStablePackage: vi.fn(),
    executeShell: vi.fn(async () => ({
      execution: { exitCode: 0, stdout: "ok", stderr: "", stdoutTruncated: false, stderrTruncated: false, timedOut: false, resourceLimit: "none" },
      promoted: true,
      workspaceVersion: 2,
      snapshot: snapshot(2),
      rootChecksum: snapshot(2).rootChecksum,
      changedPaths: [SKILL_ENTRYPOINT],
      diff: { created: [], updated: [SKILL_ENTRYPOINT], deleted: [], renamed: [] },
      errorCode: null,
    }) as CreatorWorkspaceCommandOutcome),
    applyManualPatch: vi.fn(),
    stop: vi.fn(),
    sweepExpired: vi.fn(),
    cleanupOrphans: vi.fn(),
    dispose: vi.fn(),
  } as unknown as CreatorWorkspaceManager;
}

async function collect(input: RunCreatorOperationInput) {
  const events: CreatorEventEnvelope[] = [];
  const iterator = runCreatorOperation(input);
  let result: CreatorOperationResult;
  while (true) {
    const step = await iterator.next();
    if (step.done) {
      result = step.value;
      break;
    }
    events.push(step.value);
  }
  return { events, result: result! };
}

function baseInput(overrides: Partial<RunCreatorOperationInput> = {}): RunCreatorOperationInput {
  return {
    session: makeSession(),
    request: makeRequest(),
    workflow: makeWorkflow(),
    model: scriptedModel([]),
    tools: scriptedRegistry(),
    manager: makeManager(),
    signal: new AbortController().signal,
    actorId: ACTOR_ID,
    scope: { kind: "platform" },
    ...overrides,
  };
}

const sensitiveKey = /authorization|cookie|password|token|secret|credential|endpoint|api[_-]?key|reasoning|thinking|header/i;

function assertNoSensitiveKeys(value: unknown, path = "$") {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoSensitiveKeys(entry, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      expect(key, `${path}.${key}`).not.toMatch(sensitiveKey);
      assertNoSensitiveKeys(nested, `${path}.${key}`);
    }
  }
}

describe("Skill Creator operation orchestrator", () => {
  it("verifies the server snapshot at the operation boundary before calling the model", async () => {
    const getSession = vi.fn(async () => makeSession());
    const model = scriptedModel([{ assistantContent: "Saya akan memeriksa paket." }]);
    const manager = makeManager(getSession);
    const input = baseInput({ model, manager });

    const { result } = await collect(input);

    expect(getSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION_ID, actorId: ACTOR_ID }));
    expect(model.decide).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("running");
    expect(result.continue).toBe(true);
  });

  it("emits assistant text before its tool activity and sequences every envelope with session identity", async () => {
    const turn: ScriptedTurn = {
      assistantContent: "Saya akan memeriksa paket.",
      toolCalls: [{ name: "exec_shell", arguments: { command: "printf 'ok'" } }],
    };
    const input = baseInput({
      model: scriptedModel([turn]),
      tools: scriptedRegistry({ exec_shell: executedResult("exec_shell", shellEvents()) }),
    });

    const { events, result } = await collect(input);

    const assistantIndex = events.findIndex((event) => event.type === "assistant_message");
    const activityIndex = events.findIndex((event) => event.type === "activity_started");
    expect(assistantIndex).toBeGreaterThanOrEqual(0);
    expect(activityIndex).toBeGreaterThan(assistantIndex);
    expect(events[events.length - 1]?.type).toBe("operation_completed");
    expect(result.status).toBe("running");
    expect(result.continue).toBe(true);

    events.forEach((event, index) => {
      expect(creatorEventEnvelopeSchema.safeParse(event).success).toBe(true);
      expect(event.sequence).toBe(index);
      expect(event.operationId).toBe(input.request.operationId);
      expect(event.sessionId).toBe(SESSION_ID);
      expect(event.version).toBe(CREATOR_PROTOCOL_VERSION);
    });
  });

  it("executes at most one tool call per request", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [{ name: "exec_shell", arguments: { command: "true" } }],
    };
    const registry = scriptedRegistry({ exec_shell: executedResult("exec_shell", shellEvents()) });
    const input = baseInput({ model: scriptedModel([turn]), tools: registry });

    const { result } = await collect(input);

    expect(registry.execute).toHaveBeenCalledTimes(1);
    expect(result.continue).toBe(true);
  });

  it("rejects two tool calls with terminal CREATOR_MULTIPLE_TOOL_CALLS without running either", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [
        { name: "exec_shell", arguments: { command: "ls" } },
        { name: "search_knowledge", arguments: { query: "PPID" } },
      ],
    };
    const registry = scriptedRegistry();
    const input = baseInput({ model: scriptedModel([turn]), tools: registry });

    const { events, result } = await collect(input);

    expect(registry.execute).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_MULTIPLE_TOOL_CALLS")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("completes a model turn with no tool call with continue: true and the server snapshot", async () => {
    const turn: ScriptedTurn = { assistantContent: "Tidak ada tool sekarang." };
    const registry = scriptedRegistry();
    const input = baseInput({ model: scriptedModel([turn]), tools: registry });

    const { events, result } = await collect(input);

    expect(registry.execute).not.toHaveBeenCalled();
    const completed = events[events.length - 1];
    expect(completed).toMatchObject({ type: "operation_completed", continue: true, workspaceVersion: 1 });
    if (completed?.type === "operation_completed") {
      expect(completed.snapshot.workspaceVersion).toBe(1);
      expect(completed.rootChecksum).toBe(completed.snapshot.rootChecksum);
    }
    expect(result.continue).toBe(true);
    expect(result.status).toBe("running");
    expect(result.snapshot.workspaceVersion).toBe(1);
  });

  it("emits admin_question then operation_completed with continue: false for ask_admin", async () => {
    const turn: ScriptedTurn = { toolCalls: [{ name: "ask_admin", arguments: { question: "Lanjut?" } }] };
    const askResult: CreatorToolExecutionResult = {
      kind: "waiting_admin",
      status: "waiting_admin",
      question: "Lanjut?",
      context: null,
      events: [{ type: "admin_question", messageId: uuid(), question: "Lanjut?", context: null }],
      validation: { status: "valid", errors: [], warnings: [] },
      testCases: [],
      evaluationResults: [],
      contextItems: [],
    };
    const input = baseInput({ model: scriptedModel([turn]), tools: scriptedRegistry({ ask_admin: askResult }) });

    const { events, result } = await collect(input);

    const questionIndex = events.findIndex((event) => event.type === "admin_question");
    expect(questionIndex).toBeGreaterThanOrEqual(0);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(events[questionIndex]!.sequence).toBeLessThan(events[events.length - 1]!.sequence);
    expect(result.status).toBe("waiting_admin");
    expect(result.continue).toBe(false);
  });

  it("emits ready then operation_completed with continue: false for report_ready", async () => {
    const turn: ScriptedTurn = { toolCalls: [{ name: "report_ready", arguments: { summary: "Siap." } }] };
    const readyResult: CreatorToolExecutionResult = {
      kind: "ready",
      status: "ready",
      summary: "Siap.",
      caveats: [],
      events: [{ type: "ready", summary: "Siap.", caveats: [] }],
      validation: { status: "valid", errors: [], warnings: [] },
      testCases: [],
      evaluationResults: [],
      contextItems: [],
    };
    const input = baseInput({ model: scriptedModel([turn]), tools: scriptedRegistry({ report_ready: readyResult }) });

    const { events, result } = await collect(input);

    expect(events.some((event) => event.type === "ready")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("ready");
    expect(result.continue).toBe(false);
  });

  it("produces stopped on abort without any partial file event", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [{ name: "exec_shell", arguments: { command: "sleep 999" } }],
    };
    const controller = new AbortController();
    const registry = scriptedRegistry({
      dynamic: async (_call, ctx) => {
        await new Promise<void>((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
        throw new Error("unreachable");
      },
    });
    const input = baseInput({ model: scriptedModel([turn]), tools: registry, signal: controller.signal });

    const collecting = collect(input);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const { events, result } = await collecting;

    expect(events.some((event) => event.type === "stopped")).toBe(true);
    expect(events.some((event) => event.type === "working_files_changed")).toBe(false);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("stopped");
    expect(result.continue).toBe(false);
  });

  it("emits error and stops on an unrecoverable provider failure", async () => {
    const input = baseInput({
      model: scriptedModel([{ reject: new Error("provider down") }]),
    });

    const { events, result } = await collect(input);

    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_PROVIDER_FAILURE")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("emits CREATOR_REQUEST_INVALID for a request that fails the schema and closes with operation_completed", async () => {
    const model = scriptedModel([]);
    const input = baseInput({
      model,
      request: { ...makeRequest(), version: 2 } as unknown as CreatorRunRequest,
    });

    const { events, result } = await collect(input);

    expect(model.decide).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_REQUEST_INVALID")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("emits CREATOR_WORKSPACE_CONFLICT and keeps the last stable snapshot when the server version moved", async () => {
    const stale = makeSession();
    const input = baseInput({
      session: stale,
      request: makeRequest({ expectedWorkspaceVersion: 1 }),
      manager: makeManager(vi.fn(async () => makeSession({ snapshot: snapshot(3) }))),
      model: scriptedModel([]),
    });

    const { events, result } = await collect(input);

    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_WORKSPACE_CONFLICT")).toBe(true);
    const completed = events[events.length - 1];
    expect(completed).toMatchObject({ type: "operation_completed", continue: false });
    if (completed?.type === "operation_completed") {
      expect(completed.workspaceVersion).toBe(3);
      expect(completed.snapshot.workspaceVersion).toBe(3);
    }
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("emits CREATOR_SESSION_GONE when the session no longer exists at the boundary", async () => {
    const input = baseInput({
      manager: makeManager(vi.fn(async () => {
        throw new CreatorWorkspaceError("CREATOR_SESSION_GONE");
      })),
      model: scriptedModel([]),
    });

    const { events, result } = await collect(input);

    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_SESSION_GONE")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("reloads the latest manager snapshot after a shell promotion for operation_completed", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [{ name: "exec_shell", arguments: { command: "printf 'ok'" } }],
    };
    const getSession = vi.fn()
      .mockResolvedValueOnce(makeSession()) // boundary
      .mockResolvedValueOnce(makeSession({ snapshot: snapshot(2) })); // after tool
    const manager = makeManager(getSession as CreatorWorkspaceManager["getSession"]);
    const registry = scriptedRegistry({ exec_shell: executedResult("exec_shell", shellEvents()) });
    const input = baseInput({ model: scriptedModel([turn]), tools: registry, manager });

    const { events, result } = await collect(input);

    expect(getSession).toHaveBeenCalledTimes(2);
    const completed = events[events.length - 1];
    expect(completed).toMatchObject({ type: "operation_completed", continue: true, workspaceVersion: 2 });
    if (completed?.type === "operation_completed") {
      expect(completed.snapshot.workspaceVersion).toBe(2);
    }
    expect(result.snapshot.workspaceVersion).toBe(2);
    expect(result.workspaceVersion).toBe(2);
  });

  it("emits a safe error event when the tool rethrows a workspace conflict and keeps the last stable snapshot", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [{ name: "exec_shell", arguments: { command: "ls" } }],
    };
    const registry = scriptedRegistry({
      dynamic: async () => {
        throw new CreatorWorkspaceError("CREATOR_WORKSPACE_CONFLICT");
      },
    });
    const input = baseInput({ model: scriptedModel([turn]), tools: registry });

    const { events, result } = await collect(input);

    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_WORKSPACE_CONFLICT")).toBe(true);
    const completed = events[events.length - 1];
    expect(completed).toMatchObject({ type: "operation_completed", continue: false, workspaceVersion: 1 });
    if (completed?.type === "operation_completed") {
      expect(completed.snapshot.workspaceVersion).toBe(1);
      expect(completed.rootChecksum).toBe(completed.snapshot.rootChecksum);
    }
    expect(result.continue).toBe(false);
  });

  it("classifies a recoverable shell failure as continue without a working_files_changed event", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [{ name: "exec_shell", arguments: { command: "sleep 999" } }],
    };
    const failed: CreatorToolExecutionResult = {
      kind: "failed",
      status: "continue",
      code: "CREATOR_SHELL_TIMEOUT",
      message: "Command melebihi batas waktu eksekusi.",
      events: [
        { type: "activity_started", activityId: uuid(), capability: "exec_shell", title: "Menjalankan command shell", detail: "binary shell, kategori pendek, 9 karakter" },
        { type: "activity_failed", activityId: uuid(), capability: "exec_shell", title: "Menjalankan command shell", errorCode: "CREATOR_SHELL_TIMEOUT" },
      ],
      validation: { status: "valid", errors: [], warnings: [] },
      testCases: [],
      evaluationResults: [],
      contextItems: [{ id: uuid(), kind: "tool_error", content: { tool: "exec_shell", code: "CREATOR_SHELL_TIMEOUT", message: "Command melebihi batas waktu eksekusi." } }],
    };
    const registry = scriptedRegistry({ exec_shell: failed });
    const input = baseInput({ model: scriptedModel([turn]), tools: registry });

    const { events, result } = await collect(input);

    expect(events.some((event) => event.type === "activity_failed" && event.errorCode === "CREATOR_SHELL_TIMEOUT")).toBe(true);
    expect(events.some((event) => event.type === "working_files_changed")).toBe(false);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: true, workspaceVersion: 1 });
    expect(result.status).toBe("running");
    expect(result.continue).toBe(true);
    expect(result.contextItems.some((item) => item.kind === "tool_error")).toBe(true);
  });

  it("never places thinking, reasoning, headers, credentials, endpoints, or cookies in event payloads", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [{ name: "run_behavioral_evaluation", arguments: {} }],
    };
    const leakyResult = executedResult("run_behavioral_evaluation", [
      { type: "activity_started", activityId: uuid(), capability: "run_behavioral_evaluation", title: "Aktivitas", detail: null },
      {
        type: "activity_completed",
        activityId: uuid(),
        capability: "run_behavioral_evaluation",
        title: "Aktivitas",
        result: {
          data: {
            authorization: "Bearer secret-token",
            cookie: "session=1",
            endpoint: "https://internal.example",
            thinking: "hidden",
            reasoning: "hidden",
            credential: "pw",
            "x-api-key": "k",
            header: "h",
          },
          note: "Authorization: Bearer secret-token",
        },
      },
    ]);
    const input = baseInput({
      model: scriptedModel([turn]),
      tools: scriptedRegistry({ run_behavioral_evaluation: leakyResult }),
    });

    const { events } = await collect(input);

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(creatorEventEnvelopeSchema.safeParse(event).success).toBe(true);
      if (event.type === "activity_completed") {
        assertNoSensitiveKeys(event.result, "$.activity_completed.result");
      }
    }
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("secret-token");
    expect(serialized).not.toContain("session=1");
  });
});

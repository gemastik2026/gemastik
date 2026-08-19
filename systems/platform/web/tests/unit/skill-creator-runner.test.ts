import { describe, expect, it, vi } from "vitest";
import { MaxTurnsExceededError } from "@openai/agents";
import {
  runCreatorAgent,
  type CreatorRunnerDeps,
  type RunCreatorAgentInput,
} from "@/lib/skill-creator/runner";
import {
  CREATOR_PROTOCOL_VERSION,
  type CreatorRunRequest,
} from "@/lib/skill-creator/contracts";
import type { CreatorRunContext } from "@/lib/skill-creator/agent-factory";
import type { CreatorToolPorts } from "@/lib/skill-creator/tools";
import type { PinnedCreatorWorkflow } from "@/lib/skill-creator/workflow";
import type {
  CreatorSessionInfo,
  CreatorWorkspaceManager,
  CreatorWorkspaceSnapshot,
} from "@/lib/skill-creator/workspace-contracts";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type { SkillWorkingFile } from "@/lib/skills/types";

const SESSION_ID = "creator-session-runner-0001";
const REVISION_ID = "00000000-0000-4000-8000-000000000001";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

function file(path = SKILL_ENTRYPOINT, text = SKILL_MD): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id: "00000000-0000-4000-8000-000000000002",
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

function snapshot(version = 1): CreatorWorkspaceSnapshot {
  const entry = file();
  return {
    workspaceVersion: version,
    rootChecksum: rootChecksum([entry]),
    files: [{
      id: entry.id,
      path: entry.path,
      mimeType: entry.mimeType,
      byteSize: entry.byteSize,
      checksum: entry.checksum,
      isText: true,
      text: entry.text,
      contentBase64: null,
    }],
  };
}

function session(version = 1): CreatorSessionInfo {
  return {
    sessionId: SESSION_ID,
    workflowRevisionId: REVISION_ID,
    target: {
      agentId: "agent-1",
      skillId: null,
      packageId: null,
      baselineRevisionId: null,
      expectedLockVersion: 1,
    },
    snapshot: snapshot(version),
  };
}

function request(overrides: Partial<CreatorRunRequest> = {}): CreatorRunRequest {
  return {
    version: CREATOR_PROTOCOL_VERSION,
    sessionId: SESSION_ID,
    operationId: "00000000-0000-4000-8000-000000000003",
    expectedWorkspaceVersion: 1,
    scope: { kind: "platform" },
    mode: "autopilot",
    transcript: [],
    context: [],
    testCases: [],
    evaluationResults: [],
    boundaryInstruction: "Buat draft skill.",
    runReason: "admin_instruction",
    ...overrides,
  };
}

function workflow(): PinnedCreatorWorkflow {
  return {
    skillId: "00000000-0000-4000-8000-000000000004",
    revisionId: REVISION_ID,
    rootChecksum: snapshot().rootChecksum,
    instructions: "Pinned Creator workflow.",
    files: [file()],
  };
}

function ports(): CreatorToolPorts {
  return {
    manager: {} as CreatorToolPorts["manager"],
    workflow: workflow(),
    validate: vi.fn(),
    searchKnowledge: vi.fn(),
    callReadOnlyMcp: vi.fn(),
    evaluate: vi.fn(),
  };
}

function manager(current = session()): CreatorWorkspaceManager {
  return {
    createSession: vi.fn(),
    getSession: vi.fn(async () => current),
    readStablePackage: vi.fn(),
    executeShell: vi.fn(),
    applyManualPatch: vi.fn(),
    stop: vi.fn(),
    sweepExpired: vi.fn(),
    cleanupOrphans: vi.fn(),
    dispose: vi.fn(),
  } as unknown as CreatorWorkspaceManager;
}

function stream(events: unknown[] = [], finalOutput = "Selesai.") {
  return {
    finalOutput,
    interruptions: [],
    state: {},
    completed: Promise.resolve(),
    async *[Symbol.asyncIterator]() {
      for (const event of events) yield event;
    },
  };
}

function baseInput(overrides: Partial<RunCreatorAgentInput> = {}) {
  const base: RunCreatorAgentInput = {
    session: session(),
    request: request(),
    workflow: workflow(),
    ports: ports(),
    manager: manager(),
    actorId: "00000000-0000-4000-8000-000000000005",
    scope: { kind: "platform" },
    signal: new AbortController().signal,
    ...overrides,
  };
  return base;
}

function fakeDeps(
  streamValue: ReturnType<typeof stream> | Error,
  capture: { context?: CreatorRunContext } = {},
): CreatorRunnerDeps {
  return {
    buildAgent: vi.fn((input) => {
      capture.context = input.runContext;
      return { agent: {} as never, toolNames: [] as never };
    }),
    run: vi.fn(async () => {
      if (streamValue instanceof Error) throw streamValue;
      return streamValue as never;
    }),
  };
}

async function collect(input: RunCreatorAgentInput) {
  const events: Array<{ type: string; [key: string]: unknown }> = [];
  const iterator = runCreatorAgent(input);
  let result;
  while (true) {
    const step = await iterator.next();
    if (step.done) {
      result = step.value;
      break;
    }
    events.push(step.value as never);
  }
  return { events, result };
}

describe("Skill Creator Agents SDK runner", () => {
  it("runs one streamed SDK operation and maps assistant output plus run-item tool events", async () => {
    const deps = fakeDeps(stream([
      {
        type: "run_item_stream_event",
        name: "message_output_created",
        item: { type: "message_output_item", output: "Saya memeriksa paket." },
      },
      {
        type: "run_item_stream_event",
        name: "tool_called",
        item: { rawItem: { name: "exec_shell" } },
      },
      {
        type: "run_item_stream_event",
        name: "tool_output",
        item: { rawItem: { name: "exec_shell" } },
      },
    ]));
    const { events, result } = await collect(baseInput({ runnerDeps: deps }));

    expect(deps.run).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ stream: true, maxTurns: 12, signal: expect.any(AbortSignal), session: expect.anything() }),
    );
    expect(events.some((event) => event.type === "assistant_message" && event.content === "Saya memeriksa paket.")).toBe(true);
    expect(events.some((event) => event.type === "activity_started" && event.capability === "exec_shell")).toBe(false);
    expect(result.status).toBe("running");
    expect(result.continue).toBe(true);
  });

  it("parks an empty handshake without invoking the provider or changing the workspace", async () => {
    const deps = fakeDeps(stream());
    const { events, result } = await collect(baseInput({
      request: request({ boundaryInstruction: null, runReason: "handshake" }),
      runnerDeps: deps,
    }));

    expect(events.some((event) => event.type === "session_started")).toBe(true);
    expect(events.some((event) => event.type === "admin_question")).toBe(false);
    expect(result).toMatchObject({ status: "waiting_admin", continue: false, workspaceVersion: 1 });
    expect(deps.buildAgent).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("allows multiple tool turns in the same SDK run instead of rejecting a second call", async () => {
    const deps = fakeDeps(stream([
      { type: "run_item_stream_event", name: "tool_called", item: { rawItem: { name: "search_knowledge" } } },
      { type: "run_item_stream_event", name: "tool_called", item: { rawItem: { name: "run_validation" } } },
    ]));
    const { events, result } = await collect(baseInput({ runnerDeps: deps }));
    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(events.some((event) => event.code === "CREATOR_MULTIPLE_TOOL_CALLS")).toBe(false);
    expect(result.continue).toBe(true);
  });

  it("parks a text-only model response at an admin checkpoint instead of auto-looping", async () => {
    const deps = fakeDeps(stream([
      {
        type: "run_item_stream_event",
        name: "message_output_created",
        item: { type: "message_output_item", output: "Mohon detail tambahan." },
      },
    ]));
    const { events, result } = await collect(baseInput({ runnerDeps: deps }));

    expect(events.some((event) => event.type === "assistant_message")).toBe(true);
    expect(result).toMatchObject({ status: "waiting_admin", continue: false });
  });

  it("finishes waiting_admin and ready when a terminal tool marks the run context", async () => {
    const waitingCapture: { context?: CreatorRunContext } = {};
    const waitingDeps = fakeDeps(stream(), waitingCapture);
    const waitingInput = baseInput({ runnerDeps: waitingDeps });
    waitingDeps.run = vi.fn(async () => {
      waitingCapture.context!.terminalIntent = { kind: "waiting_admin", question: "Lanjut?", context: null };
      return stream() as never;
    });
    const waiting = await collect(waitingInput);
    expect(waiting.result).toMatchObject({ status: "waiting_admin", continue: false });

    const readyCapture: { context?: CreatorRunContext } = {};
    const readyDeps = fakeDeps(stream(), readyCapture);
    readyDeps.run = vi.fn(async () => {
      readyCapture.context!.terminalIntent = {
        kind: "ready",
        summary: "Siap.",
        caveats: [],
        quality: { validation: "valid", passedTests: 1, totalTests: 1 },
      };
      return stream() as never;
    });
    const ready = await collect(baseInput({ runnerDeps: readyDeps }));
    expect(ready.result).toMatchObject({ status: "ready", continue: false });
  });

  it("does not turn terminal tool JSON into an assistant message", async () => {
    const capture: { context?: CreatorRunContext } = {};
    const deps = fakeDeps(stream([], JSON.stringify({ kind: "ready", status: "ready", summary: "Siap." })), capture);
    deps.run = vi.fn(async () => {
      capture.context!.terminalIntent = {
        kind: "ready",
        summary: "Siap.",
        caveats: [],
        quality: { validation: "valid", passedTests: 1, totalTests: 1 },
      };
      return stream([], JSON.stringify({ kind: "ready", status: "ready", summary: "Siap." })) as never;
    });
    const { events, result } = await collect(baseInput({ runnerDeps: deps }));
    expect(events.some((event) => event.type === "assistant_message")).toBe(false);
    expect(result.status).toBe("ready");
  });

  it("keeps denied tool transport JSON out of the admin transcript", async () => {
    const deps = fakeDeps(stream([], JSON.stringify({
      kind: "denied",
      status: "continue",
      code: "CREATOR_NOT_READY",
      message: "Belum siap.",
    })));
    const { events } = await collect(baseInput({ runnerDeps: deps }));
    expect(events.some((event) => event.type === "assistant_message")).toBe(false);
  });

  it("continues an automatic boundary without treating it as the initial handshake", async () => {
    const deps = fakeDeps(stream([
      { type: "run_item_stream_event", name: "tool_called", item: { rawItem: { name: "run_validation" } } },
    ]));
    const { result } = await collect(baseInput({
      request: request({ boundaryInstruction: null, runReason: "automatic_continuation" }),
      runnerDeps: deps,
    }));
    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(result.continue).toBe(true);
  });

  it.each([
    [new Error("provider down"), "CREATOR_PROVIDER_FAILURE"],
    [new MaxTurnsExceededError("too many"), "CREATOR_MAX_TURNS"],
  ])("maps %s to a safe terminal error", async (error, code) => {
    const { events, result } = await collect(baseInput({ runnerDeps: fakeDeps(error) }));
    expect(events.some((event) => event.type === "error" && event.code === code)).toBe(true);
    expect(result).toMatchObject({ status: "error", continue: false });
  });

  it("continues across a max-turn boundary after quality progress even without a normalized tool-call event", async () => {
    const capture: { context?: CreatorRunContext } = {};
    const deps = fakeDeps(new MaxTurnsExceededError("too many"), capture);
    deps.run = vi.fn(async () => {
      capture.context!.emit?.({ type: "test_cases_defined", testCases: [] });
      throw new MaxTurnsExceededError("too many");
    });

    const { events, result } = await collect(baseInput({ runnerDeps: deps }));

    expect(events.some((event) => event.type === "test_cases_defined")).toBe(true);
    expect(result).toMatchObject({ status: "running", continue: true });
  });

  it("returns the latest promoted snapshot when a provider fails after a tool changed the workspace", async () => {
    const current = session(2);
    const getSession = vi.fn()
      .mockResolvedValueOnce(session(1))
      .mockResolvedValueOnce(current);
    const workspaceManager = manager(current);
    workspaceManager.getSession = getSession;
    const { events, result } = await collect(baseInput({
      manager: workspaceManager,
      runnerDeps: fakeDeps(new Error("provider down")),
    }));

    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_PROVIDER_FAILURE")).toBe(true);
    expect(result).toMatchObject({ status: "error", continue: false, workspaceVersion: 2 });
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("maps an aborted signal to stopped without inventing a checkpoint event", async () => {
    const controller = new AbortController();
    controller.abort();
    const { events, result } = await collect(baseInput({
      signal: controller.signal,
      runnerDeps: fakeDeps(new DOMException("Aborted", "AbortError")),
    }));
    expect(events.some((event) => event.type === "stopped")).toBe(true);
    expect(events.some((event) => event.type === "working_files_changed")).toBe(false);
    expect(result).toMatchObject({ status: "stopped", continue: false });
  });

  it("rejects a stale server workspace version before constructing the Agent", async () => {
    const deps = fakeDeps(stream());
    const input = baseInput({
      manager: manager(session(2)),
      request: request({ expectedWorkspaceVersion: 1 }),
      runnerDeps: deps,
    });
    const { events, result } = await collect(input);
    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_WORKSPACE_CONFLICT")).toBe(true);
    expect(result).toMatchObject({ status: "error", continue: false, workspaceVersion: 2 });
    expect(deps.buildAgent).not.toHaveBeenCalled();
  });
});

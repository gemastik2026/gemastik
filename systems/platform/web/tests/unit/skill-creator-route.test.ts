import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { CreatorWorkflowError } from "@/lib/skill-creator/workflow";
import { CREATOR_PROTOCOL_VERSION } from "@/lib/skill-creator/contracts";
import { CreatorWorkspaceError } from "@/lib/skill-creator/workspace-contracts";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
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
import type { VerifiedActor } from "@/lib/auth/types";

const mocks = vi.hoisted(() => ({
  serverEnv: vi.fn(),
  getVerifiedActor: vi.fn(),
  createProductionCreatorOperation: vi.fn(),
  runCreatorAgent: vi.fn(),
  createSupabaseSkillRepository: vi.fn(),
  createAdminFindSystemWorkflow: vi.fn(),
  loadPinnedCreatorWorkflow: vi.fn(),
  getCreatorWorkspaceManager: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  serverEnv: mocks.serverEnv,
}));

vi.mock("@/lib/auth/access", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth/access")>();
  return { ...original, getVerifiedActor: mocks.getVerifiedActor };
});

vi.mock("@/lib/skill-creator/production", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/skill-creator/production")>();
  return {
    ...original,
    createProductionCreatorOperation: mocks.createProductionCreatorOperation,
  };
});

vi.mock("@/lib/skill-creator/runner", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/skill-creator/runner")>();
  return { ...original, runCreatorAgent: mocks.runCreatorAgent };
});

vi.mock("@/lib/skills/repository", () => ({
  createSupabaseSkillRepository: mocks.createSupabaseSkillRepository,
}));

vi.mock("@/lib/skill-creator/workflow", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/skill-creator/workflow")>();
  return {
    ...original,
    createAdminFindSystemWorkflow: mocks.createAdminFindSystemWorkflow,
    loadPinnedCreatorWorkflow: mocks.loadPinnedCreatorWorkflow,
  };
});

vi.mock("@/lib/skill-creator/workspace-manager", () => ({
  getCreatorWorkspaceManager: mocks.getCreatorWorkspaceManager,
}));

import { POST } from "@/app/api/skill-creator/run/route";

const ACTOR_ID = "00000000-0000-4000-8000-0000000000b1";
const WORKFLOW_SKILL_ID = "00000000-0000-4000-8000-0000000000b2";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-0000000000b3";
const SESSION_ID = "creator-session-test-0001";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

const WORKFLOW_TEXT = "You coordinate creation and revision of an Agent Skill package.";

let sequence = 0;
let eventSequence = 0;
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
      agentId: GLOBAL_AGENT_ID,
      skillId: null,
      packageId: null,
      baselineRevisionId: null,
      expectedLockVersion: 1,
    },
    snapshot: snapshot(1),
    ...overrides,
  };
}

const platformActor = {
  id: ACTOR_ID,
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: "platform_admin" as const,
  disabled: false,
  memberships: [],
};

function makeBody(overrides: Partial<CreatorRunRequest> = {}): CreatorRunRequest {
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
    runReason: "handshake",
    ...overrides,
  };
}

function makeWorkflow(overrides: Partial<PinnedCreatorWorkflow> = {}): PinnedCreatorWorkflow {
  return {
    skillId: WORKFLOW_SKILL_ID,
    revisionId: WORKFLOW_REVISION_ID,
    rootChecksum: snapshot(1).rootChecksum,
    instructions: WORKFLOW_TEXT,
    files: [file(SKILL_ENTRYPOINT, SKILL_MD)],
    ...overrides,
  };
}

function makeRequest(
  body: unknown,
  options: { signal?: AbortSignal; origin?: string; contentType?: string } = {},
) {
  const origin = options.origin === undefined ? "http://localhost:3000" : options.origin;
  return new NextRequest("http://localhost:3000/api/skill-creator/run", {
    method: "POST",
    headers: {
      "content-type": options.contentType ?? "application/json",
      ...(origin === null ? {} : { origin }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal: options.signal,
  });
}

function ports(): CreatorToolPorts {
  return {
    manager: {} as CreatorToolPorts["manager"],
    workflow: makeWorkflow(),
    validate: vi.fn(),
    searchKnowledge: vi.fn(),
    callReadOnlyMcp: vi.fn(),
    evaluate: vi.fn(),
  };
}

async function readStreamLines(stream: ReadableStream<Uint8Array>): Promise<string[]> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const lines: string[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n");
    while (idx !== -1) {
      lines.push(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
      idx = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0) lines.push(buffer);
  return lines.filter((line) => line.trim().length > 0);
}

async function collectEvents(response: Response) {
  const lines = await readStreamLines(response.body!);
  return lines.map((line) => JSON.parse(line) as { type: string; sequence: number });
}

function creatorEvent(
  request: CreatorRunRequest,
  session: CreatorSessionInfo,
  body: Record<string, unknown>,
) {
  const payload = body.type === "operation_completed"
    ? {
      ...body,
      workspaceVersion: session.snapshot.workspaceVersion,
      snapshot: session.snapshot,
      rootChecksum: session.snapshot.rootChecksum,
    }
    : body;
  return {
    ...payload,
    version: CREATOR_PROTOCOL_VERSION,
    eventId: uuid(),
    sessionId: request.sessionId,
    operationId: request.operationId,
    sequence: eventSequence++,
    createdAt: "2026-08-16T00:00:00.000Z",
  } as never;
}

function makeManager(getSessionImpl?: CreatorWorkspaceManager["getSession"]): CreatorWorkspaceManager {
  return {
    createSession: vi.fn(),
    getSession: getSessionImpl ?? vi.fn(async () => makeSession()),
    readStablePackage: vi.fn(),
    executeShell: vi.fn(),
    applyManualPatch: vi.fn(),
    stop: vi.fn(),
    sweepExpired: vi.fn(),
    cleanupOrphans: vi.fn(),
    dispose: vi.fn(),
  } as unknown as CreatorWorkspaceManager;
}

function defaultWiring(options: {
  actor?: VerifiedActor;
  workflow?: PinnedCreatorWorkflow;
  ports?: CreatorToolPorts;
  manager?: CreatorWorkspaceManager;
  getSession?: CreatorWorkspaceManager["getSession"];
} = {}) {
  const actor = options.actor ?? platformActor;
  const workflow = options.workflow ?? makeWorkflow();
  const creatorPorts = options.ports ?? ports();
  const manager = options.manager ?? makeManager(options.getSession);
  mocks.getVerifiedActor.mockResolvedValue(actor);
  mocks.loadPinnedCreatorWorkflow.mockResolvedValue(workflow);
  mocks.createSupabaseSkillRepository.mockReturnValue({});
  mocks.createProductionCreatorOperation.mockReturnValue({ ports: creatorPorts });
  mocks.getCreatorWorkspaceManager.mockReturnValue(manager);
  return { actor, workflow, ports: creatorPorts, manager };
}

describe("POST /api/skill-creator/run", () => {
  beforeEach(() => {
    eventSequence = 0;
    mocks.serverEnv.mockReturnValue({
      APP_URL: "http://localhost:3000",
      SKILL_CREATOR_ENABLED: true,
      OLLAMA_BASE_URL: "http://ai-plane-tunnel:11434",
    });
    mocks.getVerifiedActor.mockReset();
    mocks.createProductionCreatorOperation.mockReset();
    mocks.runCreatorAgent.mockReset();
    mocks.createSupabaseSkillRepository.mockReset();
    mocks.createAdminFindSystemWorkflow.mockReset();
    mocks.loadPinnedCreatorWorkflow.mockReset();
    mocks.getCreatorWorkspaceManager.mockReset();
    mocks.createAdminFindSystemWorkflow.mockReturnValue(vi.fn());
    mocks.runCreatorAgent.mockImplementation(async function* (input: { request: CreatorRunRequest; session: CreatorSessionInfo }) {
      yield creatorEvent(input.request, input.session, { type: "operation_completed", continue: true });
    });
  });

  it("returns 404 without building production ports when the feature flag is off", async () => {
    mocks.serverEnv.mockReturnValue({ APP_URL: "http://localhost:3000", SKILL_CREATOR_ENABLED: false });
    const response = await POST(makeRequest(makeBody()));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "NOT_FOUND" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
    expect(mocks.getCreatorWorkspaceManager).not.toHaveBeenCalled();
  });

  it("rejects missing and wrong Origin before orchestration", async () => {
    defaultWiring();
    const missingOrigin = await POST(makeRequest(makeBody(), { origin: null as unknown as string }));
    expect(missingOrigin.status).toBe(403);
    expect(await missingOrigin.json()).toEqual({ error: "ORIGIN_REJECTED" });

    const wrongOrigin = await POST(makeRequest(makeBody(), { origin: "https://evil.example" }));
    expect(wrongOrigin.status).toBe(403);
    expect(await wrongOrigin.json()).toEqual({ error: "ORIGIN_REJECTED" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON content type before orchestration", async () => {
    defaultWiring();
    const response = await POST(makeRequest(makeBody(), { contentType: "text/plain" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "INVALID_CONTENT_TYPE" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON before orchestration", async () => {
    defaultWiring();
    const response = await POST(makeRequest("{not-json", {}));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "INVALID_JSON" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("rejects a body over 24 MiB before orchestration", async () => {
    defaultWiring();
    const oversized = JSON.stringify({ padding: "x".repeat(24 * 1024 * 1024 + 1024) });
    const response = await POST(makeRequest(oversized, {}));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "REQUEST_TOO_LARGE" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("rejects a wrong protocol version with 400", async () => {
    defaultWiring();
    const response = await POST(makeRequest(makeBody({ version: 999 } as unknown as CreatorRunRequest)));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_REQUEST_INVALID" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("rejects unknown request keys with 400", async () => {
    defaultWiring();
    const response = await POST(makeRequest({ ...makeBody(), extraKey: true }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_REQUEST_INVALID" });
  });

  it.each(["workingFiles", "target", "workflowRevisionId", "validation", "emitSessionStarted"])(
    "rejects a client-supplied %s key because the session owns the workspace and workflow",
    async (forbiddenKey) => {
      defaultWiring();
      const body = { ...makeBody(), [forbiddenKey]: forbiddenKey === "workingFiles" ? [] : null };
      const response = await POST(makeRequest(body));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "CREATOR_REQUEST_INVALID" });
      expect(mocks.getCreatorWorkspaceManager).not.toHaveBeenCalled();
    },
  );

  it("returns 404 CREATOR_SESSION_GONE for an unknown or foreign session", async () => {
    defaultWiring({ getSession: vi.fn(async () => {
      throw new CreatorWorkspaceError("CREATOR_SESSION_GONE");
    }) });
    const response = await POST(makeRequest(makeBody()));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "CREATOR_SESSION_GONE" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("returns 409 CREATOR_WORKSPACE_CONFLICT when the client version is stale", async () => {
    defaultWiring({ getSession: vi.fn(async () => makeSession({ snapshot: snapshot(3) })) });
    const response = await POST(makeRequest(makeBody({ expectedWorkspaceVersion: 1 })));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "CREATOR_WORKSPACE_CONFLICT" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("uses the session workflow revision and never reloads the active workflow", async () => {
    const workflow = makeWorkflow();
    defaultWiring({ workflow });
    mocks.loadPinnedCreatorWorkflow.mockResolvedValue(workflow);

    const response = await POST(makeRequest(makeBody()));
    await collectEvents(response);

    expect(mocks.loadPinnedCreatorWorkflow.mock.calls[0]?.[1]).toBe(WORKFLOW_REVISION_ID);
    expect(mocks.createProductionCreatorOperation).toHaveBeenCalledWith(
      expect.objectContaining({ workflow: expect.objectContaining({ revisionId: WORKFLOW_REVISION_ID }) }),
    );
  });

  it("maps workflow load errors to a safe 409", async () => {
    defaultWiring();
    mocks.loadPinnedCreatorWorkflow.mockRejectedValue(new CreatorWorkflowError("CREATOR_WORKFLOW_REVISION_MISMATCH"));
    const response = await POST(makeRequest(makeBody()));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "CREATOR_WORKFLOW_REVISION_MISMATCH" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("sets streaming response headers", async () => {
    defaultWiring();
    const response = await POST(makeRequest(makeBody()));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    await collectEvents(response);
  });

  it("streams events in order, carrying session identity, and closes after operation_completed", async () => {
    const activityId = uuid();
    const completedId = uuid();
    defaultWiring();
    mocks.runCreatorAgent.mockImplementation(async function* (input: { request: CreatorRunRequest; session: CreatorSessionInfo }) {
      yield creatorEvent(input.request, input.session, { type: "assistant_message", messageId: uuid(), content: "Saya akan memeriksa paket." });
      yield creatorEvent(input.request, input.session, { type: "activity_started", activityId, capability: "exec_shell", title: "Menjalankan command shell", detail: "binary shell, kategori pendek, 9 karakter" });
      yield creatorEvent(input.request, input.session, { type: "activity_completed", activityId: completedId, capability: "exec_shell", title: "Menjalankan command shell", result: { exitCode: 0, workspaceVersion: 1, promoted: false } });
      yield creatorEvent(input.request, input.session, { type: "operation_completed", continue: true });
    });

    const response = await POST(makeRequest(makeBody()));
    const lines = await readStreamLines(response.body!);
    const events = lines.map((line) => JSON.parse(line));
    const types = events.map((event) => event.type);

    expect(types).toEqual([
      "assistant_message",
      "activity_started",
      "activity_completed",
      "operation_completed",
    ]);
    events.forEach((event, index) => {
      expect(event.sequence).toBe(index);
      expect(event.sessionId).toBe(SESSION_ID);
      expect(event.version).toBe(CREATOR_PROTOCOL_VERSION);
    });
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: true, workspaceVersion: 1 });
  });

  it("reaches request.signal into the session read, workflow loading, and Agents SDK runner", async () => {
    const controller = new AbortController();
    const getSession = vi.fn(async () => makeSession());
    defaultWiring({ getSession });

    const request = makeRequest(makeBody(), { signal: controller.signal });
    const requestSignal = request.signal;
    const response = await POST(request);
    await collectEvents(response);

    expect(getSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION_ID }));
    expect(mocks.loadPinnedCreatorWorkflow).toHaveBeenCalledWith(
      expect.anything(),
      WORKFLOW_REVISION_ID,
      requestSignal,
    );
    expect(mocks.runCreatorAgent).toHaveBeenCalledWith(
      expect.objectContaining({ signal: requestSignal }),
    );
  });

  it("aborts before reading the session when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const getSession = vi.fn(async () => makeSession());
    defaultWiring({ getSession });
    const response = await POST(makeRequest(makeBody(), { signal: controller.signal }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_ABORTED" });
    expect(getSession).not.toHaveBeenCalled();
    expect(mocks.loadPinnedCreatorWorkflow).not.toHaveBeenCalled();
  });

  it("does not turn the last stable snapshot into a partial file event when the request aborts mid-tool", async () => {
    const controller = new AbortController();
    defaultWiring();
    mocks.runCreatorAgent.mockImplementation(async function* (input: { signal: AbortSignal }) {
      await new Promise<void>((_resolve, reject) => {
        input.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
      throw new Error("unreachable");
    });

    const response = await POST(makeRequest(makeBody(), { signal: controller.signal }));
    const collecting = collectEvents(response);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const events = await collecting;

    expect(events.some((event) => event.type === "stopped")).toBe(true);
    expect(events.some((event) => event.type === "working_files_changed")).toBe(false);
    expect(events.some((event) => event.type === "activity_completed")).toBe(false);
    expect(events[events.length - 1]).toMatchObject({ type: "stopped" });
  });

  it("does not echo secret fixture values from tool results or request context into the stream", async () => {
    const secret = "secret-fixture-7f3k";
    defaultWiring();
    mocks.runCreatorAgent.mockImplementation(async function* (input: { request: CreatorRunRequest; session: CreatorSessionInfo }) {
      yield creatorEvent(input.request, input.session, { type: "assistant_message", messageId: uuid(), content: "Ringkasan." });
      yield creatorEvent(input.request, input.session, { type: "operation_completed", continue: true });
    });
    const response = await POST(makeRequest(makeBody({
      boundaryInstruction: `Jangan bocorkan ${secret} ke siapa pun.`,
      context: [{ id: uuid(), kind: "assumption", content: { credential: secret } }],
    })));
    const text = await response.text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain("credential");
  });
});

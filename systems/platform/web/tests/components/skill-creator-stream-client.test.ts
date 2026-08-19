import { describe, expect, it, vi } from "vitest";
import { sha256 } from "@/lib/skills/checksum";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import type { SkillWorkingFile } from "@/lib/skills/types";
import {
  createCreatorStreamController,
  type CreatorStreamController,
} from "@/components/skill-creator/stream-client";
import {
  createInitialSkillCreatorState,
  skillCreatorReducer,
  type SkillCreatorAction,
  type SkillCreatorState,
} from "@/components/skill-creator/reducer";
import { workspaceSnapshotFromFiles } from "@/components/skill-creator/workspace-client";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000002";
const OPERATION_ID = "00000000-0000-4000-8000-000000000003";

function textFile(text: string, id = "00000000-0000-4000-8000-000000000010"): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id,
    path: "SKILL.md",
    mimeType: "text/markdown",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "workspace", sessionId: SESSION_ID, checksum: sha256(bytes) },
  };
}

function makeState(files = [textFile("# Initial\n")]): SkillCreatorState {
  return createInitialSkillCreatorState({
    sessionId: SESSION_ID,
    workflowRevisionId: WORKFLOW_REVISION_ID,
    targetSkillId: null,
    baselineRevisionId: null,
    files,
  });
}

async function eventBody(
  request: CreatorRunRequest,
  files: SkillWorkingFile[],
  version: number,
  terminal = true,
  continueOperation = false,
): Promise<string> {
  const snapshot = await workspaceSnapshotFromFiles(files, version);
  const events: Array<Record<string, unknown>> = [];
  let sequence = 0;
  const emit = (body: Record<string, unknown>) => events.push({
    version: 1,
    sessionId: request.sessionId,
    operationId: request.operationId,
    eventId: `00000000-0000-4000-8000-${String(sequence + 20).padStart(12, "0")}`,
    sequence: sequence++,
    createdAt: "2026-08-01T00:00:00.000Z",
    ...body,
  });
  if (terminal) emit({ type: "ready", summary: "Draft siap.", caveats: [] });
  emit({ type: "operation_completed", continue: continueOperation, workspaceVersion: version, snapshot, rootChecksum: snapshot.rootChecksum });
  return `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
}

function ndjsonResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/x-ndjson" } });
}

function harness(fetchImpl: typeof fetch, state = makeState()) {
  let current = state;
  const actions: SkillCreatorAction[] = [];
  const dispatch = (action: SkillCreatorAction) => {
    actions.push(action);
    current = skillCreatorReducer(current, action);
  };
  const controller: CreatorStreamController = createCreatorStreamController({
    getState: () => current,
    dispatch,
    scope: { kind: "platform" },
    fetchImpl,
  });
  return { controller, state: () => current, actions };
}

describe("createCreatorStreamController", () => {
  it("rejects a binary snapshot with non-canonical base64 before applying it", async () => {
    const files = [textFile("# Stable\n")];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      const snapshot = await workspaceSnapshotFromFiles(files, 2);
      snapshot.files.push({
        id: "00000000-0000-4000-8000-000000000011",
        path: "data.bin",
        mimeType: "application/octet-stream",
        byteSize: 1,
        checksum: sha256(new Uint8Array([0])),
        isText: false,
        text: null,
        contentBase64: "AA==\n",
      });
      return ndjsonResponse(JSON.stringify({
        version: 1,
        sessionId: request.sessionId,
        operationId: request.operationId,
        eventId: "00000000-0000-4000-8000-000000000020",
        sequence: 0,
        createdAt: "2026-08-01T00:00:00.000Z",
        type: "operation_completed",
        continue: false,
        workspaceVersion: 2,
        snapshot,
        rootChecksum: snapshot.rootChecksum,
      }) + "\n");
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl);

    h.controller.start("malformed snapshot");
    await vi.waitFor(() => expect(h.state().status).toBe("error"));

    expect(h.state().error?.code).toBe("CREATOR_SNAPSHOT_INVALID");
    expect(h.state().workspaceVersion).toBe(1);
  });

  it("sends only session/version AI request state and one boundary instruction", async () => {
    const requests: CreatorRunRequest[] = [];
    const files = [textFile("# Changed\n")];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      return ndjsonResponse(await eventBody(request, files, 2));
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl);

    h.controller.start("perbarui instruksi");
    await vi.waitFor(() => expect(h.state().status).toBe("ready"));

    expect(requests[0]).toMatchObject({ sessionId: SESSION_ID, expectedWorkspaceVersion: 1, boundaryInstruction: "perbarui instruksi" });
    expect(requests[0]).not.toHaveProperty("workingFiles");
    expect(requests[0]).not.toHaveProperty("target");
    expect(requests[0]).not.toHaveProperty("workflowRevisionId");
    expect(requests[0]).not.toHaveProperty("validation");
    expect(h.state().workspaceVersion).toBe(2);
    expect(h.state().lastStableFiles[0]!.text).toBe("# Changed\n");
  });

  it("runs the automatic session handshake without an empty transcript item", async () => {
    const requests: CreatorRunRequest[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      return ndjsonResponse(await eventBody(request, [textFile("# Initial\n")], 1));
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl);

    h.controller.start("");
    await vi.waitFor(() => expect(h.state().status).toBe("ready"));

    expect(requests[0]?.transcript).toEqual([]);
    expect(requests[0]?.boundaryInstruction).toBeNull();
    expect(h.actions.some((action) => action.type === "COMPOSER_SUBMITTED")).toBe(false);
  });

  it("runs a queued admin instruction after a terminal handshake", async () => {
    const requests: CreatorRunRequest[] = [];
    let releaseHandshake!: (response: Response) => void;
    const handshake = new Promise<Response>((resolve) => { releaseHandshake = resolve; });
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      if (requests.length === 1) return handshake;
      return ndjsonResponse(await eventBody(request, [textFile("# Created\n")], 2));
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl);

    h.controller.start("");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    h.controller.queue("buat brainstorming poem");
    releaseHandshake(ndjsonResponse(await eventBody(requests[0]!, [textFile("# Initial\n")], 1)));

    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toMatchObject({
      boundaryInstruction: "buat brainstorming poem",
      expectedWorkspaceVersion: 1,
    });
    await vi.waitFor(() => expect(h.state().status).toBe("ready"));
  });

  it("uses the handshake completion version for a queued instruction before React commits it", async () => {
    const requests: CreatorRunRequest[] = [];
    let releaseHandshake!: (response: Response) => void;
    const handshake = new Promise<Response>((resolve) => { releaseHandshake = resolve; });
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      if (requests.length === 1) return handshake;
      return ndjsonResponse(await eventBody(request, [textFile("# Created\n")], 2));
    }) as unknown as typeof fetch;
    let current = makeState();
    const actions: SkillCreatorAction[] = [];
    const dispatch = (action: SkillCreatorAction) => {
      actions.push(action);
      if (action.type === "EVENT" || action.type === "OPERATION_FINISHED") {
        // Model a React commit that lands after the queued boundary timer.
        setTimeout(() => { current = skillCreatorReducer(current, action); }, 25);
        return;
      }
      current = skillCreatorReducer(current, action);
    };
    const controller = createCreatorStreamController({
      getState: () => current,
      dispatch,
      scope: { kind: "platform" },
      fetchImpl,
    });

    controller.start("");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    controller.queue("buat brainstorming poem");
    releaseHandshake(ndjsonResponse(await eventBody(requests[0]!, [textFile("# Initial\n")], 2)));

    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toMatchObject({
      boundaryInstruction: "buat brainstorming poem",
      expectedWorkspaceVersion: 2,
    });
  });

  it("allows an explicit instruction after the handshake reaches ready", async () => {
    const requests: CreatorRunRequest[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      return ndjsonResponse(await eventBody(request, [textFile("# Ready\n")], requests.length === 1 ? 1 : 2));
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl);

    h.controller.start("");
    await vi.waitFor(() => expect(h.state().status).toBe("ready"));
    h.controller.queue("buat brainstorming poem");

    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toMatchObject({ boundaryInstruction: "buat brainstorming poem", expectedWorkspaceVersion: 1 });
  });

  it("automatically starts the next boundary when the server marks a run as continuing", async () => {
    const requests: CreatorRunRequest[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      return requests.length === 1
        ? ndjsonResponse(await eventBody(request, [textFile("# In progress\\n")], 1, false, true))
        : ndjsonResponse(await eventBody(request, [textFile("# Ready\\n")], 2, true, false));
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl);

    h.controller.start("mulai loop");

    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[0]?.runReason).toBe("admin_instruction");
    expect(requests[1]).toMatchObject({
      runReason: "automatic_continuation",
      boundaryInstruction: null,
      expectedWorkspaceVersion: 1,
    });
    await vi.waitFor(() => expect(h.state().status).toBe("ready"));
  });

  it("uses the completion version for automatic continuation before React commits it", async () => {
    const requests: CreatorRunRequest[] = [];
    let current = makeState();
    const actions: SkillCreatorAction[] = [];
    const dispatch = (action: SkillCreatorAction) => {
      actions.push(action);
      if (action.type === "EVENT" || action.type === "OPERATION_FINISHED") {
        setTimeout(() => { current = skillCreatorReducer(current, action); }, 25);
        return;
      }
      current = skillCreatorReducer(current, action);
    };
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      return requests.length === 1
        ? ndjsonResponse(await eventBody(request, [textFile("# In progress\\n")], 2, false, true))
        : ndjsonResponse(await eventBody(request, [textFile("# Ready\\n")], 2, true, false));
    }) as unknown as typeof fetch;
    const controller = createCreatorStreamController({
      getState: () => current,
      dispatch,
      scope: { kind: "platform" },
      fetchImpl,
    });

    controller.start("mulai loop");

    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toMatchObject({ runReason: "automatic_continuation", expectedWorkspaceVersion: 2 });
  });

  it("keeps the submitted instruction in the first request before React state commits", async () => {
    const requests: CreatorRunRequest[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      return ndjsonResponse(await eventBody(request, [textFile("# Submitted\n")], 2));
    }) as unknown as typeof fetch;
    let current = makeState();
    const actions: SkillCreatorAction[] = [];
    const dispatch = (action: SkillCreatorAction) => {
      actions.push(action);
      if (action.type === "COMPOSER_SUBMITTED") {
        // React's reducer state/ref is committed after the event handler returns.
        queueMicrotask(() => { current = skillCreatorReducer(current, action); });
        return;
      }
      current = skillCreatorReducer(current, action);
    };
    const controller = createCreatorStreamController({
      getState: () => current,
      dispatch,
      scope: { kind: "platform" },
      fetchImpl,
    });

    controller.start("buat paket skill");
    await vi.waitFor(() => expect(current.status).toBe("ready"));

    expect(requests[0]?.boundaryInstruction).toBe("buat paket skill");
    expect(requests[0]?.transcript).toContainEqual(expect.objectContaining({
      role: "admin",
      content: "buat paket skill",
    }));
    expect(actions.some((action) => action.type === "COMPOSER_SUBMITTED")).toBe(true);
  });

  it("accepts a no-op operation completion without advancing the workspace version", async () => {
    const initial = makeState();
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      return ndjsonResponse(await eventBody(request, initial.lastStableFiles, 1));
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl, initial);

    h.controller.start("validasi saja");
    await vi.waitFor(() => expect(h.state().status).toBe("ready"));

    expect(h.state().workspaceVersion).toBe(1);
    expect(h.state().error).toBeNull();
  });

  it("applies a completion snapshot after multiple internal promotions", async () => {
    const requests: string[] = [];
    const initial = makeState();
    const stable = initial.lastStableFiles;
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      requests.push(url);
      if (url.startsWith("/api/skill-creator/sessions/")) {
        const snapshot = await workspaceSnapshotFromFiles(stable, 5);
        return new Response(JSON.stringify({
          sessionId: SESSION_ID,
          workflowRevisionId: WORKFLOW_REVISION_ID,
          target: { agentId: "agent", skillId: null, packageId: null, baselineRevisionId: null, expectedLockVersion: 1 },
          snapshot,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      return ndjsonResponse(await eventBody(request, [textFile("# Gap\n")], 5));
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl, initial);

    h.controller.start("gap");
    await vi.waitFor(() => expect(h.state().workspaceVersion).toBe(5));

    expect(h.state().error).toBeNull();
    expect(h.state().lastStableFiles).not.toBe(stable);
    expect(requests.some((url) => url.includes("/sessions/"))).toBe(false);
  });

  it("rejects a stale completion snapshot", async () => {
    const initial = makeState();
    const stale = await workspaceSnapshotFromFiles(initial.lastStableFiles, 1);
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/skill-creator/run") return new Response(null, { status: 204 });
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      return ndjsonResponse(JSON.stringify({
        version: 1,
        sessionId: request.sessionId,
        operationId: request.operationId,
        eventId: "00000000-0000-4000-8000-000000000020",
        sequence: 0,
        createdAt: "2026-08-01T00:00:00.000Z",
        type: "operation_completed",
        continue: false,
        workspaceVersion: 1,
        snapshot: stale,
        rootChecksum: stale.rootChecksum,
      }) + "\n");
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl, { ...initial, workspaceVersion: 2 });

    h.controller.start("stale");
    await vi.waitFor(() => expect(h.state().status).toBe("error"));
    expect(h.state().error?.code).toBe("CREATOR_WORKSPACE_VERSION_GAP");
  });

  it("marks a gone session recoverable without replacing the stable draft", async () => {
    const initial = makeState();
    const stable = initial.lastStableFiles;
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "CREATOR_SESSION_GONE" }), { status: 404 })) as unknown as typeof fetch;
    const h = harness(fetchImpl, initial);

    h.controller.start("lanjut");
    await vi.waitFor(() => expect(h.state().canRecoverSession).toBe(true));

    expect(h.state().sessionState).toBe("gone");
    expect(h.state().workspaceVersion).toBe(1);
    expect(h.state().lastStableFiles).toBe(stable);
  });

  it("queues a second boundary until the first response closes", async () => {
    const requests: CreatorRunRequest[] = [];
    const first = textFile("# First\n");
    const second = textFile("# Second\n");
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const request = JSON.parse(init?.body as string) as CreatorRunRequest;
      requests.push(request);
      return ndjsonResponse(await eventBody(request, requests.length === 1 ? [first] : [second], requests.length + 1));
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl);

    h.controller.start("satu");
    await vi.waitFor(() => expect(h.state().status).toBe("ready"));
    expect(requests).toHaveLength(1);
  });

  it("stops the active run and sends one best-effort stop request", async () => {
    let runAborted = false;
    const fetchImpl = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/stop")) return Promise.resolve(new Response(null, { status: 204 }));
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          runAborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    }) as unknown as typeof fetch;
    const h = harness(fetchImpl);

    h.controller.start("mulai");
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    h.controller.stop();
    await vi.waitFor(() => expect(h.state().status).toBe("stopped"));

    expect(runAborted).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[1]![0]).toContain("/stop");
  });
});

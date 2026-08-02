import { describe, expect, it, vi } from "vitest";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import type { SkillWorkingFile } from "@/lib/skills/types";
import { creatorRequestSchema, type CreatorRequest } from "@/lib/skill-creator/contracts";
import {
  createCreatorStreamController,
  verifyCreatorSnapshot,
  type CreatorStreamController,
} from "@/components/skill-creator/stream-client";
import {
  createInitialSkillCreatorState,
  skillCreatorReducer,
  type SkillCreatorAction,
  type SkillCreatorState,
} from "@/components/skill-creator/reducer";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000002";
const TARGET_SKILL_ID = "00000000-0000-4000-8000-000000000003";
const BASELINE_REVISION_ID = "00000000-0000-4000-8000-000000000004";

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

function binaryFile(path: string, id: string = uuid()): SkillWorkingFile {
  return {
    id,
    path,
    mimeType: "application/octet-stream",
    byteSize: 4,
    checksum: "b".repeat(64),
    isText: false,
    text: null,
    stagedFileToken: null,
    origin: { kind: "stored", fileId: uuid(), checksum: "b".repeat(64) },
  };
}

function makeState(files: SkillWorkingFile[] = [textFile("SKILL.md", "# Demo skill\n")], overrides: Partial<SkillCreatorState> = {}): SkillCreatorState {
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

type BoundarySpec = { continue: boolean; ready?: boolean; asking?: boolean };

const continueBoundary = (): BoundarySpec => ({ continue: true });
const readyBoundary = (): BoundarySpec => ({ continue: false, ready: true });
const askingBoundary = (): BoundarySpec => ({ continue: false, asking: true });

function ndjsonBody(operationId: string, request: CreatorRequest, spec: BoundarySpec): string {
  let counter = 0;
  const events: Array<Record<string, unknown>> = [];
  const emit = (body: Record<string, unknown>) => {
    events.push({
      ...body,
      eventId: uuid(),
      sequence: counter++,
      operationId,
      createdAt: "2026-08-01T00:00:00.000Z",
    });
  };

  if (request.emitSessionStarted) {
    emit({ type: "session_started", mode: request.mode, workflowRevisionId: request.workflowRevisionId });
  }
  emit({ type: "assistant_message", messageId: uuid(), content: "Meninjau paket." });
  emit({
    type: "activity_started",
    activityId: uuid(),
    capability: "run_validation",
    title: "Validasi",
    detail: null,
  });
  emit({
    type: "activity_completed",
    activityId: uuid(),
    capability: "run_validation",
    title: "Validasi",
    result: { ok: true },
  });
  if (spec.asking) {
    emit({ type: "admin_question", messageId: uuid(), question: "Lanjutkan?", context: null });
  }
  if (spec.ready) {
    emit({ type: "ready", summary: "Draft siap.", caveats: [] });
  }
  emit({
    type: "operation_completed",
    continue: spec.continue,
    workingFiles: request.workingFiles,
    rootChecksum: rootChecksum(request.workingFiles),
  });

  return events.map((event) => `${JSON.stringify(event)}\n`).join("");
}

function ndjsonResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "application/x-ndjson" },
  });
}

function defaultFetch(requestBodies: CreatorRequest[], script: BoundarySpec[]) {
  return vi.fn(async (_url: string, init: RequestInit) => {
    const request = JSON.parse(init.body as string) as CreatorRequest;
    requestBodies.push(request);
    const index = Math.min(requestBodies.length - 1, script.length - 1);
    return ndjsonResponse(ndjsonBody(request.operationId, request, script[index]!));
  });
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function createHarness(options: {
  files?: SkillWorkingFile[];
  mode?: "collaborative" | "autopilot";
  script?: BoundarySpec[];
  fetchMock?: ReturnType<typeof vi.fn>;
} = {}) {
  const requestBodies: CreatorRequest[] = [];
  let state = makeState(options.files, { mode: options.mode ?? "collaborative" });
  const actionLog: Array<{ type: SkillCreatorAction["type"]; status: SkillCreatorState["status"] }> = [];
  const getState = () => state;
  const dispatch = (action: SkillCreatorAction) => {
    state = skillCreatorReducer(state, action);
    actionLog.push({ type: action.type, status: state.status });
  };
  const fetchImpl = (options.fetchMock ?? defaultFetch(requestBodies, options.script ?? [readyBoundary()])) as unknown as typeof fetch;
  const controller: CreatorStreamController = createCreatorStreamController({
    getState,
    dispatch,
    scope: { kind: "platform" },
    fetchImpl,
  });
  return { controller, getState, dispatch, requestBodies, fetchImpl, state: () => state, actionLog };
}

const waitForRequests = (requestBodies: unknown[], count: number) =>
  vi.waitFor(() => expect(requestBodies).toHaveLength(count));

describe("createCreatorStreamController", () => {
  it("emits session_started only on the first request", async () => {
    const harness = createHarness({ script: [continueBoundary(), readyBoundary()] });
    harness.controller.start("mulai");
    await waitForRequests(harness.requestBodies, 2);

    expect(harness.requestBodies[0]!.emitSessionStarted).toBe(true);
    expect(harness.requestBodies[1]!.emitSessionStarted).toBe(false);
    await vi.waitFor(() => expect(harness.state().status).toBe("ready"));
  });

  it("re-sends emitSessionStarted: true after a network failure and retry", async () => {
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      if (requestBodies.length === 1) throw new TypeError("network down");
      return ndjsonResponse(ndjsonBody(request.operationId, request, readyBoundary()));
    });
    const harness = createHarness({ fetchMock });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(harness.state().status).toBe("error"));

    harness.controller.retry();
    await waitForRequests(requestBodies, 2);

    expect(requestBodies[0]!.emitSessionStarted).toBe(true);
    expect(requestBodies[1]!.emitSessionStarted).toBe(true);
    await vi.waitFor(() => expect(harness.state().status).toBe("ready"));
  });

  it("never surfaces a ready status before the committed snapshot", async () => {
    const harness = createHarness({ script: [readyBoundary()] });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(harness.state().status).toBe("ready"));

    const commitIndex = harness.actionLog.findIndex(
      (entry) => entry.type === "COMMIT_OPERATION_SNAPSHOT",
    );
    const readyIndex = harness.actionLog.findIndex(
      (entry) => entry.type === "EVENT" && entry.status === "ready",
    );
    expect(commitIndex).toBeGreaterThanOrEqual(0);
    expect(readyIndex).toBeGreaterThan(commitIndex);
  });

  it("does not commit when stopped during the post-stream verify window", async () => {
    const requestBodies: CreatorRequest[] = [];
    let holdVerify = false;
    let verificationHeld = false;
    const releaseVerify = createDeferred();
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
      if (holdVerify) {
        holdVerify = false;
        verificationHeld = true;
        await releaseVerify.promise;
      }
      return originalDigest(algorithm, data);
    });
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      holdVerify = true;
      return ndjsonResponse(ndjsonBody(request.operationId, request, readyBoundary()));
    });
    const harness = createHarness({ fetchMock });
    harness.controller.start("mulai");

    await vi.waitFor(() => expect(verificationHeld).toBe(true));
    const stableBefore = harness.state().lastStableFiles;

    harness.controller.stop();
    await vi.waitFor(() => expect(harness.state().status).toBe("stopped"));
    releaseVerify.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(
      harness.actionLog.some((entry) => entry.type === "COMMIT_OPERATION_SNAPSHOT"),
    ).toBe(false);
    expect(harness.state().lastStableFiles).toBe(stableBefore);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();
  });

  it("continues on a continue boundary and re-sends the newly committed snapshot", async () => {
    const harness = createHarness({ script: [continueBoundary(), readyBoundary()] });
    harness.controller.start("mulai");
    await waitForRequests(harness.requestBodies, 2);

    expect(harness.state().lastStableFiles).toEqual(harness.requestBodies[0]!.workingFiles);
    expect(harness.requestBodies[1]!.workingFiles).toEqual(harness.requestBodies[0]!.workingFiles);
    expect(harness.requestBodies[1]!.boundaryInstruction).toBeNull();
  });

  it("lets both collaborative and autopilot run until a tool actually asks or finishes", async () => {
    for (const mode of ["collaborative", "autopilot"] as const) {
      const harness = createHarness({ mode, script: [continueBoundary(), continueBoundary(), readyBoundary()] });
      harness.controller.start("mulai");
      await waitForRequests(harness.requestBodies, 3);

      expect(harness.requestBodies.every((request) => request.mode === mode)).toBe(true);
      await vi.waitFor(() => expect(harness.state().status).toBe("ready"));
    }

    const asking = createHarness({ script: [askingBoundary()] });
    asking.controller.start("mulai");
    await waitForRequests(asking.requestBodies, 1);
    await vi.waitFor(() => expect(asking.state().status).toBe("waiting_admin"));
  });

  it("applies a mode change made during request N to request N+1", async () => {
    const gate = createDeferred();
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      if (requestBodies.length === 1) await gate.promise;
      return ndjsonResponse(ndjsonBody(request.operationId, request, requestBodies.length === 1 ? continueBoundary() : readyBoundary()));
    });
    const harness = createHarness({ fetchMock });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(requestBodies).toHaveLength(1));

    harness.dispatch({ type: "SET_MODE", mode: "autopilot" });
    gate.resolve();
    await waitForRequests(requestBodies, 2);

    expect(requestBodies[0]!.mode).toBe("collaborative");
    expect(requestBodies[1]!.mode).toBe("autopilot");
  });

  it("keeps composer messages typed during request N and joins them into request N+1", async () => {
    const gate = createDeferred();
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      if (requestBodies.length === 1) await gate.promise;
      return ndjsonResponse(ndjsonBody(request.operationId, request, requestBodies.length === 1 ? continueBoundary() : readyBoundary()));
    });
    const harness = createHarness({ fetchMock });
    harness.controller.start("awal");
    await vi.waitFor(() => expect(requestBodies).toHaveLength(1));

    harness.controller.queue("pesan satu");
    harness.controller.queue("pesan dua");
    gate.resolve();
    await waitForRequests(requestBodies, 2);

    expect(requestBodies[1]!.boundaryInstruction).toBe("pesan satu\npesan dua");
    expect(
      requestBodies[1]!.transcript
        .filter((item) => item.role === "admin")
        .map((item) => item.content),
    ).toEqual(["awal", "pesan satu", "pesan dua"]);
    expect(harness.state().transcript.filter((item) => item.role === "admin")).toHaveLength(3);
  });

  it("rolls a queued instruction into the next operation when a boundary ends waiting_admin", async () => {
    const gate = createDeferred();
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      if (requestBodies.length === 1) await gate.promise;
      return ndjsonResponse(ndjsonBody(
        request.operationId,
        request,
        requestBodies.length === 1 ? askingBoundary() : readyBoundary(),
      ));
    });
    const harness = createHarness({ fetchMock });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(requestBodies).toHaveLength(1));

    harness.controller.queue("pesan lanjutan");
    gate.resolve();
    await waitForRequests(requestBodies, 2);

    expect(requestBodies[1]!.boundaryInstruction).toBe("pesan lanjutan");
    await vi.waitFor(() => expect(harness.state().status).toBe("ready"));
  });

  it("runs six scripted boundaries before ready with no hidden iteration cap", async () => {
    const harness = createHarness({
      script: [
        continueBoundary(),
        continueBoundary(),
        continueBoundary(),
        continueBoundary(),
        continueBoundary(),
        continueBoundary(),
        readyBoundary(),
      ],
    });
    harness.controller.start("mulai");
    await waitForRequests(harness.requestBodies, 7);
    await vi.waitFor(() => expect(harness.state().status).toBe("ready"));
  });

  it("keeps only one fetch in flight while running", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      const index = requestBodies.length;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return ndjsonResponse(ndjsonBody(request.operationId, request, index < 5 ? continueBoundary() : readyBoundary()));
    });
    const harness = createHarness({ fetchMock });

    harness.controller.start("mulai");
    harness.controller.queue("a");
    harness.controller.queue("b");
    harness.controller.queue("c");

    await waitForRequests(requestBodies, 5);
    expect(maxInFlight).toBe(1);
    expect(requestBodies[1]!.boundaryInstruction).toBe("a\nb\nc");
  });

  it("aborts the active fetch on Stop, blocks the next fetch, and keeps the prior stable snapshot", async () => {
    let aborted = false;
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      requestBodies.push(JSON.parse(init.body as string) as CreatorRequest);
      init.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    }));
    const harness = createHarness({ fetchMock });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(requestBodies).toHaveLength(1));
    const stableBefore = harness.state().lastStableFiles;

    harness.controller.stop();
    await vi.waitFor(() => expect(harness.state().status).toBe("stopped"));

    expect(aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(harness.state().lastStableFiles).toBe(stableBefore);

    harness.controller.queue("tidak boleh fetch");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts with reason page_unload on page cleanup and never runs again", async () => {
    let aborted = false;
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      requestBodies.push(JSON.parse(init.body as string) as CreatorRequest);
      init.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    }));
    const harness = createHarness({ fetchMock });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(requestBodies).toHaveLength(1));

    harness.controller.stop("page_unload");
    await vi.waitFor(() => expect(aborted).toBe(true));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    harness.controller.retry();
    harness.controller.start("mulai lagi");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["malformed JSON", (operationId: string) => ndjsonResponse("not json at all\n")],
    ["oversized line", () => ndjsonResponse(`${JSON.stringify({ type: "assistant_message", content: "x".repeat(256 * 1024) })}\n`)],
    ["cross-operation event", () => {
      const foreign = JSON.stringify({
        type: "assistant_message",
        eventId: uuid(),
        sequence: 0,
        operationId: "00000000-0000-4000-8000-0000000000ff",
        createdAt: "2026-08-01T00:00:00.000Z",
        messageId: uuid(),
        content: "asing",
      });
      return ndjsonResponse(`${foreign}\n`);
    }],
    ["duplicate event id", (operationId: string) => {
      const eventId = uuid();
      const line = (sequenceValue: number) => JSON.stringify({
        type: "assistant_message",
        eventId,
        sequence: sequenceValue,
        operationId,
        createdAt: "2026-08-01T00:00:00.000Z",
        messageId: uuid(),
        content: "duplikat",
      });
      return ndjsonResponse(`${line(0)}\n${line(1)}\n`);
    }],
    ["regressing sequence", (operationId: string) => {
      const line = (sequenceValue: number) => JSON.stringify({
        type: "assistant_message",
        eventId: uuid(),
        sequence: sequenceValue,
        operationId,
        createdAt: "2026-08-01T00:00:00.000Z",
        messageId: uuid(),
        content: "urutan",
      });
      return ndjsonResponse(`${line(1)}\n${line(0)}\n`);
    }],
    ["truncated final line", (operationId: string) => {
      const body = JSON.stringify({
        type: "assistant_message",
        eventId: uuid(),
        sequence: 0,
        operationId,
        createdAt: "2026-08-01T00:00:00.000Z",
        messageId: uuid(),
        content: "terpotong",
      });
      return ndjsonResponse(body.slice(0, body.length - 8));
    }],
  ])("commits no files when the stream is %s", async (_name, buildResponse) => {
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      return buildResponse(request.operationId);
    });
    const harness = createHarness({ fetchMock });
    const stableBefore = harness.state().lastStableFiles;

    harness.controller.start("mulai");
    await vi.waitFor(() => expect(harness.state().status).toBe("error"));

    expect(harness.state().error?.code).toBe("CREATOR_STREAM_INVALID");
    expect(harness.state().lastStableFiles).toBe(stableBefore);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("verifies every text checksum, preserves binary metadata, verifies the root checksum, then commits", async () => {
    const files = [
      textFile("SKILL.md", "# Binary demo\n"),
      binaryFile("assets/demo.bin"),
    ];
    const harness = createHarness({ files, script: [readyBoundary()] });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(harness.state().status).toBe("ready"));

    expect(harness.state().error).toBeNull();
    expect(harness.state().lastStableFiles).toEqual(harness.requestBodies[0]!.workingFiles);
    const committed = harness.state().lastStableFiles;
    const binary = committed.find((file) => file.path === "assets/demo.bin");
    expect(binary).toEqual(files[1]);
    expect(committed.find((file) => file.path === "SKILL.md")!.text).toBe("# Binary demo\n");
  });

  it("rejects a final snapshot whose text checksum no longer matches and commits nothing", async () => {
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      const tampered = request.workingFiles.map((file) => ({ ...file, text: `${file.text}tampered` }));
      return ndjsonResponse(ndjsonBody(request.operationId, { ...request, workingFiles: tampered }, readyBoundary()));
    });
    const harness = createHarness({ fetchMock });
    const stableBefore = harness.state().lastStableFiles;

    harness.controller.start("mulai");
    await vi.waitFor(() => expect(harness.state().status).toBe("error"));

    expect(harness.state().error?.code).toBe("CREATOR_SNAPSHOT_INVALID");
    expect(harness.state().lastStableFiles).toBe(stableBefore);
  });

  it("rejects a final snapshot whose root checksum does not match the files", async () => {
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      const body = ndjsonBody(request.operationId, request, readyBoundary())
        .replace(/"rootChecksum":"[a-f0-9]{64}"/, `"rootChecksum":"${"0".repeat(64)}"`);
      return ndjsonResponse(body);
    });
    const harness = createHarness({ fetchMock });
    const stableBefore = harness.state().lastStableFiles;

    harness.controller.start("mulai");
    await vi.waitFor(() => expect(harness.state().status).toBe("error"));

    expect(harness.state().error?.code).toBe("CREATOR_SNAPSHOT_INVALID");
    expect(harness.state().lastStableFiles).toBe(stableBefore);
  });

  it("discards a stale AI snapshot after a manual edit and forwards a conflict context item", async () => {
    const gate = createDeferred();
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      if (requestBodies.length === 1) await gate.promise;
      return ndjsonResponse(ndjsonBody(request.operationId, request, requestBodies.length === 1 ? continueBoundary() : readyBoundary()));
    });
    const harness = createHarness({ fetchMock });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(requestBodies).toHaveLength(1));

    harness.dispatch({
      type: "STUDIO_ACTION",
      action: { type: "UPDATE_FILE", path: "SKILL.md", text: "# Manual edit\n" },
    });
    expect(harness.state().lastStableFiles[0]!.text).toBe("# Manual edit\n");

    gate.resolve();
    await waitForRequests(requestBodies, 2);

    expect(harness.state().lastStableFiles[0]!.text).toBe("# Manual edit\n");
    const conflict = harness.state().context.find(
      (item) => item.content.code === "CREATOR_LOCAL_EDIT_CONFLICT",
    );
    expect(conflict).toBeDefined();
    expect(conflict!.kind).toBe("local_edit_conflict");

    expect(requestBodies[1]!.context.some(
      (item) => item.content.code === "CREATOR_LOCAL_EDIT_CONFLICT",
    )).toBe(true);
    expect(requestBodies[1]!.workingFiles[0]!.text).toBe("# Manual edit\n");
    expect(requestBodies[1]!.boundaryInstruction).toBeNull();
  });

  it("shares one timeline across admin messages, assistant messages, and activities", async () => {
    const harness = createHarness({ script: [askingBoundary()] });
    harness.controller.start("halo admin");
    await vi.waitFor(() => expect(harness.state().status).toBe("waiting_admin"));

    const kinds = harness.state().timeline.map((entry) => entry.kind);
    expect(kinds).toEqual(["transcript", "event", "transcript", "event", "event", "transcript"]);
    const adminId = harness.state().timeline[0]!.id;
    const assistantId = harness.state().timeline[2]!.id;
    expect(harness.state().transcript.find((item) => item.id === adminId)?.role).toBe("admin");
    expect(harness.state().transcript.find((item) => item.id === assistantId)?.role).toBe("assistant");
    expect(harness.state().timeline[1]!.id).toBe(harness.state().events[0]!.eventId);
    expect(harness.state().timeline[3]!.id).toBe(harness.state().events[1]!.eventId);
    expect(harness.state().timeline[4]!.id).toBe(harness.state().events[2]!.eventId);
  });

  it("retries with a fresh operation UUID while reusing the transcript and stable snapshot", async () => {
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      if (requestBodies.length === 1) return ndjsonResponse("bad json\n");
      return ndjsonResponse(ndjsonBody(request.operationId, request, readyBoundary()));
    });
    const harness = createHarness({ fetchMock });
    harness.controller.start("mulai");
    await vi.waitFor(() => expect(harness.state().status).toBe("error"));

    expect(harness.state().error?.retryable).toBe(true);
    const transcriptBefore = harness.state().transcript;
    const filesBefore = harness.state().lastStableFiles;

    harness.controller.retry();
    await waitForRequests(requestBodies, 2);

    expect(requestBodies[1]!.operationId).not.toBe(requestBodies[0]!.operationId);
    expect(requestBodies[1]!.transcript).toEqual(transcriptBefore);
    expect(requestBodies[1]!.workingFiles).toEqual(filesBefore);
    await vi.waitFor(() => expect(harness.state().status).toBe("ready"));
  });

  it("never touches storage, persistence APIs, or a session endpoint", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const urls: string[] = [];
    const requestBodies: CreatorRequest[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      const request = JSON.parse(init.body as string) as CreatorRequest;
      requestBodies.push(request);
      return ndjsonResponse(ndjsonBody(request.operationId, request, requestBodies.length === 1 ? continueBoundary() : readyBoundary()));
    });
    const harness = createHarness({ fetchMock });

    harness.controller.start("mulai");
    harness.controller.queue("satu");
    await waitForRequests(requestBodies, 2);

    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(urls.some((url) => url.includes("/sessions"))).toBe(false);
    expect(urls.every((url) => url === "/api/skill-creator/run")).toBe(true);
  });

  it("builds requests that satisfy the Creator request contract", async () => {
    const harness = createHarness({ script: [continueBoundary(), readyBoundary()] });
    harness.controller.start("mulai");
    await waitForRequests(harness.requestBodies, 2);

    for (const request of harness.requestBodies) {
      expect(creatorRequestSchema.safeParse(request).success).toBe(true);
    }
  });
});

describe("verifyCreatorSnapshot", () => {
  it("matches the byte-sorted root checksum of the server helper", async () => {
    const files = [
      textFile("SKILL.md", "# A\n"),
      textFile("references/guide.md", "b\n"),
      binaryFile("assets/demo.bin"),
    ];
    expect(await verifyCreatorSnapshot(files, files, rootChecksum(files))).toBe(true);
    expect(await verifyCreatorSnapshot(files, files, "0".repeat(64))).toBe(false);
  });

  it("rejects a snapshot that adds, drops, or alters a binary file", async () => {
    const previous = [textFile("SKILL.md", "# A\n"), binaryFile("assets/demo.bin")];
    const added = [
      textFile("SKILL.md", "# A\n"),
      binaryFile("assets/demo.bin"),
      binaryFile("assets/extra.bin"),
    ];
    const dropped = [textFile("SKILL.md", "# A\n")];
    const changed = [
      textFile("SKILL.md", "# A\n"),
      binaryFile("assets/demo.bin"),
    ].map((file, index) => (index === 1 ? { ...file, byteSize: 999 } : file));
    for (const next of [added, dropped, changed]) {
      expect(await verifyCreatorSnapshot(previous, next, rootChecksum(next))).toBe(false);
    }
  });
});

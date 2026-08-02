import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { CreatorWorkflowError } from "@/lib/skill-creator/workflow";
import { CREATOR_PROTOCOL_VERSION, type CreatorRequest } from "@/lib/skill-creator/contracts";
import type { CreatorModelTurn, CreatorModelPort } from "@/lib/skill-creator/model";
import type { CreatorToolExecutionResult, CreatorToolRegistry } from "@/lib/skill-creator/tools";
import type { PinnedCreatorWorkflow } from "@/lib/skill-creator/workflow";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type { SkillWorkingFile } from "@/lib/skills/types";
import type { VerifiedActor } from "@/lib/auth/types";

const mocks = vi.hoisted(() => ({
  serverEnv: vi.fn(),
  getVerifiedActor: vi.fn(),
  createProductionCreatorOperation: vi.fn(),
  createSupabaseSkillRepository: vi.fn(),
  createAdminFindSystemWorkflow: vi.fn(),
  loadPinnedCreatorWorkflow: vi.fn(),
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

import { POST } from "@/app/api/skill-creator/run/route";

const ACTOR_ID = "00000000-0000-4000-8000-0000000000b1";
const WORKFLOW_SKILL_ID = "00000000-0000-4000-8000-0000000000b2";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-0000000000b3";
const TARGET_SKILL_ID = "00000000-0000-4000-8000-0000000000b4";
const BASELINE_REVISION_ID = "00000000-0000-4000-8000-0000000000b5";
const INSTITUTION_ID = "00000000-0000-4000-8000-0000000000b6";
const SLUG = "kab-bojonegoro";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

const WORKFLOW_TEXT = "You coordinate creation and revision of an Agent Skill package.";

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

const BINARY_BYTES = new TextEncoder().encode("binary-payload");

function binaryStoredFile(overrides: Partial<SkillWorkingFile> = {}): SkillWorkingFile {
  const checksum = sha256(BINARY_BYTES);
  return {
    id: uuid(),
    path: "assets/data.bin",
    mimeType: "application/octet-stream",
    byteSize: BINARY_BYTES.byteLength,
    checksum,
    isText: false,
    text: null,
    stagedFileToken: null,
    origin: { kind: "stored", fileId: uuid(), checksum },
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

const workspaceActor = {
  id: ACTOR_ID,
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: INSTITUTION_ID,
    institutionSlug: SLUG,
    institutionName: "Kab Bojonegoro",
    institutionLogoUrl: "",
    institutionStatus: "active" as const,
    membershipStatus: "active" as const,
    role: "institution_admin",
  }],
};

function makeBody(overrides: Partial<CreatorRequest> = {}): CreatorRequest {
  return {
    version: CREATOR_PROTOCOL_VERSION,
    sessionId: uuid(),
    operationId: uuid(),
    emitSessionStarted: true,
    scope: { kind: "platform" },
    workflowRevisionId: WORKFLOW_REVISION_ID,
    target: { skillId: null, baselineRevisionId: null },
    mode: "autopilot",
    transcript: [],
    context: [],
    workingFiles: [file(SKILL_ENTRYPOINT, SKILL_MD)],
    validation: { status: "valid", errors: [], warnings: [] },
    testCases: [],
    evaluationResults: [],
    boundaryInstruction: null,
    ...overrides,
  };
}

function makeWorkflow(overrides: Partial<PinnedCreatorWorkflow> = {}): PinnedCreatorWorkflow {
  return {
    skillId: WORKFLOW_SKILL_ID,
    revisionId: WORKFLOW_REVISION_ID,
    rootChecksum: rootChecksum([file(SKILL_ENTRYPOINT, SKILL_MD)]),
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

type ScriptedTurn = {
  assistantContent?: string;
  toolCalls?: Array<{ name: string; arguments: unknown }>;
};

function scriptedModel(turn: ScriptedTurn): CreatorModelPort {
  return {
    decide: vi.fn(async (): Promise<CreatorModelTurn> => ({
      assistantContent: turn.assistantContent ?? "",
      toolCalls: (turn.toolCalls ?? []) as CreatorModelTurn["toolCalls"],
      usage: { promptTokens: 1, completionTokens: 1 },
    })),
  };
}

function executedResult(
  events: CreatorToolExecutionResult["events"] = [],
): CreatorToolExecutionResult {
  return {
    kind: "executed",
    status: "continue",
    events,
    files: [file(SKILL_ENTRYPOINT, SKILL_MD)],
    validation: { status: "valid", errors: [], warnings: [] },
    testCases: [],
    evaluationResults: [],
    contextItems: [],
  };
}

function executedTools(
  execute?: CreatorToolRegistry["execute"],
): CreatorToolRegistry {
  return {
    definitions: [],
    execute: execute ?? vi.fn(async () => executedResult()),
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

function mockRepository(overrides: Record<string, unknown> = {}) {
  return {
    loadStudio: vi.fn(async () => null),
    loadRevision: vi.fn(async () => null),
    loadStoredFile: vi.fn(async () => null),
    downloadObject: vi.fn(async () => new Uint8Array()),
    findSystemWorkflow: vi.fn(async () => null),
    ...overrides,
  };
}

function defaultWiring(options: {
  actor?: VerifiedActor;
  workflow?: PinnedCreatorWorkflow;
  model?: CreatorModelPort;
  tools?: CreatorToolRegistry;
  repository?: ReturnType<typeof mockRepository>;
} = {}) {
  const actor = options.actor ?? platformActor;
  const workflow = options.workflow ?? makeWorkflow();
  const model = options.model ?? scriptedModel({});
  const tools = options.tools ?? executedTools();
  const repository = options.repository ?? mockRepository();
  mocks.getVerifiedActor.mockResolvedValue(actor);
  mocks.loadPinnedCreatorWorkflow.mockResolvedValue(workflow);
  mocks.createSupabaseSkillRepository.mockReturnValue(repository);
  mocks.createProductionCreatorOperation.mockReturnValue({ model, tools });
  return { actor, workflow, model, tools, repository };
}

describe("POST /api/skill-creator/run", () => {
  beforeEach(() => {
    mocks.serverEnv.mockReturnValue({
      APP_URL: "http://localhost:3000",
      SKILL_CREATOR_ENABLED: true,
    });
    mocks.getVerifiedActor.mockReset();
    mocks.createProductionCreatorOperation.mockReset();
    mocks.createSupabaseSkillRepository.mockReset();
    mocks.createAdminFindSystemWorkflow.mockReset();
    mocks.loadPinnedCreatorWorkflow.mockReset();
    mocks.createAdminFindSystemWorkflow.mockReturnValue(vi.fn());
  });

  it("returns 404 without building production ports when the feature flag is off", async () => {
    mocks.serverEnv.mockReturnValue({ APP_URL: "http://localhost:3000", SKILL_CREATOR_ENABLED: false });
    const response = await POST(makeRequest(makeBody()));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "NOT_FOUND" });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
    expect(mocks.loadPinnedCreatorWorkflow).not.toHaveBeenCalled();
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
    const response = await POST(makeRequest(makeBody({ version: 999 } as unknown as CreatorRequest)));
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

  it.each([
    "CREATOR_WORKFLOW_MISSING",
    "CREATOR_WORKFLOW_UNPUBLISHED",
    "CREATOR_WORKFLOW_ARCHIVED",
    "CREATOR_WORKFLOW_INVALID",
    "CREATOR_WORKFLOW_REVISION_MISMATCH",
  ])("returns a safe 409 event response for %s without touching mutation ports", async (code) => {
    defaultWiring();
    mocks.loadPinnedCreatorWorkflow.mockRejectedValue(new CreatorWorkflowError(code as never));
    const response = await POST(makeRequest(makeBody()));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: code });
    expect(mocks.createProductionCreatorOperation).not.toHaveBeenCalled();
  });

  it("checks the target Skill and baseline revision against the resolved scope", async () => {
    const OTHER_SKILL = "00000000-0000-4000-8000-0000000000c1";
    const targetRequest = makeBody({
      scope: { kind: "workspace", institutionSlug: SLUG },
      target: { skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
    });
    defaultWiring({ actor: workspaceActor });

    // The real repository returns null from loadStudio for a missing or
    // out-of-scope skill, unlike loadAgentContext which is truthy for any
    // existing Agent row. The guard must follow that behavior.
    const loadStudio = vi.fn(async (input: { skillId: string; scope: { kind: string; institutionId?: string } }) => (
      input.skillId === TARGET_SKILL_ID
        ? {
            agentId: GLOBAL_AGENT_ID,
            skillId: input.skillId,
            packageId: null,
            revisionId: null,
            lockVersion: 1,
            source: "manual",
            specFlavor: "generic",
            validation: { status: "valid", errors: [], warnings: [] },
            projection: { name: "target", description: "", instructions: "" },
            files: [],
            publicationStatus: "unpublished",
            archivedAt: null,
            systemRole: null,
          }
        : null
    ));
    const loadRevision = vi.fn();
    mocks.createSupabaseSkillRepository.mockReturnValue(mockRepository({ loadStudio, loadRevision }));

    const outOfScope = await POST(makeRequest(makeBody({
      scope: { kind: "workspace", institutionSlug: SLUG },
      target: { skillId: OTHER_SKILL, baselineRevisionId: BASELINE_REVISION_ID },
    })));
    expect(outOfScope.status).toBe(409);
    expect(await outOfScope.json()).toEqual({ error: "CREATOR_TARGET_SKILL_INVALID" });

    loadRevision.mockResolvedValue({ skillId: "another-skill", revisionId: BASELINE_REVISION_ID });
    const badBaseline = await POST(makeRequest(targetRequest));
    expect(badBaseline.status).toBe(409);
    expect(await badBaseline.json()).toEqual({ error: "CREATOR_TARGET_BASELINE_INVALID" });

    loadRevision.mockResolvedValue({ skillId: TARGET_SKILL_ID, revisionId: BASELINE_REVISION_ID });
    const inScope = await POST(makeRequest(targetRequest));
    expect(inScope.status).toBe(200);
    const events = await collectEvents(inScope);
    expect(events[events.length - 1]?.type).toBe("operation_completed");
    expect(loadStudio).toHaveBeenCalledWith(expect.objectContaining({
      scope: { kind: "institution", institutionId: INSTITUTION_ID, institutionSlug: SLUG },
      agentId: GLOBAL_AGENT_ID,
    }));
  });

  it("rejects a baseline revision without a target Skill", async () => {
    defaultWiring();
    const response = await POST(makeRequest(makeBody({
      target: { skillId: null, baselineRevisionId: BASELINE_REVISION_ID },
    })));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_TARGET_MISMATCH" });
  });

  it("rejects stored binary files whose metadata does not match the manifest or target Skill", async () => {
    const storedRow = {
      storageKey: "agent/binary/data.bin",
      checksum: sha256(BINARY_BYTES),
      path: "assets/data.bin",
      mimeType: "application/octet-stream",
      byteSize: BINARY_BYTES.byteLength,
    };
    const loadStoredFile = vi.fn(async (): Promise<typeof storedRow | null> => storedRow);
    const downloadObject = vi.fn(async () => BINARY_BYTES);
    defaultWiring({ repository: mockRepository({ loadStoredFile, downloadObject }) });

    const matching = await POST(makeRequest(makeBody({
      workingFiles: [file(SKILL_ENTRYPOINT, SKILL_MD), binaryStoredFile()],
    })));
    expect(matching.status).toBe(200);
    await collectEvents(matching);
    expect(loadStoredFile).toHaveBeenCalledWith(expect.objectContaining({
      skillId: WORKFLOW_SKILL_ID,
    }));

    loadStoredFile.mockResolvedValue({ ...storedRow, path: "other/assets/x.bin" });
    const pathMismatch = await POST(makeRequest(makeBody({
      workingFiles: [file(SKILL_ENTRYPOINT, SKILL_MD), binaryStoredFile()],
    })));
    expect(pathMismatch.status).toBe(409);
    expect(await pathMismatch.json()).toEqual({ error: "CREATOR_BINARY_ORIGIN_UNVERIFIED" });

    loadStoredFile.mockResolvedValue({ ...storedRow, mimeType: "text/plain" });
    const mimeMismatch = await POST(makeRequest(makeBody({
      workingFiles: [file(SKILL_ENTRYPOINT, SKILL_MD), binaryStoredFile()],
    })));
    expect(mimeMismatch.status).toBe(409);
    expect(await mimeMismatch.json()).toEqual({ error: "CREATOR_BINARY_ORIGIN_UNVERIFIED" });

    // A fileId that resolves to no row at all (e.g. owned by another Skill in
    // the same institution) is rejected by the skill-scoped stored lookup.
    loadStoredFile.mockResolvedValue(null);
    const foreign = await POST(makeRequest(makeBody({
      workingFiles: [file(SKILL_ENTRYPOINT, SKILL_MD), binaryStoredFile()],
    })));
    expect(foreign.status).toBe(409);
    expect(await foreign.json()).toEqual({ error: "CREATOR_BINARY_ORIGIN_UNVERIFIED" });
  });

  it("uses the pinned workflow revision even after the active revision changes", async () => {
    const workflow = makeWorkflow({ revisionId: WORKFLOW_REVISION_ID });
    defaultWiring({ workflow });
    mocks.loadPinnedCreatorWorkflow.mockResolvedValue(workflow);

    const body = makeBody({ workflowRevisionId: WORKFLOW_REVISION_ID });
    const response = await POST(makeRequest(body));
    await collectEvents(response);

    expect(mocks.loadPinnedCreatorWorkflow).toHaveBeenCalledWith(
      expect.anything(),
      WORKFLOW_REVISION_ID,
      expect.anything(),
    );
    expect(mocks.createProductionCreatorOperation).toHaveBeenCalledWith(
      expect.objectContaining({ workflow: expect.objectContaining({ revisionId: WORKFLOW_REVISION_ID }) }),
    );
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

  it("streams events in order and closes after operation_completed", async () => {
    const model = scriptedModel({
      assistantContent: "Saya akan memeriksa paket.",
      toolCalls: [{ name: "read_working_files", arguments: {} }],
    });
    const activityId = uuid();
    const completedId = uuid();
    const tools = executedTools(vi.fn(async () => executedResult([
      { type: "activity_started", activityId, capability: "read_working_files", title: "Membaca", detail: null },
      { type: "activity_completed", activityId: completedId, capability: "read_working_files", title: "Membaca", result: { ok: true } },
    ])));
    defaultWiring({ model, tools });

    const response = await POST(makeRequest(makeBody()));
    const lines = await readStreamLines(response.body!);
    const events = lines.map((line) => JSON.parse(line));
    const types = events.map((event) => event.type);

    expect(types).toEqual([
      "session_started",
      "assistant_message",
      "activity_started",
      "activity_completed",
      "operation_completed",
    ]);
    events.forEach((event, index) => expect(event.sequence).toBe(index));
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: true });
  });

  it("reaches request.signal into workflow loading, the model, and the tool execution context", async () => {
    const controller = new AbortController();
    const model = scriptedModel({ toolCalls: [{ name: "run_validation", arguments: {} }] });
    const tools = executedTools();
    defaultWiring({ model, tools });

    const request = makeRequest(makeBody(), { signal: controller.signal });
    const requestSignal = request.signal;
    const response = await POST(request);
    await collectEvents(response);

    expect(mocks.loadPinnedCreatorWorkflow).toHaveBeenCalledWith(
      expect.anything(),
      WORKFLOW_REVISION_ID,
      requestSignal,
    );
    expect(model.decide).toHaveBeenCalledWith(expect.objectContaining({ signal: requestSignal }));
    expect(tools.execute).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ signal: requestSignal }),
    );
  });

  it("aborts before loading the workflow when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    defaultWiring();
    const response = await POST(makeRequest(makeBody(), { signal: controller.signal }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_ABORTED" });
    expect(mocks.loadPinnedCreatorWorkflow).not.toHaveBeenCalled();
  });

  it("does not turn the last stable snapshot into a partial file event when the request aborts mid-tool", async () => {
    const controller = new AbortController();
    const model = scriptedModel({
      toolCalls: [{ name: "apply_working_file_operations", arguments: {} }],
    });
    const tools = executedTools(vi.fn(async (_call, ctx) => {
      await new Promise<void>((_resolve, reject) => {
        ctx.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
      throw new Error("unreachable");
    }));
    defaultWiring({ model, tools });

    const response = await POST(makeRequest(makeBody(), { signal: controller.signal }));
    const collecting = collectEvents(response);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const events = await collecting;

    expect(events.some((event) => event.type === "stopped")).toBe(true);
    expect(events.some((event) => event.type === "working_files_changed")).toBe(false);
    expect(events.some((event) => event.type === "activity_completed")).toBe(false);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
  });

  it("does not echo secret fixture values from tool results or request context into the stream", async () => {
    const secret = "secret-fixture-7f3k";
    const activityId = uuid();
    const tools = executedTools(vi.fn(async () => executedResult([
      {
        type: "activity_completed",
        activityId,
        capability: "search_knowledge",
        title: "Mencari Knowledge",
        result: {
          credential: secret,
          note: `secret=${secret}`,
        },
      },
    ])));
    defaultWiring({
      model: scriptedModel({
        assistantContent: "Ringkasan.",
        toolCalls: [{ name: "search_knowledge", arguments: {} }],
      }),
      tools,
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

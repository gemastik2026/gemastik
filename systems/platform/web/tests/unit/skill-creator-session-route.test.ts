import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { CREATOR_PROTOCOL_VERSION } from "@/lib/skill-creator/contracts";
import { CreatorWorkflowError } from "@/lib/skill-creator/workflow";
import { CreatorWorkspaceError } from "@/lib/skill-creator/workspace-contracts";
import { CREATOR_SESSION_BODY_LIMIT_BYTES } from "@/lib/skill-creator/session-service";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type { CreatorSessionInfo } from "@/lib/skill-creator/workspace-contracts";
import type { CreatorWorkspaceFile } from "@/lib/skill-creator/workspace-contracts";
import type { VerifiedActor } from "@/lib/auth/types";

const mocks = vi.hoisted(() => ({
  serverEnv: vi.fn(),
  getVerifiedActor: vi.fn(),
  loadCurrentCreatorWorkflow: vi.fn(),
  createCreatorBootstrapRepository: vi.fn(),
  getCreatorWorkspaceManager: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  serverEnv: mocks.serverEnv,
}));

vi.mock("@/lib/auth/access", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth/access")>();
  return { ...original, getVerifiedActor: mocks.getVerifiedActor };
});

vi.mock("@/lib/skill-creator/workflow", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/skill-creator/workflow")>();
  return {
    ...original,
    loadCurrentCreatorWorkflow: mocks.loadCurrentCreatorWorkflow,
    createCreatorBootstrapRepository: mocks.createCreatorBootstrapRepository,
  };
});

vi.mock("@/lib/skills/repository", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/skills/repository")>();
  return { ...original, createSupabaseSkillRepository: vi.fn() };
});

vi.mock("@/lib/skill-creator/workspace-manager", () => ({
  getCreatorWorkspaceManager: mocks.getCreatorWorkspaceManager,
}));

import { POST as createSession } from "@/app/api/skill-creator/sessions/route";
import { GET as readSession } from "@/app/api/skill-creator/sessions/[sessionId]/route";
import { PATCH as patchSessionFiles } from "@/app/api/skill-creator/sessions/[sessionId]/files/route";
import { POST as stopSession } from "@/app/api/skill-creator/sessions/[sessionId]/stop/route";

const ACTOR_ID = "00000000-0000-4000-8000-0000000000b1";
const WORKFLOW_SKILL_ID = "00000000-0000-4000-8000-0000000000b2";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-0000000000b3";
const TARGET_SKILL_ID = "00000000-0000-4000-8000-0000000000b4";
const OTHER_SKILL_ID = "00000000-0000-4000-8000-0000000000b5";
const BASELINE_REVISION_ID = "00000000-0000-4000-8000-0000000000c1";
const OTHER_REVISION_ID = "00000000-0000-4000-8000-0000000000c2";
const PACKAGE_ID = "00000000-0000-4000-8000-0000000000c3";
const INSTITUTION_A_ID = "00000000-0000-4000-8000-0000000000d1";
const INSTITUTION_B_ID = "00000000-0000-4000-8000-0000000000d2";
const SLUG_A = "kab-bojonegoro";
const SLUG_B = "kab-malang";
const SESSION_ID = "abcdefghijklmnopqrstuvwxyz123456";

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

const skillBytes = new TextEncoder().encode(SKILL_MD);
const oldChecksum = "a".repeat(64);

function revisionFile(): { storageKey: string; path: string; mimeType: string; byteSize: number; checksum: string; isText: boolean; id: string; text: string; stagedFileToken: null } {
  return {
    id: uuid(),
    path: SKILL_ENTRYPOINT,
    mimeType: "text/markdown",
    byteSize: skillBytes.byteLength,
    checksum: sha256(skillBytes),
    isText: true,
    text: SKILL_MD,
    stagedFileToken: null,
    storageKey: `inline+base64:${Buffer.from(skillBytes).toString("base64")}`,
  };
}

function studio(overrides: Record<string, unknown> = {}) {
  return {
    agentId: GLOBAL_AGENT_ID,
    skillId: TARGET_SKILL_ID,
    packageId: PACKAGE_ID,
    revisionId: BASELINE_REVISION_ID,
    lockVersion: 2,
    source: "manual",
    specFlavor: "generic",
    validation: { status: "valid", errors: [], warnings: [] },
    projection: { name: "demo", description: "demo", instructions: "" },
    files: [revisionFile()],
    publicationStatus: "unpublished",
    archivedAt: null,
    systemRole: null,
    ...overrides,
  };
}

function revision(overrides: Record<string, unknown> = {}) {
  return {
    skillId: TARGET_SKILL_ID,
    packageId: PACKAGE_ID,
    revisionId: BASELINE_REVISION_ID,
    rootChecksum: rootChecksum([revisionFile()]),
    source: "manual",
    specFlavor: "generic",
    validation: { status: "valid", errors: [], warnings: [] },
    files: [revisionFile()],
    ...overrides,
  };
}

function sessionInfo(overrides: Partial<CreatorSessionInfo> = {}): CreatorSessionInfo {
  const file = revisionFile();
  return {
    sessionId: SESSION_ID,
    workflowRevisionId: WORKFLOW_REVISION_ID,
    target: {
      agentId: GLOBAL_AGENT_ID,
      skillId: TARGET_SKILL_ID,
      packageId: PACKAGE_ID,
      baselineRevisionId: BASELINE_REVISION_ID,
      expectedLockVersion: 2,
    },
    snapshot: {
      workspaceVersion: 1,
      rootChecksum: rootChecksum([file]),
      files: [{
        id: uuid(),
        path: file.path,
        mimeType: file.mimeType,
        byteSize: file.byteSize,
        checksum: file.checksum,
        isText: true,
        text: SKILL_MD,
        contentBase64: null,
      }],
    },
    ...overrides,
  };
}

function workspaceSnapshotFile(path: string, text: string): CreatorWorkspaceFile {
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

function binarySnapshotFile(path: string, bytes: Uint8Array): CreatorWorkspaceFile {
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

const platformActor: VerifiedActor = {
  id: ACTOR_ID,
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};

const workspaceAActor: VerifiedActor = {
  id: ACTOR_ID,
  email: "admin-a@example.go.id",
  displayName: "Admin A",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: INSTITUTION_A_ID,
    institutionSlug: SLUG_A,
    institutionName: "Kab Bojonegoro",
    institutionLogoUrl: "",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  }],
};

const workspaceBActor: VerifiedActor = {
  id: ACTOR_ID,
  email: "admin-b@example.go.id",
  displayName: "Admin B",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: INSTITUTION_B_ID,
    institutionSlug: SLUG_B,
    institutionName: "Kab Malang",
    institutionLogoUrl: "",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  }],
};

function makeRequest(path: string, body: unknown, options: { method?: string; signal?: AbortSignal; origin?: string | null; contentType?: string } = {}) {
  const origin = options.origin === undefined ? "http://localhost:3000" : options.origin;
  const method = options.method ?? "POST";
  const hasBody = body !== null && body !== undefined;
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      ...(hasBody || options.contentType ? { "content-type": options.contentType ?? "application/json" } : {}),
      ...(origin === null ? {} : { origin }),
    },
    ...(hasBody ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    signal: options.signal,
  });
}

function makeSessionRequest(body: unknown, options: { origin?: string | null; contentType?: string } = {}) {
  return makeRequest("/api/skill-creator/sessions", body, options);
}

function makeReadRequest(sessionId: string, claim: unknown, options: { origin?: string | null } = {}) {
  const scope = encodeURIComponent(JSON.stringify(claim));
  return makeRequest(`/api/skill-creator/sessions/${sessionId}?scope=${scope}`, null, {
    method: "GET",
    origin: options.origin,
  });
}

function makeFilesRequest(sessionId: string, body: Record<string, unknown>, options: { origin?: string | null; contentType?: string } = {}) {
  const fullBody = {
    version: CREATOR_PROTOCOL_VERSION,
    scope: { kind: "platform" },
    ...body,
  };
  return makeRequest(`/api/skill-creator/sessions/${sessionId}/files`, fullBody, options);
}

function makeStopRequest(sessionId: string, claim: unknown, options: { origin?: string | null; contentType?: string } = {}) {
  const scope = encodeURIComponent(JSON.stringify(claim));
  return makeRequest(`/api/skill-creator/sessions/${sessionId}/stop?scope=${scope}`, null, options);
}

function makeManager() {
  const createSession = vi.fn(async () => sessionInfo());
  const getSession = vi.fn(async () => sessionInfo());
  const applyManualPatch = vi.fn(async () => sessionInfo());
  const stop = vi.fn(async () => undefined);
  return {
    createSession,
    getSession,
    applyManualPatch,
    stop,
    manager: { createSession, getSession, applyManualPatch, stop, sweepExpired: vi.fn(), cleanupOrphans: vi.fn() },
  };
}

function seedFilesOf(manager: { createSession: ReturnType<typeof vi.fn> }): Array<{ path: string; bytes: Uint8Array }> {
  const args = manager.createSession.mock.calls[0]![0] as { seedFiles: Array<{ path: string; bytes: Uint8Array }> };
  return args.seedFiles;
}

function targetOf(manager: { createSession: ReturnType<typeof vi.fn> }, index: number): { skillId: string } {
  const args = manager.createSession.mock.calls[index]![0] as { target: { skillId: string } };
  return args.target;
}

function makeRepository(overrides: Record<string, unknown> = {}) {
  return {
    loadAgentContext: vi.fn(async () => ({ lockVersion: 2, packageId: null })),
    loadStudio: vi.fn(async () => studio()),
    loadRevision: vi.fn(async () => revision()),
    downloadObject: vi.fn(async () => skillBytes),
    findSystemWorkflow: vi.fn(async () => ({
      skillId: WORKFLOW_SKILL_ID,
      revisionId: WORKFLOW_REVISION_ID,
      publicationStatus: "published",
      archivedAt: null,
    })),
    ...overrides,
  };
}

function defaultWiring(options: {
  actor?: VerifiedActor;
  repository?: ReturnType<typeof makeRepository>;
  manager?: ReturnType<typeof makeManager>;
  workflowRevisionId?: string;
} = {}) {
  const actor = options.actor ?? platformActor;
  const repository = options.repository ?? makeRepository();
  const manager = options.manager ?? makeManager();
  mocks.getVerifiedActor.mockResolvedValue(actor);
  mocks.loadCurrentCreatorWorkflow.mockResolvedValue({
    skillId: WORKFLOW_SKILL_ID,
    revisionId: options.workflowRevisionId ?? WORKFLOW_REVISION_ID,
    rootChecksum: "a".repeat(64),
    instructions: "instructions",
    files: [],
  });
  mocks.createCreatorBootstrapRepository.mockReturnValue(repository);
  mocks.getCreatorWorkspaceManager.mockReturnValue(manager.manager as never);
  return { actor, repository, manager };
}

describe("POST /api/skill-creator/sessions", () => {
  beforeEach(() => {
    mocks.serverEnv.mockReturnValue({
      APP_URL: "http://localhost:3000",
      SKILL_CREATOR_ENABLED: true,
    });
    mocks.getVerifiedActor.mockReset();
    mocks.loadCurrentCreatorWorkflow.mockReset();
    mocks.createCreatorBootstrapRepository.mockReset();
    mocks.getCreatorWorkspaceManager.mockReset();
  });

  it("creates from the active target revision and returns only opaque metadata", async () => {
    const wiring = defaultWiring();
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.sessionId).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(JSON.stringify(body)).not.toContain("/tmp/");
    expect(body.snapshot.workspaceVersion).toBe(1);
    expect(wiring.repository.loadRevision).toHaveBeenCalledWith(expect.objectContaining({ revisionId: BASELINE_REVISION_ID }));
    expect(wiring.repository.downloadObject).toHaveBeenCalledWith(expect.stringContaining("inline+base64:"));
    expect(wiring.manager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      actorId: ACTOR_ID,
      scope: { kind: "platform" },
      workflowRevisionId: WORKFLOW_REVISION_ID,
      target: expect.objectContaining({
        agentId: GLOBAL_AGENT_ID,
        skillId: TARGET_SKILL_ID,
        baselineRevisionId: BASELINE_REVISION_ID,
      }),
    }));
  });

  it("materializes the active revision when no baseline is supplied", async () => {
    const wiring = defaultWiring();
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: null },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(201);
    expect(wiring.repository.loadStudio).toHaveBeenCalledWith(expect.objectContaining({ skillId: TARGET_SKILL_ID }));
    expect(wiring.repository.loadRevision).not.toHaveBeenCalled();
    const seedFiles = seedFilesOf(wiring.manager);
    expect(seedFiles.some((file) => file.path === SKILL_ENTRYPOINT && Buffer.from(file.bytes).equals(Buffer.from(skillBytes)))).toBe(true);
  });

  it("creates a new Skill only from a valid recovery snapshot", async () => {
    const wiring = defaultWiring({ actor: workspaceAActor });
    const file = workspaceSnapshotFile(SKILL_ENTRYPOINT, SKILL_MD);
    const snapshot = { workspaceVersion: 1, rootChecksum: rootChecksum([file]), files: [file] };
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "workspace", institutionSlug: SLUG_A },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: snapshot,
    }));
    expect(response.status).toBe(201);
    expect(wiring.repository.loadStudio).not.toHaveBeenCalled();
    expect(wiring.repository.loadRevision).not.toHaveBeenCalled();
    const seedFiles = seedFilesOf(wiring.manager);
    expect(seedFiles.some((file) => file.path === SKILL_ENTRYPOINT && Buffer.from(file.bytes).equals(Buffer.from(skillBytes)))).toBe(true);
    expect(wiring.manager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      target: expect.objectContaining({
        agentId: GLOBAL_AGENT_ID,
        skillId: null,
        baselineRevisionId: null,
        expectedLockVersion: 0,
      }),
    }));
  });

  it("carries binary recovery content through strict base64", async () => {
    const wiring = defaultWiring();
    const binary = binarySnapshotFile("assets/data.bin", new Uint8Array([0, 1, 2, 250, 251, 255]));
    const text = workspaceSnapshotFile(SKILL_ENTRYPOINT, SKILL_MD);
    const snapshot = { workspaceVersion: 1, rootChecksum: rootChecksum([binary, text]), files: [binary, text] };
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: snapshot,
    }));
    expect(response.status).toBe(201);
    const seedFiles = seedFilesOf(wiring.manager);
    const seededBinary = seedFiles.find((file) => file.path === "assets/data.bin");
    expect(seededBinary).toBeDefined();
    expect(Buffer.from(seededBinary!.bytes)).toEqual(Buffer.from([0, 1, 2, 250, 251, 255]));
  });

  it("rejects a new Skill without a recovery snapshot", async () => {
    defaultWiring();
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_SESSION_SNAPSHOT_REQUIRED" });
  });

  it("rejects a baseline revision without a target Skill", async () => {
    defaultWiring();
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_TARGET_MISMATCH" });
  });

  it("rejects a recovery snapshot whose file checksum does not match its content", async () => {
    defaultWiring();
    const file = { ...workspaceSnapshotFile(SKILL_ENTRYPOINT, SKILL_MD), checksum: "a".repeat(64) };
    const snapshot = { workspaceVersion: 1, rootChecksum: "a".repeat(64), files: [file] };
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: snapshot,
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_SESSION_SNAPSHOT_INVALID" });
  });

  it("rejects a recovery snapshot whose root checksum does not match its files", async () => {
    const wiring = defaultWiring();
    const file = workspaceSnapshotFile(SKILL_ENTRYPOINT, SKILL_MD);
    const snapshot = { workspaceVersion: 1, rootChecksum: "b".repeat(64), files: [file] };
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: snapshot,
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_SESSION_SNAPSHOT_INVALID" });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it("rejects a recovery snapshot with an inconsistent byteSize", async () => {
    defaultWiring();
    const file = { ...workspaceSnapshotFile(SKILL_ENTRYPOINT, SKILL_MD), byteSize: skillBytes.byteLength + 1 };
    const snapshot = { workspaceVersion: 1, rootChecksum: rootChecksum([file]), files: [file] };
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: snapshot,
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_SESSION_SNAPSHOT_INVALID" });
  });

  it("maps an out-of-scope target Skill to 422 CREATOR_TARGET_SKILL_INVALID", async () => {
    const repository = makeRepository({ loadStudio: vi.fn(async () => null) });
    const wiring = defaultWiring({ actor: workspaceAActor, repository });
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "workspace", institutionSlug: SLUG_A },
      target: { agentId: GLOBAL_AGENT_ID, skillId: OTHER_SKILL_ID, baselineRevisionId: null },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "CREATOR_TARGET_SKILL_INVALID" });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it("maps a baseline that does not belong to the target to 422 CREATOR_TARGET_BASELINE_INVALID", async () => {
    const repository = makeRepository({
      loadRevision: vi.fn(async () => ({ ...revision(), skillId: OTHER_SKILL_ID })),
    });
    const wiring = defaultWiring({ repository });
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: OTHER_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "CREATOR_TARGET_BASELINE_INVALID" });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it("rejects a non-global target agent with 400 CREATOR_TARGET_AGENT_INVALID", async () => {
    const wiring = defaultWiring();
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: "00000000-0000-4000-8000-0000000000ff", skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "CREATOR_TARGET_AGENT_INVALID" });
    expect(wiring.repository.loadStudio).not.toHaveBeenCalled();
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it("accepts a route agent target for an authorized workspace session", async () => {
    const routeAgentId = "00000000-0000-4000-8000-0000000000ff";
    const wiring = defaultWiring({ actor: workspaceAActor });
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "workspace", institutionSlug: SLUG_A },
      target: { agentId: routeAgentId, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));

    expect(response.status).toBe(201);
    expect(wiring.repository.loadStudio).toHaveBeenCalledWith(expect.objectContaining({ agentId: routeAgentId, skillId: TARGET_SKILL_ID }));
    expect(wiring.manager.createSession).toHaveBeenCalledWith(expect.objectContaining({
      target: expect.objectContaining({ agentId: routeAgentId, skillId: TARGET_SKILL_ID }),
    }));
  });

  it("seeds an existing workspace target from the supplied recovery snapshot", async () => {
    const routeAgentId = "00000000-0000-4000-8000-0000000000ff";
    const wiring = defaultWiring({ actor: workspaceAActor });
    const recoveryFile = workspaceSnapshotFile(SKILL_ENTRYPOINT, "# Local recovery draft\n");
    const recoverySnapshot = {
      workspaceVersion: 1,
      rootChecksum: rootChecksum([recoveryFile]),
      files: [recoveryFile],
    };
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "workspace", institutionSlug: SLUG_A },
      target: { agentId: routeAgentId, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: recoverySnapshot,
    }));

    expect(response.status).toBe(201);
    expect(new TextDecoder().decode(seedFilesOf(wiring.manager)[0]!.bytes)).toBe("# Local recovery draft\n");
    expect(wiring.repository.downloadObject).not.toHaveBeenCalled();
  });

  it("maps a storage failure while materializing to a generic 500", async () => {
    const repository = makeRepository({
      downloadObject: vi.fn(async () => { throw new Error("storage unavailable"); }),
    });
    const wiring = defaultWiring({ repository });
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "INTERNAL_ERROR" });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["CREATOR_WORKFLOW_MISSING", 503],
    ["CREATOR_WORKFLOW_UNPUBLISHED", 503],
    ["CREATOR_WORKFLOW_ARCHIVED", 503],
    ["CREATOR_WORKFLOW_INVALID", 503],
    ["CREATOR_WORKFLOW_REVISION_MISMATCH", 409],
  ])("maps workflow %s to %d without touching the manager", async (code, status) => {
    const wiring = defaultWiring();
    mocks.loadCurrentCreatorWorkflow.mockRejectedValue(new CreatorWorkflowError(code as never));
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: code });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it("does not expose a stored file whose bytes fail verification", async () => {
    const repository = makeRepository({ downloadObject: vi.fn(async () => new TextEncoder().encode("corrupted")) });
    const wiring = defaultWiring({ repository });
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "CREATOR_TARGET_BASELINE_INVALID" });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it("never leaks absolute paths, credentials, or filesystem errors from a manager failure", async () => {
    const manager = makeManager();
    manager.createSession.mockRejectedValue(new Error(`ENOENT /tmp/creator-session-abc secret=leaked`));
    defaultWiring({ manager });
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("/tmp/");
    expect(text).not.toContain("leaked");
    expect(JSON.parse(text)).toEqual({ error: "INTERNAL_ERROR" });
  });

  it("returns 404 when the feature flag is off", async () => {
    mocks.serverEnv.mockReturnValue({ APP_URL: "http://localhost:3000", SKILL_CREATOR_ENABLED: false });
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: null,
    }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "NOT_FOUND" });
    expect(mocks.getVerifiedActor).not.toHaveBeenCalled();
  });

  it("rejects missing and wrong Origin before any authorization", async () => {
    const wiring = defaultWiring();
    const missing = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: null,
    }, { origin: null }));
    expect(missing.status).toBe(403);
    expect(await missing.json()).toEqual({ error: "ORIGIN_REJECTED" });
    const wrong = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: null,
    }, { origin: "https://evil.example" }));
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toEqual({ error: "ORIGIN_REJECTED" });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON content type and a malformed body with 400", async () => {
    defaultWiring();
    const badType = await createSession(makeSessionRequest("{}", { contentType: "text/plain" }));
    expect(badType.status).toBe(400);
    expect(await badType.json()).toEqual({ error: "INVALID_CONTENT_TYPE" });
    const malformed = await createSession(makeSessionRequest("{not-json"));
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "INVALID_JSON" });
    const unknownKeys = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: null, baselineRevisionId: null },
      initialSnapshot: null,
      extra: true,
    }));
    expect(unknownKeys.status).toBe(400);
    expect(await unknownKeys.json()).toEqual({ error: "CREATOR_SESSION_REQUEST_INVALID" });
  });

  it("rejects an empty body that still claims JSON with 400 INVALID_JSON", async () => {
    const wiring = defaultWiring();
    const response = await createSession(makeSessionRequest(null, { contentType: "application/json" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "INVALID_JSON" });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();
  });

  it("accepts a JSON content type carrying a charset parameter", async () => {
    defaultWiring();
    const response = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }, { contentType: "application/json; charset=utf-8" }));
    expect(response.status).toBe(201);
  });

  it("rejects a body over the session ceiling with 413", async () => {
    defaultWiring();
    const oversized = JSON.stringify({ padding: "x".repeat(CREATOR_SESSION_BODY_LIMIT_BYTES + 1024) });
    const response = await createSession(makeSessionRequest(oversized));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "REQUEST_TOO_LARGE" });
  });

  it("rejects unauthenticated and disabled profiles before materialization", async () => {
    const wiring = defaultWiring();
    mocks.getVerifiedActor.mockResolvedValue(null);
    const missing = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: "CREATOR_AUTH_REQUIRED" });
    expect(wiring.manager.createSession).not.toHaveBeenCalled();

    mocks.getVerifiedActor.mockResolvedValue({ ...platformActor, disabled: true });
    const disabled = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(disabled.status).toBe(403);
    expect(await disabled.json()).toEqual({ error: "CREATOR_AUTH_PROFILE_DISABLED" });
  });

  it("changes the stored target only per request and never mutates a previous session target", async () => {
    const wiring = defaultWiring();
    const first = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: TARGET_SKILL_ID, baselineRevisionId: BASELINE_REVISION_ID },
      initialSnapshot: null,
    }));
    expect(first.status).toBe(201);
    const second = await createSession(makeSessionRequest({
      version: CREATOR_PROTOCOL_VERSION,
      scope: { kind: "platform" },
      target: { agentId: GLOBAL_AGENT_ID, skillId: OTHER_SKILL_ID, baselineRevisionId: null },
      initialSnapshot: null,
    }));
    expect(second.status).toBe(201);
    const firstTarget = targetOf(wiring.manager, 0);
    const secondTarget = targetOf(wiring.manager, 1);
    expect(firstTarget.skillId).toBe(TARGET_SKILL_ID);
    expect(secondTarget.skillId).toBe(OTHER_SKILL_ID);
    expect((await first.json()).target.skillId).toBe(TARGET_SKILL_ID);
  });
});

describe("GET /api/skill-creator/sessions/[sessionId]", () => {
  beforeEach(() => {
    mocks.serverEnv.mockReturnValue({
      APP_URL: "http://localhost:3000",
      SKILL_CREATOR_ENABLED: true,
    });
    mocks.getVerifiedActor.mockReset();
    mocks.createCreatorBootstrapRepository.mockReset();
    mocks.getCreatorWorkspaceManager.mockReset();
  });

  it("returns the stored session without absolute paths", async () => {
    const wiring = defaultWiring();
    const response = await readSession(makeReadRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.sessionId).toBe(SESSION_ID);
    expect(body.target.skillId).toBe(TARGET_SKILL_ID);
    expect(JSON.stringify(body)).not.toContain("/tmp/");
    expect(wiring.manager.getSession).toHaveBeenCalledWith(expect.objectContaining({
      actorId: ACTOR_ID,
      scope: { kind: "platform" },
      sessionId: SESSION_ID,
    }));
  });

  it("refuses a workspace session to a platform admin and returns a safe code", async () => {
    const manager = makeManager();
    manager.getSession.mockImplementation((async (input: { scope: { kind: string; institutionId?: string }; actorId: string }) => {
      if (input.scope.kind === "institution" && input.scope.institutionId === INSTITUTION_A_ID && input.actorId === ACTOR_ID) {
        return sessionInfo();
      }
      throw new CreatorWorkspaceError("CREATOR_SESSION_GONE");
    }) as never);
    defaultWiring({ manager, actor: { ...platformActor, memberships: workspaceAActor.memberships } });

    const platform = await readSession(makeReadRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(platform.status).toBe(404);
    expect(await platform.json()).toEqual({ error: "CREATOR_SESSION_GONE" });

    const owner = await readSession(makeReadRequest(SESSION_ID, { kind: "workspace", institutionSlug: SLUG_A }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(owner.status).toBe(200);
  });

  it("refuses another institution admin and never reveals the session exists", async () => {
    const manager = makeManager();
    manager.getSession.mockImplementation((async (input: { scope: { kind: string; institutionId?: string } }) => {
      if (input.scope.kind === "institution" && input.scope.institutionId === INSTITUTION_A_ID) return sessionInfo();
      throw new CreatorWorkspaceError("CREATOR_SESSION_GONE");
    }) as never);
    defaultWiring({ manager, actor: workspaceBActor });

    const foreign = await readSession(makeReadRequest(SESSION_ID, { kind: "workspace", institutionSlug: SLUG_B }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: "CREATOR_SESSION_GONE" });
  });

  it("maps an unknown or expired session to 404 CREATOR_SESSION_GONE", async () => {
    const manager = makeManager();
    manager.getSession.mockRejectedValue(new CreatorWorkspaceError("CREATOR_SESSION_GONE"));
    defaultWiring({ manager });
    const response = await readSession(makeReadRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "CREATOR_SESSION_GONE" });
  });

  it("requires a valid scope claim in the query", async () => {
    defaultWiring();
    const missing = await readSession(
      makeRequest(`/api/skill-creator/sessions/${SESSION_ID}`, null, { method: "GET" }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "CREATOR_SCOPE_REQUIRED" });

    const invalid = await readSession(
      makeRequest(`/api/skill-creator/sessions/${SESSION_ID}?scope=not-json`, null, { method: "GET" }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "CREATOR_SCOPE_REQUIRED" });
  });

  it("rejects a bad origin and a disabled feature flag", async () => {
    defaultWiring();
    const origin = await readSession(makeReadRequest(SESSION_ID, { kind: "platform" }, { origin: "https://evil.example" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(origin.status).toBe(403);
    mocks.serverEnv.mockReturnValue({ APP_URL: "http://localhost:3000", SKILL_CREATOR_ENABLED: false });
    const flagged = await readSession(makeReadRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(flagged.status).toBe(404);
  });
});

describe("PATCH /api/skill-creator/sessions/[sessionId]/files", () => {
  beforeEach(() => {
    mocks.serverEnv.mockReturnValue({
      APP_URL: "http://localhost:3000",
      SKILL_CREATOR_ENABLED: true,
    });
    mocks.getVerifiedActor.mockReset();
    mocks.createCreatorBootstrapRepository.mockReset();
    mocks.getCreatorWorkspaceManager.mockReset();
  });

  it("returns a conflict for a stale PATCH and never applies last-write-wins", async () => {
    const manager = makeManager();
    manager.applyManualPatch.mockRejectedValue(new CreatorWorkspaceError("CREATOR_WORKSPACE_CONFLICT"));
    const wiring = defaultWiring({ manager });
    const response = await patchSessionFiles(makeFilesRequest(SESSION_ID, {
      expectedWorkspaceVersion: 2,
      operations: [{
        kind: "update",
        path: SKILL_ENTRYPOINT,
        beforeChecksum: oldChecksum,
        mimeType: "text/markdown",
        text: "new",
        contentBase64: null,
      }],
    }), { params: Promise.resolve({ sessionId: SESSION_ID }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "CREATOR_WORKSPACE_CONFLICT" });
    expect(wiring.manager.applyManualPatch).toHaveBeenCalledWith(expect.objectContaining({
      actorId: ACTOR_ID,
      scope: { kind: "platform" },
      sessionId: SESSION_ID,
      expectedWorkspaceVersion: 2,
    }));
  });

  it("passes only normalized operations and the expected version to the manager", async () => {
    const wiring = defaultWiring();
    const operations = [{
      kind: "update",
      path: SKILL_ENTRYPOINT,
      beforeChecksum: oldChecksum,
      mimeType: "text/markdown",
      text: "edited",
      contentBase64: null,
    }];
    const response = await patchSessionFiles(makeFilesRequest(SESSION_ID, {
      expectedWorkspaceVersion: 1,
      operations,
    }), { params: Promise.resolve({ sessionId: SESSION_ID }) });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.sessionId).toBe(SESSION_ID);
    expect(wiring.manager.applyManualPatch).toHaveBeenCalledWith(expect.objectContaining({
      expectedWorkspaceVersion: 1,
      operations,
    }));
  });

  it("maps a foreign session to 404 without revealing it exists", async () => {
    const manager = makeManager();
    manager.applyManualPatch.mockRejectedValue(new CreatorWorkspaceError("CREATOR_SESSION_GONE"));
    defaultWiring({ manager });
    const response = await patchSessionFiles(makeFilesRequest(SESSION_ID, {
      expectedWorkspaceVersion: 1,
      operations: [{
        kind: "create",
        path: "notes.txt",
        mimeType: "text/plain",
        text: "x",
        contentBase64: null,
      }],
    }), { params: Promise.resolve({ sessionId: SESSION_ID }) });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "CREATOR_SESSION_GONE" });
  });

  it("maps a policy denial to 422", async () => {
    const manager = makeManager();
    manager.applyManualPatch.mockRejectedValue(new CreatorWorkspaceError("CREATOR_WORKSPACE_POLICY_DENIED"));
    defaultWiring({ manager });
    const response = await patchSessionFiles(makeFilesRequest(SESSION_ID, {
      expectedWorkspaceVersion: 1,
      operations: [{
        kind: "delete",
        path: SKILL_ENTRYPOINT,
        beforeChecksum: oldChecksum,
      }],
    }), { params: Promise.resolve({ sessionId: SESSION_ID }) });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects a malformed body and an unauthenticated caller", async () => {
    const wiring = defaultWiring();
    const malformed = await patchSessionFiles(makeFilesRequest(SESSION_ID, { expectedWorkspaceVersion: 1 }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "CREATOR_SESSION_REQUEST_INVALID" });

    mocks.getVerifiedActor.mockResolvedValue(null);
    const unauthorized = await patchSessionFiles(makeFilesRequest(SESSION_ID, {
      expectedWorkspaceVersion: 1,
      operations: [{
        kind: "create",
        path: "notes.txt",
        mimeType: "text/plain",
        text: "x",
        contentBase64: null,
      }],
    }), { params: Promise.resolve({ sessionId: SESSION_ID }) });
    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toEqual({ error: "CREATOR_AUTH_REQUIRED" });
    expect(wiring.manager.applyManualPatch).not.toHaveBeenCalled();
  });
});

describe("POST /api/skill-creator/sessions/[sessionId]/stop", () => {
  beforeEach(() => {
    mocks.serverEnv.mockReturnValue({
      APP_URL: "http://localhost:3000",
      SKILL_CREATOR_ENABLED: true,
    });
    mocks.getVerifiedActor.mockReset();
    mocks.createCreatorBootstrapRepository.mockReset();
    mocks.getCreatorWorkspaceManager.mockReset();
  });

  it("stops with an empty body and no content type, returning 204", async () => {
    const wiring = defaultWiring();
    const response = await stopSession(makeStopRequest(SESSION_ID, { kind: "platform" }, { contentType: "text/plain" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(wiring.manager.stop).toHaveBeenCalledWith(expect.objectContaining({
      actorId: ACTOR_ID,
      scope: { kind: "platform" },
      sessionId: SESSION_ID,
    }));
  });

  it("is idempotent for cleanup retry and never blocks navigation", async () => {
    const manager = makeManager();
    manager.stop.mockResolvedValue(undefined);
    const wiring = defaultWiring({ manager });
    const first = await stopSession(makeStopRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(first.status).toBe(204);
    const second = await stopSession(makeStopRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(second.status).toBe(204);
    expect(wiring.manager.stop).toHaveBeenCalledTimes(2);
  });

  it("requires the scope claim and a valid origin", async () => {
    defaultWiring();
    const missing = await stopSession(
      makeRequest(`/api/skill-creator/sessions/${SESSION_ID}/stop`, null, { method: "GET" }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "CREATOR_SCOPE_REQUIRED" });

    const origin = await stopSession(makeStopRequest(SESSION_ID, { kind: "platform" }, { origin: "https://evil.example" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(origin.status).toBe(403);
  });

  it("rejects an unauthenticated caller before touching the manager", async () => {
    const wiring = defaultWiring();
    mocks.getVerifiedActor.mockResolvedValue(null);
    const response = await stopSession(makeStopRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "CREATOR_AUTH_REQUIRED" });
    expect(wiring.manager.stop).not.toHaveBeenCalled();
  });

  it("maps a manager stop failure to a safe 500 and never returns Next's HTML error", async () => {
    const manager = makeManager();
    manager.stop.mockRejectedValue(new Error(`ENOENT /tmp/creator-session-abc`));
    const wiring = defaultWiring({ manager });
    const response = await stopSession(makeStopRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("/tmp/");
    expect(JSON.parse(text)).toEqual({ error: "INTERNAL_ERROR" });
    expect(wiring.manager.stop).toHaveBeenCalledTimes(1);
  });

  it("maps a workspace error from stop through the shared status mapper", async () => {
    const manager = makeManager();
    manager.stop.mockRejectedValue(new CreatorWorkspaceError("CREATOR_WORKSPACE_CONFLICT"));
    defaultWiring({ manager });
    const response = await stopSession(makeStopRequest(SESSION_ID, { kind: "platform" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "CREATOR_WORKSPACE_CONFLICT" });
  });
});

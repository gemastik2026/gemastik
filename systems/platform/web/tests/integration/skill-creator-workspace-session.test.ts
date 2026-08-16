import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorWorkspaceError } from "@/lib/skill-creator/workspace-contracts";
import type { CreatorSessionInfo, CreatorWorkspaceManager } from "@/lib/skill-creator/workspace-contracts";
import type { ResourceScope } from "@/lib/resources/scope";

const mocks = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  requireInstitutionAdmin: vi.fn(),
  requirePlatformManagementContext: vi.fn(),
  requireInstitutionManagementContext: vi.fn(),
  createSupabaseSkillRepository: vi.fn(),
  createSkillRevisionService: vi.fn(),
  revalidatePath: vi.fn(),
  getCreatorWorkspaceManager: vi.fn(),
  getSkillTarget: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/access", () => ({
  requirePlatformAdmin: mocks.requirePlatformAdmin,
  requireInstitutionAdmin: mocks.requireInstitutionAdmin,
  requirePlatformManagementContext: mocks.requirePlatformManagementContext,
  requireInstitutionManagementContext: mocks.requireInstitutionManagementContext,
}));
vi.mock("@/lib/skills/queries", () => ({
  getSkillTarget: mocks.getSkillTarget,
}));
vi.mock("@/lib/skills/repository", () => ({
  createSupabaseSkillRepository: mocks.createSupabaseSkillRepository,
}));
vi.mock("@/lib/skills/service", () => ({
  createSkillRevisionService: mocks.createSkillRevisionService,
  createSkillLifecycleService: vi.fn(),
}));
vi.mock("@/lib/skill-creator/workspace-manager", () => ({
  getCreatorWorkspaceManager: mocks.getCreatorWorkspaceManager,
}));

import {
  saveCreatorSessionAction as savePlatformCreatorSessionAction,
  validateCreatorSessionAction as validatePlatformCreatorSessionAction,
} from "@/app/(management)/platform/skills/actions";
import {
  saveCreatorSessionAction as saveInstitutionCreatorSessionAction,
  validateCreatorSessionAction as validateInstitutionCreatorSessionAction,
} from "@/app/(management)/workspace/[institutionSlug]/skills/studio-actions";

const actor = { id: "00000000-0000-4000-8000-000000000001" };
const sessionId = "creator-session-test-0001";
const platformScope: ResourceScope = { kind: "platform" };
const institutionScope: ResourceScope = {
  kind: "institution",
  institutionId: "00000000-0000-4000-8000-000000000002",
  institutionSlug: "demo",
};
const skillId = "00000000-0000-4000-8000-000000000003";
const packageId = "00000000-0000-4000-8000-000000000004";
const agentId = "00000000-0000-4000-8000-000000000005";

const platformManagement = {
  kind: "platform_admin" as const,
  actorId: actor.id,
  createScope: { kind: "platform" as const },
};
const institutionManagement = {
  kind: "institution_admin" as const,
  actorId: actor.id,
  scope: institutionScope,
};

const skillMarkdown = `---\nname: checkpoint-skill\ndescription: Server checkpoint.\n---\nUse the verified bytes.\n`;
const openaiMetadata = `interface:\n  display_name: Checkpoint Skill\n  short_description: Validasi checkpoint Skill secara terarah.\n  default_prompt: Gunakan $checkpoint-skill untuk memeriksa checkpoint ini.\n`;

function checkpoint(scope: ResourceScope, bytes = new TextEncoder().encode(skillMarkdown)) {
  const info: CreatorSessionInfo = {
    sessionId,
    workflowRevisionId: "00000000-0000-4000-8000-000000000006",
    target: {
      agentId,
      skillId,
      packageId,
      baselineRevisionId: null,
      expectedLockVersion: 2,
    },
    snapshot: {
      workspaceVersion: 4,
      rootChecksum: "0".repeat(64),
      files: [],
    },
  };
  return {
    info,
    files: [
      { path: "SKILL.md", mimeType: "text/markdown", bytes },
      { path: "agents/openai.yaml", mimeType: "application/yaml", bytes: new TextEncoder().encode(openaiMetadata) },
    ],
    scope,
  };
}

function manager() {
  const readStablePackage = vi.fn();
  return {
    readStablePackage,
    withStablePackage: vi.fn(async (
      input: Parameters<CreatorWorkspaceManager["readStablePackage"]>[0],
      operation: (checkpoint: Awaited<ReturnType<CreatorWorkspaceManager["readStablePackage"]>>) => unknown,
    ) => operation(await readStablePackage(input))),
  } as unknown as CreatorWorkspaceManager;
}

describe("Creator save and validation actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePlatformAdmin.mockResolvedValue(actor);
    mocks.requireInstitutionAdmin.mockResolvedValue({ actor, membership: { institutionId: institutionScope.institutionId } });
    mocks.requirePlatformManagementContext.mockResolvedValue(platformManagement);
    mocks.requireInstitutionManagementContext.mockResolvedValue(institutionManagement);
    mocks.getSkillTarget.mockResolvedValue({
      skill: {
        id: skillId,
        agentId: "00000000-0000-4000-8000-000000000001",
        name: "Checkpoint Skill",
        description: "",
        publicationStatus: "published",
        archivedAt: null,
        activePackageRevisionId: "00000000-0000-4000-8000-000000000006",
        lockVersion: 2,
        updatedAt: "2026-08-01T00:00:00.000Z",
        systemRole: null,
        owner: {
          ownerScope: "platform",
          institutionId: null,
          institutionSlug: null,
          institutionName: null,
          institutionStatus: null,
        },
      },
      targetScope: platformScope,
    });
    mocks.createSupabaseSkillRepository.mockReturnValue({});
    mocks.createSkillRevisionService.mockReturnValue({
      commit: vi.fn().mockResolvedValue({
        status: "success",
        skillId,
        packageId,
        revisionId: "00000000-0000-4000-8000-000000000007",
        lockVersion: 3,
        rootChecksum: "1".repeat(64),
      }),
    });
  });

  it("saves bytes from the platform checkpoint, never browser files", async () => {
    const workspace = manager();
    vi.mocked(workspace.readStablePackage).mockResolvedValue(checkpoint(platformScope));
    mocks.getCreatorWorkspaceManager.mockReturnValue(workspace);

    const result = await savePlatformCreatorSessionAction(sessionId, 4, 2);
    const service = mocks.createSkillRevisionService.mock.results[0]!.value;

    expect(result).toMatchObject({ status: "success", data: { lockVersion: 3 } });
    expect(workspace.readStablePackage).toHaveBeenCalledWith({
      actorId: actor.id,
      scope: platformScope,
      sessionId,
      expectedWorkspaceVersion: 4,
    });
    expect(service.commit).toHaveBeenCalledWith(expect.objectContaining({
      management: platformManagement,
      targetScope: platformScope,
      agentId,
      skillId,
      packageId,
      expectedLockVersion: 2,
      source: "ai",
    }));
    expect(service.commit.mock.calls[0]![0].files).toHaveLength(2);
    expect(service.commit.mock.calls[0]![0].files[0].path).toBe("SKILL.md");
    expect(ArrayBuffer.isView(service.commit.mock.calls[0]![0].files[0].bytes)).toBe(true);
    expect(new TextDecoder().decode(service.commit.mock.calls[0]![0].files[0].bytes)).toBe(skillMarkdown);
    expect(JSON.stringify(result)).not.toContain("/tmp/");
  });

  it("saves binary checkpoint bytes without serializing them through browser state", async () => {
    const workspace = manager();
    const binary = new Uint8Array([0, 255, 10, 42]);
    vi.mocked(workspace.readStablePackage).mockResolvedValue(checkpoint(platformScope, binary));
    mocks.getCreatorWorkspaceManager.mockReturnValue(workspace);

    await savePlatformCreatorSessionAction(sessionId, 4, 2);
    const service = mocks.createSkillRevisionService.mock.results[0]!.value;
    expect(service.commit.mock.calls[0]![0].files[0].bytes).toEqual(binary);
  });

  it("maps a stale platform workspace checkpoint to the existing conflict result", async () => {
    const workspace = manager();
    vi.mocked(workspace.readStablePackage).mockRejectedValue(
      new CreatorWorkspaceError("CREATOR_WORKSPACE_CONFLICT"),
    );
    mocks.getCreatorWorkspaceManager.mockReturnValue(workspace);

    await expect(savePlatformCreatorSessionAction(sessionId, 3, 2))
      .resolves.toMatchObject({ status: "conflict" });
    expect(mocks.createSkillRevisionService).not.toHaveBeenCalled();
  });

  it("rejects a stale platform session lock before committing checkpoint bytes", async () => {
    const workspace = manager();
    vi.mocked(workspace.readStablePackage).mockResolvedValue(checkpoint(platformScope));
    mocks.getCreatorWorkspaceManager.mockReturnValue(workspace);

    await expect(savePlatformCreatorSessionAction(sessionId, 4, 3))
      .resolves.toMatchObject({ status: "conflict" });
    expect(mocks.createSkillRevisionService).not.toHaveBeenCalled();
  });

  it("uses the institution admin scope and the same checkpoint contract", async () => {
    const workspace = manager();
    vi.mocked(workspace.readStablePackage).mockResolvedValue(checkpoint(institutionScope));
    mocks.getCreatorWorkspaceManager.mockReturnValue(workspace);

    await saveInstitutionCreatorSessionAction("demo", sessionId, 4, 2);
    expect(workspace.readStablePackage).toHaveBeenCalledWith(expect.objectContaining({
      actorId: actor.id,
      scope: institutionScope,
      sessionId,
      expectedWorkspaceVersion: 4,
    }));
  });

  it("validates the platform checkpoint bytes instead of accepting browser files", async () => {
    const workspace = manager();
    vi.mocked(workspace.readStablePackage).mockResolvedValue(checkpoint(platformScope));
    mocks.getCreatorWorkspaceManager.mockReturnValue(workspace);

    await expect(validatePlatformCreatorSessionAction(sessionId, 4)).resolves.toMatchObject({
      status: "success",
      data: { status: "valid" },
    });
  });

  it("makes the AI run_validation port re-read the stable manager checkpoint", async () => {
    const workspace = manager();
    vi.mocked(workspace.readStablePackage).mockResolvedValue(checkpoint(platformScope));
    const { createProductionCreatorToolPorts } = await import("@/lib/skill-creator/production");
    const ports = createProductionCreatorToolPorts({
      actor: { actorId: actor.id, scope: platformScope, agentId: agentId as never },
      request: {} as never,
      repository: {} as never,
      manager: workspace,
      workflow: {} as never,
    });

    const result = await ports.validate({
      files: [],
      actorId: actor.id,
      scope: platformScope,
      sessionId,
      workspaceVersion: 4,
      signal: new AbortController().signal,
    });

    expect(result.status).toBe("valid");
    expect(workspace.readStablePackage).toHaveBeenCalledWith({
      actorId: actor.id,
      scope: platformScope,
      sessionId,
      expectedWorkspaceVersion: 4,
    });
  });

  it("maps a gone institution session to recovery without committing", async () => {
    const workspace = manager();
    vi.mocked(workspace.readStablePackage).mockRejectedValue(
      new CreatorWorkspaceError("CREATOR_SESSION_GONE"),
    );
    mocks.getCreatorWorkspaceManager.mockReturnValue(workspace);

    await expect(validateInstitutionCreatorSessionAction("demo", sessionId, 4))
      .resolves.toMatchObject({ status: "unavailable" });
    expect(mocks.createSkillRevisionService).not.toHaveBeenCalled();
  });
});

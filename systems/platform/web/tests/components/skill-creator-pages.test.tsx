import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { sha256 } from "@/lib/skills/checksum";
import type { SkillStudioState, SkillWorkingFile } from "@/lib/skills/types";

const mocks = vi.hoisted(() => ({
  workspaceProps: [] as Array<Record<string, unknown>>,
  studioProps: [] as Array<Record<string, unknown>>,
  requirePlatformAdmin: vi.fn(),
  requireInstitutionAdmin: vi.fn(),
  requirePlatformManagementContext: vi.fn(),
  requireInstitutionManagementContext: vi.fn(),
  serverEnv: vi.fn(),
  createSupabaseSkillRepository: vi.fn(),
  createSkillRevisionService: vi.fn(),
  createInitialSkillStudioState: vi.fn(),
  queryMcpReference: vi.fn(),
  getSkillTarget: vi.fn(),
  getSkillOwnerFilterOptions: vi.fn(),
  loadCreatorPageBootstrap: vi.fn(),
  loadCreatorAvailability: vi.fn(),
  saveSkillStudioAction: vi.fn(),
  publishSkillAction: vi.fn(),
  loadNewSkillStudioAction: vi.fn(),
  loadLatestSkillStudioAction: vi.fn(),
  inspectSkillUploadStudioAction: vi.fn(),
  validateSkillStudioAction: vi.fn(),
  saveCreatorSessionAction: vi.fn(),
  validateCreatorSessionAction: vi.fn(),
  loadMcpReferenceAction: vi.fn(),
  notFound: vi.fn(),
}));

vi.mock("next/navigation", () => ({ notFound: () => mocks.notFound() }));

vi.mock("@/lib/auth/access", () => ({
  requirePlatformAdmin: mocks.requirePlatformAdmin,
  requireInstitutionAdmin: mocks.requireInstitutionAdmin,
  requirePlatformManagementContext: mocks.requirePlatformManagementContext,
  requireInstitutionManagementContext: mocks.requireInstitutionManagementContext,
}));

vi.mock("@/lib/env", () => ({ serverEnv: mocks.serverEnv }));

vi.mock("@/lib/skills/repository", () => ({
  createSupabaseSkillRepository: mocks.createSupabaseSkillRepository,
}));

vi.mock("@/lib/skills/service", () => ({
  createSkillRevisionService: mocks.createSkillRevisionService,
}));

vi.mock("@/lib/skills/editor-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/skills/editor-state")>();
  return actual;
});

vi.mock("@/lib/skills/editor-state.server", () => ({
  createInitialSkillStudioState: mocks.createInitialSkillStudioState,
}));

vi.mock("@/lib/skills/mcp-reference", () => ({
  queryMcpReference: mocks.queryMcpReference,
}));

vi.mock("@/lib/skills/queries", () => ({
  getSkillTarget: mocks.getSkillTarget,
  getSkillOwnerFilterOptions: mocks.getSkillOwnerFilterOptions,
}));

vi.mock("@/lib/skill-creator/workflow", () => ({
  loadCreatorPageBootstrap: mocks.loadCreatorPageBootstrap,
  loadCreatorAvailability: mocks.loadCreatorAvailability,
}));

vi.mock("@/components/skill-creator/skill-creator-workspace", () => ({
  SkillCreatorWorkspace: (props: Record<string, unknown>) => {
    mocks.workspaceProps.push(props);
    return null;
  },
}));

vi.mock("@/components/skill-studio/skill-studio", () => ({
  SkillStudio: (props: Record<string, unknown>) => {
    mocks.studioProps.push(props);
    return null;
  },
}));

vi.mock("@/app/(management)/platform/skills/actions", () => ({
  saveSkillStudioAction: mocks.saveSkillStudioAction,
  publishSkillAction: mocks.publishSkillAction,
  loadNewSkillStudioAction: mocks.loadNewSkillStudioAction,
  loadLatestSkillStudioAction: mocks.loadLatestSkillStudioAction,
  inspectSkillUploadStudioAction: mocks.inspectSkillUploadStudioAction,
  validateSkillStudioAction: mocks.validateSkillStudioAction,
  saveCreatorSessionAction: mocks.saveCreatorSessionAction,
  validateCreatorSessionAction: mocks.validateCreatorSessionAction,
  loadMcpReferenceAction: mocks.loadMcpReferenceAction,
}));

vi.mock("@/app/(management)/workspace/[institutionSlug]/skills/studio-actions", () => ({
  saveSkillStudioAction: mocks.saveSkillStudioAction,
  publishSkillAction: mocks.publishSkillAction,
  loadNewSkillStudioAction: mocks.loadNewSkillStudioAction,
  loadLatestSkillStudioAction: mocks.loadLatestSkillStudioAction,
  inspectSkillUploadStudioAction: mocks.inspectSkillUploadStudioAction,
  validateSkillStudioAction: mocks.validateSkillStudioAction,
  saveCreatorSessionAction: mocks.saveCreatorSessionAction,
  validateCreatorSessionAction: mocks.validateCreatorSessionAction,
  loadMcpReferenceAction: mocks.loadMcpReferenceAction,
}));

import NewPlatformSkillPage from "@/app/(management)/platform/skills/creator/new/page";
import EditPlatformSkillPage from "@/app/(management)/platform/skills/creator/[skillId]/page";
import NewWorkspaceSkillPage from "@/app/(management)/workspace/[institutionSlug]/skills/creator/new/page";
import EditWorkspaceSkillPage from "@/app/(management)/workspace/[institutionSlug]/skills/creator/[skillId]/page";
import NewPlatformManualSkillPage from "@/app/(management)/platform/skills/new/page";
import EditPlatformManualSkillPage from "@/app/(management)/platform/skills/[skillId]/page";
import NewWorkspaceManualSkillPage from "@/app/(management)/workspace/[institutionSlug]/skills/new/page";
import EditWorkspaceManualSkillPage from "@/app/(management)/workspace/[institutionSlug]/skills/[skillId]/page";

const ACTOR_ID = "00000000-0000-4000-8000-00000000000a";
const SKILL_ID = "00000000-0000-4000-8000-00000000000b";
const PACKAGE_ID = "00000000-0000-4000-8000-00000000000c";
const ACTIVE_REVISION_ID = "00000000-0000-4000-8000-00000000000d";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-00000000000e";
const INSTITUTION_ID = "00000000-0000-4000-8000-00000000000f";
const SLUG = "kab-demo";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

function workingFile(path = "SKILL.md", text = SKILL_MD): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id: "00000000-0000-4000-8000-000000000021",
    path,
    mimeType: "text/markdown",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: {
      kind: "stored",
      fileId: "00000000-0000-4000-8000-000000000022",
      checksum: sha256(bytes),
    },
  };
}

function createStudioState(overrides: Partial<SkillStudioState> = {}): SkillStudioState {
  return {
    skillId: null,
    lockVersion: 1,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: [workingFile()],
    selectedPath: "SKILL.md",
    validation: null,
    dirty: false,
    ...overrides,
  };
}

function loadedFixture(overrides: Record<string, unknown> = {}) {
  return {
    mode: "edit",
    source: "manual",
    agentId: GLOBAL_AGENT_ID,
    skillId: SKILL_ID,
    packageId: PACKAGE_ID,
    packageRevisionId: ACTIVE_REVISION_ID,
    stagedUploadId: null,
    expectedLockVersion: 4,
    activePath: "SKILL.md",
    files: [workingFile()],
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
    publicationStatus: "published",
    archivedAt: null,
    systemRole: null,
    ...overrides,
  };
}

const formData = () => new FormData();

function last<T>(entries: T[]): T {
  expect(entries.length).toBeGreaterThan(0);
  return entries[entries.length - 1]!;
}

function mockLoadResolves(value: Record<string, unknown> = loadedFixture()) {
  const load = vi.fn().mockResolvedValue(value);
  mocks.createSkillRevisionService.mockReturnValue({ load } as never);
  return load;
}

beforeEach(() => {
  mocks.workspaceProps.length = 0;
  mocks.studioProps.length = 0;
  vi.clearAllMocks();

  mocks.requirePlatformAdmin.mockResolvedValue({ id: ACTOR_ID });
  mocks.requireInstitutionAdmin.mockResolvedValue({
    actor: { id: ACTOR_ID },
    membership: { institutionId: INSTITUTION_ID },
  });
  mocks.requirePlatformManagementContext.mockResolvedValue({
    kind: "platform_admin",
    actorId: ACTOR_ID,
    createScope: { kind: "platform" },
  });
  mocks.requireInstitutionManagementContext.mockResolvedValue({
    kind: "institution_admin",
    actorId: ACTOR_ID,
    scope: { kind: "institution", institutionId: INSTITUTION_ID, institutionSlug: SLUG },
  });
  mocks.getSkillTarget.mockResolvedValue({
    skill: {
      id: SKILL_ID,
      agentId: GLOBAL_AGENT_ID,
      name: "Demo Skill",
      description: "",
      publicationStatus: "published",
      archivedAt: null,
      activePackageRevisionId: ACTIVE_REVISION_ID,
      lockVersion: 4,
      updatedAt: "2026-08-01T00:00:00.000Z",
      systemRole: null,
      owner: {
        ownerScope: "institution",
        institutionId: INSTITUTION_ID,
        institutionSlug: SLUG,
        institutionName: "Demo",
        institutionStatus: "active",
      },
    },
    targetScope: { kind: "institution", institutionId: INSTITUTION_ID, institutionSlug: SLUG },
  });
  mocks.getSkillOwnerFilterOptions.mockResolvedValue([]);
  mocks.serverEnv.mockReturnValue({ SKILL_CREATOR_ENABLED: true });
  process.env.SKILL_CREATOR_ENABLED = "true";
  mocks.queryMcpReference.mockResolvedValue([]);
  mocks.createSupabaseSkillRepository.mockReturnValue({
    loadAgentContext: vi.fn().mockResolvedValue({ lockVersion: 2, packageId: null }),
  } as never);
  mocks.createInitialSkillStudioState.mockImplementation((input: { lockVersion?: number }) =>
    createStudioState({ lockVersion: input.lockVersion ?? 1 }));
  mocks.loadCreatorPageBootstrap.mockResolvedValue({
    status: "available",
    workflowRevisionId: WORKFLOW_REVISION_ID,
  });
  mocks.loadCreatorAvailability.mockResolvedValue({
    status: "available",
    workflowRevisionId: WORKFLOW_REVISION_ID,
  });
  mocks.loadNewSkillStudioAction.mockResolvedValue(createStudioState());
  mocks.loadLatestSkillStudioAction.mockResolvedValue(createStudioState());
  mocks.notFound.mockImplementation(() => {
    throw new Error("NOT_FOUND");
  });
});

describe("Skill Creator create/edit page wiring", () => {
  it("platform create renders SkillCreatorWorkspace when the flag is on", async () => {
    await render(await NewPlatformSkillPage());

    expect(mocks.workspaceProps).toHaveLength(1);
    expect(mocks.studioProps).toHaveLength(0);
    const props = last(mocks.workspaceProps);
    expect(props.initialStudioState).toMatchObject({ skillId: null, lockVersion: 0 });
    expect(props.baselineRevisionId).toBeNull();
    expect(props.intent).toBe("create");
    expect(props).not.toHaveProperty("onSave");
    expect(props).not.toHaveProperty("onInspect");
    expect(props).not.toHaveProperty("mcpReference");
    expect(props.creatorAvailability).toEqual({
      status: "available",
      workflowRevisionId: WORKFLOW_REVISION_ID,
    });
  });

  it("workspace create renders SkillCreatorWorkspace and passes a workspace scope", async () => {
    await render(await NewWorkspaceSkillPage({ params: Promise.resolve({ institutionSlug: SLUG }) }));

    expect(mocks.workspaceProps).toHaveLength(1);
    expect(mocks.studioProps).toHaveLength(0);
    const props = last(mocks.workspaceProps);
    expect(props.scope).toEqual({ kind: "workspace", institutionSlug: SLUG });
    expect(props.initialStudioState).toMatchObject({ skillId: null });
    expect(props.baselineRevisionId).toBeNull();
    expect(props.intent).toBe("create");
  });

  it("platform edit renders SkillCreatorWorkspace with the active revision and real lifecycle fields", async () => {
    mockLoadResolves(loadedFixture({ publicationStatus: "published", archivedAt: null }));

    await render(await EditPlatformSkillPage({ params: Promise.resolve({ skillId: SKILL_ID }) }));

    expect(mocks.workspaceProps).toHaveLength(1);
    const props = last(mocks.workspaceProps);
    expect(props.baselineRevisionId).toBe(ACTIVE_REVISION_ID);
    expect(props.initialStudioState).toMatchObject({
      skillId: SKILL_ID,
      lockVersion: 4,
      publicationStatus: "published",
      archivedAt: null,
    });
    expect(props.intent).toBe("edit");
    expect(mocks.createSkillRevisionService).toHaveBeenCalledTimes(1);
  });

  it("workspace edit renders SkillCreatorWorkspace with the active revision and real lifecycle fields", async () => {
    const load = mockLoadResolves(loadedFixture({
      publicationStatus: "unpublished",
      archivedAt: "2026-08-01T00:00:00.000Z",
    }));

    await render(await EditWorkspaceSkillPage({
      params: Promise.resolve({ institutionSlug: SLUG, skillId: SKILL_ID }),
    }));

    expect(mocks.workspaceProps).toHaveLength(1);
    const props = last(mocks.workspaceProps);
    expect(props.scope).toEqual({ kind: "workspace", institutionSlug: SLUG });
    expect(props.baselineRevisionId).toBe(ACTIVE_REVISION_ID);
    expect(props.initialStudioState).toMatchObject({
      skillId: SKILL_ID,
      lockVersion: 4,
      publicationStatus: "unpublished",
      archivedAt: "2026-08-01T00:00:00.000Z",
    });
    expect(props.intent).toBe("edit");

    const loadInput = load.mock.calls[0]![0] as Record<string, unknown>;
    expect(loadInput.scope).toMatchObject({
      kind: "institution",
      institutionId: INSTITUTION_ID,
      institutionSlug: SLUG,
    });
  });

  it("platform scope body contains only { kind: 'platform' }", async () => {
    await render(await NewPlatformSkillPage());
    await render(await EditPlatformSkillPage({ params: Promise.resolve({ skillId: SKILL_ID }) }));

    const props = last(mocks.workspaceProps);
    expect(JSON.parse(JSON.stringify(props.scope))).toEqual({ kind: "platform" });
  });

  it("workspace scope body contains only { kind: 'workspace', institutionSlug } and never the UUID", async () => {
    await render(await NewWorkspaceSkillPage({ params: Promise.resolve({ institutionSlug: SLUG }) }));
    await render(await EditWorkspaceSkillPage({
      params: Promise.resolve({ institutionSlug: SLUG, skillId: SKILL_ID }),
    }));

    for (const props of mocks.workspaceProps) {
      expect(props.scope).toEqual({ kind: "workspace", institutionSlug: SLUG });
      expect(JSON.stringify(props.scope)).not.toContain(INSTITUTION_ID);
    }
  });

  it("binds the platform manual editor to scoped actions", async () => {
    await render(await NewPlatformManualSkillPage());
    const props = last(mocks.studioProps);

    await props.onSave(createStudioState());
    expect(mocks.saveSkillStudioAction).toHaveBeenCalledTimes(1);

    await props.onReload();
    expect(mocks.loadNewSkillStudioAction).toHaveBeenCalledTimes(1);

    await props.onInspect(formData());
    expect(mocks.inspectSkillUploadStudioAction).toHaveBeenCalledTimes(1);

    await props.onValidate([]);
    expect(mocks.validateSkillStudioAction).toHaveBeenCalledWith([]);

    await props.onRefreshMcpReference();
    expect(mocks.loadMcpReferenceAction).toHaveBeenCalledTimes(1);
  });

  it("binds platform Creator Save and Validate to session checkpoint actions", async () => {
    await render(await NewPlatformSkillPage());
    const props = last(mocks.workspaceProps);

    await props.onSaveCreator("session-id", 7, 4);
    expect(mocks.saveCreatorSessionAction).toHaveBeenCalledWith("session-id", 7, 4);

    await props.onValidateCreator("session-id", 7);
    expect(mocks.validateCreatorSessionAction).toHaveBeenCalledWith("session-id", 7);
  });

  it("binds the workspace manual editor to scoped actions", async () => {
    await render(await NewWorkspaceManualSkillPage({ params: Promise.resolve({ institutionSlug: SLUG }) }));
    const props = last(mocks.studioProps);

    await props.onSave(createStudioState());
    expect(mocks.saveSkillStudioAction).toHaveBeenCalledWith(SLUG, expect.anything());

    await props.onReload();
    expect(mocks.loadNewSkillStudioAction).toHaveBeenCalledWith(SLUG);

    await props.onInspect(formData());
    expect(mocks.inspectSkillUploadStudioAction).toHaveBeenCalledWith(SLUG, expect.anything());

    await props.onValidate([]);
    expect(mocks.validateSkillStudioAction).toHaveBeenCalledWith(SLUG, []);

    await props.onRefreshMcpReference();
    expect(mocks.loadMcpReferenceAction).toHaveBeenCalledWith(SLUG);
  });

  it("binds workspace Creator Save and Validate to scoped session checkpoint actions", async () => {
    await render(await NewWorkspaceSkillPage({ params: Promise.resolve({ institutionSlug: SLUG }) }));
    const props = last(mocks.workspaceProps);

    await props.onSaveCreator("session-id", 7, 4);
    expect(mocks.saveCreatorSessionAction).toHaveBeenCalledWith(SLUG, "session-id", 7, 4);

    await props.onValidateCreator("session-id", 7);
    expect(mocks.validateCreatorSessionAction).toHaveBeenCalledWith(SLUG, "session-id", 7);
  });

  it("binds platform edit reload and publish to scoped actions", async () => {
    mockLoadResolves();
    await render(await EditPlatformSkillPage({ params: Promise.resolve({ skillId: SKILL_ID }) }));
    const props = last(mocks.workspaceProps);

    await props.onReload();
    expect(mocks.loadLatestSkillStudioAction).toHaveBeenCalledWith(SKILL_ID);

    await props.onPublish(SKILL_ID, 5);
    expect(mocks.publishSkillAction).toHaveBeenCalledWith(SKILL_ID, 5);
  });

  it("binds workspace edit reload and publish to scoped actions", async () => {
    mockLoadResolves();
    await render(await EditWorkspaceSkillPage({
      params: Promise.resolve({ institutionSlug: SLUG, skillId: SKILL_ID }),
    }));
    const props = last(mocks.workspaceProps);

    await props.onReload();
    expect(mocks.loadLatestSkillStudioAction).toHaveBeenCalledWith(SLUG, SKILL_ID);

    await props.onPublish(SKILL_ID, 5);
    expect(mocks.publishSkillAction).toHaveBeenCalledWith(SLUG, SKILL_ID, 5);
  });

  it("renders the Creator with AI unavailable when the workflow is missing, unpublished, archived, or invalid", async () => {
    for (const code of ["CREATOR_WORKFLOW_MISSING", "CREATOR_WORKFLOW_UNPUBLISHED", "CREATOR_WORKFLOW_ARCHIVED", "CREATOR_WORKFLOW_INVALID"]) {
      mocks.loadCreatorAvailability.mockResolvedValueOnce({
        status: "unavailable",
        code,
        message: "Workflow Creator belum tersedia.",
      });
      await render(await NewPlatformSkillPage());

      expect(mocks.workspaceProps).toHaveLength(1);
      expect(mocks.studioProps).toHaveLength(0);
      const props = last(mocks.workspaceProps);
      expect(props.creatorAvailability).toEqual({
        status: "unavailable",
        code,
        message: "Workflow Creator belum tersedia.",
      });
      expect(props.initialStudioState).toMatchObject({ skillId: null });

      mocks.workspaceProps.length = 0;
      mocks.studioProps.length = 0;
    }
  });

  it("renders the manual SkillStudio fallback and never mounts the stream client when the flag is off", async () => {
    process.env.SKILL_CREATOR_ENABLED = "false";

    await render(await NewPlatformManualSkillPage());
    await render(await EditPlatformManualSkillPage({ params: Promise.resolve({ skillId: SKILL_ID }) }));
    await render(await NewWorkspaceManualSkillPage({ params: Promise.resolve({ institutionSlug: SLUG }) }));
    await render(await EditWorkspaceManualSkillPage({
      params: Promise.resolve({ institutionSlug: SLUG, skillId: SKILL_ID }),
    }));

    expect(mocks.workspaceProps).toHaveLength(0);
    expect(mocks.studioProps).toHaveLength(4);
    expect(mocks.serverEnv).not.toHaveBeenCalled();
    expect(mocks.loadCreatorPageBootstrap).not.toHaveBeenCalled();
    expect(mocks.loadCreatorAvailability).not.toHaveBeenCalled();

    const editProps = mocks.studioProps.filter((props) => "revisionId" in props);
    expect(editProps).toHaveLength(2);
    for (const props of editProps) {
      expect(props.initialState).toMatchObject({
        skillId: SKILL_ID,
        publicationStatus: "published",
      });
      expect(props.revisionId).toBe(ACTIVE_REVISION_ID);
    }
  });

  it("keeps the manual routes as SkillStudio even when Creator is enabled", async () => {
    await render(await NewPlatformManualSkillPage());
    await render(await EditPlatformManualSkillPage({ params: Promise.resolve({ skillId: SKILL_ID }) }));
    await render(await NewWorkspaceManualSkillPage({ params: Promise.resolve({ institutionSlug: SLUG }) }));
    await render(await EditWorkspaceManualSkillPage({
      params: Promise.resolve({ institutionSlug: SLUG, skillId: SKILL_ID }),
    }));

    expect(mocks.workspaceProps).toHaveLength(0);
    expect(mocks.studioProps).toHaveLength(4);
  });

  it("does not expose Creator routes when the feature flag is off", async () => {
    process.env.SKILL_CREATOR_ENABLED = "false";

    await expect(NewPlatformSkillPage()).rejects.toThrow("NOT_FOUND");
    expect(mocks.workspaceProps).toHaveLength(0);
    expect(mocks.studioProps).toHaveLength(0);
    expect(mocks.loadCreatorAvailability).not.toHaveBeenCalled();
  });

  it("lets only the platform route edit the system workflow and pins the revision loaded at page start", async () => {
    mockLoadResolves(loadedFixture({ systemRole: "skill_creator_workflow" }));
    mocks.loadCreatorAvailability.mockImplementation((pinned?: string) => Promise.resolve({
      status: "available",
      workflowRevisionId: pinned ?? WORKFLOW_REVISION_ID,
    }));

    await render(await EditPlatformSkillPage({ params: Promise.resolve({ skillId: SKILL_ID }) }));

    expect(mocks.workspaceProps).toHaveLength(1);
    const props = last(mocks.workspaceProps);
    expect(mocks.loadCreatorAvailability).toHaveBeenCalledWith(ACTIVE_REVISION_ID, expect.any(String));
    expect(props.creatorAvailability).toEqual({
      status: "available",
      workflowRevisionId: ACTIVE_REVISION_ID,
    });
  });

  it("uses the current workflow revision for a regular platform edit target", async () => {
    mockLoadResolves(loadedFixture({ systemRole: null }));

    await render(await EditPlatformSkillPage({ params: Promise.resolve({ skillId: SKILL_ID }) }));

    expect(mocks.loadCreatorAvailability).toHaveBeenCalledWith(undefined, expect.any(String));
  });

  it("keeps the workspace route scoped to the institution so the platform system workflow is unreachable", async () => {
    const load = mockLoadResolves(loadedFixture({ systemRole: "skill_creator_workflow" }));

    await render(await EditWorkspaceSkillPage({
      params: Promise.resolve({ institutionSlug: SLUG, skillId: SKILL_ID }),
    }));

    expect(mocks.workspaceProps).toHaveLength(1);
    expect(mocks.loadCreatorAvailability).toHaveBeenCalledWith(undefined, expect.any(String));
    const loadInput = load.mock.calls[0]![0] as Record<string, unknown>;
    expect(loadInput.scope).toMatchObject({
      kind: "institution",
      institutionId: INSTITUTION_ID,
      institutionSlug: SLUG,
    });
  });

  it("renders notFound when the studio load fails on the platform edit page", async () => {
    mocks.createSkillRevisionService.mockReturnValue({
      load: vi.fn().mockRejectedValue(new Error("db unavailable")),
    } as never);

    await expect(EditPlatformSkillPage({ params: Promise.resolve({ skillId: SKILL_ID }) }))
      .rejects.toThrow("NOT_FOUND");
    expect(mocks.notFound).toHaveBeenCalled();
    expect(mocks.workspaceProps).toHaveLength(0);
    expect(mocks.studioProps).toHaveLength(0);
  });

  it("renders notFound when the studio load fails on the workspace edit page", async () => {
    mocks.createSkillRevisionService.mockReturnValue({
      load: vi.fn().mockRejectedValue(new Error("db unavailable")),
    } as never);

    await expect(EditWorkspaceSkillPage({
      params: Promise.resolve({ institutionSlug: SLUG, skillId: SKILL_ID }),
    })).rejects.toThrow("NOT_FOUND");
    expect(mocks.notFound).toHaveBeenCalled();
    expect(mocks.workspaceProps).toHaveLength(0);
    expect(mocks.studioProps).toHaveLength(0);
  });
});

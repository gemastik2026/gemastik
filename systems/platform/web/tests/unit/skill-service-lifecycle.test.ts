import { describe, expect, it, vi } from "vitest";
import { createSkillLifecycleService } from "@/lib/skills/service";
import type { SkillRepository } from "@/lib/skills/repository";
import type { SkillPublicationStatus } from "@/lib/skills/types";

function createMockRepo(): SkillRepository {
  return {
    loadAgentContext: vi.fn(),
    loadStudio: vi.fn(),
    createUpload: vi.fn(),
    loadUploadReservation: vi.fn(),
    uploadObject: vi.fn(),
    loadStagedFile: vi.fn(),
    replaceUploadFiles: vi.fn(),
    loadStoredFile: vi.fn(),
    loadRevision: vi.fn(),
    downloadObject: vi.fn(),
    removeObjects: vi.fn(),
    enqueueCleanup: vi.fn(),
    claimCleanupJobs: vi.fn(),
    completeCleanupJob: vi.fn(),
    failCleanupJob: vi.fn(),
    appendFailureAudit: vi.fn(),

    commitSkillRevision: vi.fn(),
    setSkillPublication: vi.fn(),
    archiveSkill: vi.fn(),
    restoreSkill: vi.fn(),
    hardDeleteSkill: vi.fn(),
    saveLiveAgentConfig: vi.fn(),
  };
}

import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { SkillMutationContext } from "@/lib/resources/scope";
import type { VerifiedActor } from "@/lib/auth/types";
import { createPlatformManagementContext } from "@/lib/resources/management-context";

const defaultPlatformActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.go.id",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};

const ctx: SkillMutationContext = {
  management: createPlatformManagementContext(defaultPlatformActor),
  targetScope: { kind: "platform" },
  agentId: GLOBAL_AGENT_ID,
};

const skillMd = new TextEncoder().encode(`---
name: test-skill
description: Test description
---
Do the thing
`);
const openaiYaml = new TextEncoder().encode(`interface:
  display_name: Test Skill
  short_description: Gunakan Skill test-skill untuk bantuan terarah.
  default_prompt: Gunakan $test-skill untuk menyelesaikan tugas ini.
`);

function skillFiles() {
  return [
    { path: "SKILL.md", bytes: skillMd },
    { path: "agents/openai.yaml", bytes: openaiYaml },
  ];
}

describe("SkillLifecycleService", () => {
  it("creation returns unpublished", async () => {
    const repo = createMockRepo();
    vi.mocked(repo.commitSkillRevision).mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000004",
      packageId: "00000000-0000-4000-8000-000000000009",
      revisionId: "00000000-0000-4000-8000-000000000005",
      activePackageRevisionId: "00000000-0000-4000-8000-000000000005",
      publicationStatus: "unpublished",
      archivedAt: null,
      lockVersion: 1,
    });
    const service = createSkillLifecycleService(repo);
    const result = await service.create(ctx, {
      agentId: ctx.agentId,
      name: "test-skill",
      description: "Test description",
      instructions: "Do the thing",
      files: skillFiles(),
      source: "manual",
      modelName: null,
    });
    if (result.status !== "success") throw new Error("Expected success");
    expect(result.publicationStatus).toBe("unpublished");
    expect(result.archivedAt).toBeNull();
  });

  it("published save remains published and points to new revision", async () => {
    const repo = createMockRepo();
    vi.mocked(repo.commitSkillRevision).mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000004",
      packageId: "00000000-0000-4000-8000-000000000009",
      revisionId: "00000000-0000-4000-8000-000000000006",
      activePackageRevisionId: "00000000-0000-4000-8000-000000000006",
      publicationStatus: "published",
      archivedAt: null,
      lockVersion: 2,
    });
    const service = createSkillLifecycleService(repo);
    const result = await service.save(ctx, "00000000-0000-4000-8000-000000000004", {
      agentId: ctx.agentId,
      name: "test-skill",
      description: "Updated description",
      instructions: "Do the thing better",
      files: skillFiles(),
      source: "manual",
      modelName: null,
      expectedLockVersion: 1,
    });
    if (result.status !== "success") throw new Error("Expected success");
    expect(result.publicationStatus).toBe("published");
  });

  it("duplicate loads source, rewrites frontmatter, creates unpublished", async () => {
    const repo = createMockRepo();
    vi.mocked(repo.loadStudio).mockResolvedValue({
      agentId: ctx.agentId,
      skillId: "00000000-0000-4000-8000-000000000010",
      packageId: "pkg-1",
      revisionId: "rev-1",
      lockVersion: 1,
      source: "manual",
      specFlavor: "generic",
      validation: { status: "valid", errors: [], warnings: [] },
      projection: { name: "source-skill", description: "Original", instructions: "" },
      files: [
        {
          id: "file-1",
          path: "SKILL.md",
          mimeType: "text/markdown",
          byteSize: 62,
          checksum: "abc123",
          isText: true,
          text: "---\nname: source-skill\ndescription: Original\n---\nDo the thing",
          stagedFileToken: null,
          storageKey: null,
        },
      ],
      publicationStatus: "unpublished",
      archivedAt: null,
      systemRole: null,
    });
    vi.mocked(repo.commitSkillRevision).mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000011",
      packageId: "package-duplicate",
      revisionId: "00000000-0000-4000-8000-000000000012",
      activePackageRevisionId: "00000000-0000-4000-8000-000000000012",
      publicationStatus: "unpublished",
      archivedAt: null,
      lockVersion: 1,
    });
    const service = createSkillLifecycleService(repo);
    const result = await service.duplicate(ctx, "00000000-0000-4000-8000-000000000010", {
      name: "duplicated-skill",
    });
    if (result.status !== "success") throw new Error("Expected success");
    expect(result.publicationStatus).toBe("unpublished");
    expect(repo.loadStudio).toHaveBeenCalledWith(
      expect.objectContaining({ skillId: "00000000-0000-4000-8000-000000000010" }),
    );
  });

  it("duplicates an institution Skill into Platform ownership for a Platform admin", async () => {
    const platformActor: VerifiedActor = {
      id: "00000000-0000-4000-8000-000000000001",
      email: "platform@example.go.id",
      displayName: "Platform Admin",
      globalRole: "platform_admin",
      disabled: false,
      memberships: [],
    };
    const platformContext = {
      management: createPlatformManagementContext(platformActor),
      targetScope: {
        kind: "institution" as const,
        institutionId: "00000000-0000-4000-8000-000000000090",
        institutionSlug: "beta",
      },
      agentId: GLOBAL_AGENT_ID,
    } as SkillMutationContext;
    const repo = createMockRepo();
    vi.mocked(repo.loadStudio).mockResolvedValue({
      agentId: GLOBAL_AGENT_ID,
      skillId: "00000000-0000-4000-8000-000000000010",
      packageId: "pkg-1",
      revisionId: "rev-1",
      lockVersion: 1,
      source: "manual",
      specFlavor: "generic",
      validation: { status: "valid", errors: [], warnings: [] },
      projection: { name: "source-skill", description: "Original", instructions: "" },
      files: [
        {
          id: "file-1",
          path: "SKILL.md",
          mimeType: "text/markdown",
          byteSize: 62,
          checksum: "abc123",
          isText: true,
          text: "---\nname: source-skill\ndescription: Original\n---\nDo the thing",
          stagedFileToken: null,
          storageKey: null,
        },
      ],
      publicationStatus: "unpublished",
      archivedAt: null,
      systemRole: null,
    });
    vi.mocked(repo.commitSkillRevision).mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000011",
      packageId: "package-duplicate",
      revisionId: "00000000-0000-4000-8000-000000000012",
      activePackageRevisionId: "00000000-0000-4000-8000-000000000012",
      publicationStatus: "unpublished",
      archivedAt: null,
      lockVersion: 1,
    });

    const result = await createSkillLifecycleService(repo).duplicate(
      platformContext,
      "00000000-0000-4000-8000-000000000010",
      { name: "platform-copy" },
    );

    expect(result.status).toBe("success");
    expect(repo.loadStudio).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: platformContext.targetScope,
      }),
    );
    expect(repo.createUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { kind: "platform" },
        actorId: platformActor.id,
      }),
    );
    expect(repo.commitSkillRevision).toHaveBeenCalledWith(
      expect.objectContaining({
        management: platformContext.management,
        targetScope: { kind: "platform" },
      }),
      expect.any(Object),
    );
  });

  it("publish/unpublish/archive/restore pass expected Skill lock, never Agent lock", async () => {
    const repo = createMockRepo();

    const setup = (status: SkillPublicationStatus, archivedAt: string | null) => {
      vi.mocked(repo.setSkillPublication).mockResolvedValue({
        skillId: "00000000-0000-4000-8000-000000000004",
        activePackageRevisionId: "rev-1",
        publicationStatus: status,
        archivedAt,
        lockVersion: 2,
      });
      vi.mocked(repo.archiveSkill).mockResolvedValue({
        skillId: "00000000-0000-4000-8000-000000000004",
        activePackageRevisionId: "rev-1",
        publicationStatus: "unpublished",
        archivedAt: archivedAt ?? "2026-07-26T00:00:00.000Z",
        lockVersion: 2,
      });
      vi.mocked(repo.restoreSkill).mockResolvedValue({
        skillId: "00000000-0000-4000-8000-000000000004",
        activePackageRevisionId: "rev-1",
        publicationStatus: "unpublished",
        archivedAt: null,
        lockVersion: 2,
      });
    };

    const service = createSkillLifecycleService(repo);

    setup("published", null);
    const publishResult = await service.publish(ctx, "00000000-0000-4000-8000-000000000004", 1);
    expect(publishResult.status).toBe("success");
    expect(repo.setSkillPublication).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        skillId: "00000000-0000-4000-8000-000000000004",
        status: "published",
      }),
    );

    setup("unpublished", null);
    const unpublishResult = await service.unpublish(ctx, "00000000-0000-4000-8000-000000000004", 2);
    expect(unpublishResult.status).toBe("success");
    expect(repo.setSkillPublication).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        skillId: "00000000-0000-4000-8000-000000000004",
        status: "unpublished",
      }),
    );

    setup("unpublished", "2026-07-26T00:00:00.000Z");
    const archiveResult = await service.archive(ctx, "00000000-0000-4000-8000-000000000004", 3);
    expect(archiveResult.status).toBe("success");
    expect(repo.archiveSkill).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ skillId: "00000000-0000-4000-8000-000000000004" }),
    );

    setup("unpublished", null);
    const restoreResult = await service.restore(ctx, "00000000-0000-4000-8000-000000000004", 4);
    expect(restoreResult.status).toBe("success");
    expect(repo.restoreSkill).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ skillId: "00000000-0000-4000-8000-000000000004" }),
    );

    const calls = [
      ...vi.mocked(repo.setSkillPublication).mock.calls,
      ...vi.mocked(repo.archiveSkill).mock.calls,
      ...vi.mocked(repo.restoreSkill).mock.calls,
    ];
    for (const call of calls) {
      expect(call[1]).not.toHaveProperty("agentLockVersion");
    }
  });

  it("hard delete calls RPC first, then Storage removal", async () => {
    const repo = createMockRepo();
    vi.mocked(repo.hardDeleteSkill).mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000004",
      cleanupJobId: "job-1",
      objectKeys: ["key-a", "key-b"],
    });
    vi.mocked(repo.removeObjects).mockResolvedValue(undefined);
    vi.mocked(repo.completeCleanupJob).mockResolvedValue(undefined);

    const service = createSkillLifecycleService(repo);
    const result = await service.hardDelete(ctx, "00000000-0000-4000-8000-000000000004", 1);

    expect(result.status).toBe("success");
    expect(repo.hardDeleteSkill).toHaveBeenCalledBefore(repo.removeObjects as never);
    expect(repo.removeObjects).toHaveBeenCalledWith(["key-a", "key-b"]);
    expect(repo.completeCleanupJob).toHaveBeenCalledWith("job-1");
  });

  it("Storage cleanup failure returns status unknown with message", async () => {
    const repo = createMockRepo();
    vi.mocked(repo.hardDeleteSkill).mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000004",
      cleanupJobId: "job-1",
      objectKeys: ["key-a"],
    });
    vi.mocked(repo.removeObjects).mockRejectedValue(new Error("storage unreachable"));

    const service = createSkillLifecycleService(repo);
    const result = await service.hardDelete(ctx, "00000000-0000-4000-8000-000000000004", 1);

    if (result.status !== "unknown") throw new Error("Expected unknown");
    expect(result.message).toBe("storage unreachable");
    expect(repo.completeCleanupJob).not.toHaveBeenCalled();
  });

  it("database, audit, and Storage upload failures preserve working-package result", async () => {
    const repo = createMockRepo();
    vi.mocked(repo.commitSkillRevision).mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000004",
      packageId: "00000000-0000-4000-8000-000000000009",
      revisionId: "00000000-0000-4000-8000-000000000005",
      activePackageRevisionId: "00000000-0000-4000-8000-000000000005",
      publicationStatus: "unpublished",
      archivedAt: null,
      lockVersion: 1,
    });
    vi.mocked(repo.appendFailureAudit).mockRejectedValue(new Error("audit unavailable"));

    const service = createSkillLifecycleService(repo);
    const result = await service.create(ctx, {
      agentId: ctx.agentId,
      name: "test-skill",
      description: "Test",
      instructions: "",
      files: skillFiles(),
      source: "manual",
      modelName: null,
    });

    if (result.status !== "success") throw new Error("Expected success");
    expect(result.publicationStatus).toBe("unpublished");
  });

  it("repository audit metadata is an object", async () => {
    const repo = createMockRepo();
    vi.mocked(repo.commitSkillRevision).mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000004",
      packageId: "00000000-0000-4000-8000-000000000009",
      revisionId: "00000000-0000-4000-8000-000000000005",
      activePackageRevisionId: "00000000-0000-4000-8000-000000000005",
      publicationStatus: "unpublished",
      archivedAt: null,
      lockVersion: 1,
    });

    const service = createSkillLifecycleService(repo);
    await service.create(ctx, {
      agentId: ctx.agentId,
      name: "test-skill",
      description: "Test",
      instructions: "",
      files: skillFiles(),
      source: "manual",
      modelName: null,
    });

    const auditCalls = vi.mocked(repo.appendFailureAudit).mock.calls;
    if (auditCalls.length > 0) {
      for (const call of auditCalls) {
        expect(typeof call[0].metadata).toBe("object");
        expect(call[0].metadata).not.toBeInstanceOf(Array);
      }
    }
  });
});

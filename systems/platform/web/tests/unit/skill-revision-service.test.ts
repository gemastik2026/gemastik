import { describe, expect, it, vi } from "vitest";
import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import { createSkillRevisionService } from "@/lib/skills/service";
import { type createAdminSupabase } from "@/lib/supabase/admin";
import { createSupabaseSkillRepository, type SkillRepository } from "@/lib/skills/repository";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { platformScope, type ResourceScope } from "@/lib/resources/scope";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { VerifiedActor } from "@/lib/auth/types";
import { createInstitutionManagementContext } from "@/lib/resources/management-context";
import type { ManagementActorContext } from "@/lib/resources/management-context";

function repository(): SkillRepository {
  return {
    loadAgentContext: vi.fn(),
    loadStudio: vi.fn(),
    createUpload: vi.fn().mockResolvedValue(undefined),
    loadUploadReservation: vi.fn(),
    uploadObject: vi.fn().mockResolvedValue(undefined),
    loadStagedFile: vi.fn(),
    replaceUploadFiles: vi.fn().mockResolvedValue([]),
    loadStoredFile: vi.fn(),
    loadRevision: vi.fn(),
    downloadObject: vi.fn(),
    removeObjects: vi.fn().mockResolvedValue(undefined),
    enqueueCleanup: vi.fn().mockResolvedValue(undefined),
    claimCleanupJobs: vi.fn(),
    completeCleanupJob: vi.fn(),
    failCleanupJob: vi.fn(),
    appendFailureAudit: vi.fn().mockResolvedValue(undefined),
    commitSkillRevision: vi.fn().mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000201",
      packageId: "00000000-0000-4000-8000-000000000202",
      revisionId: "00000000-0000-4000-8000-000000000203",
      lockVersion: 2,
    }),
    setSkillPublication: vi.fn(),
    archiveSkill: vi.fn(),
    restoreSkill: vi.fn(),
    hardDeleteSkill: vi.fn(),
    saveLiveAgentConfig: vi.fn(),
  };
}

const scope: Extract<ResourceScope, { kind: "institution" }> = {
  kind: "institution",
  institutionId: "00000000-0000-4000-8000-000000000002",
  institutionSlug: "test-institution",
};

const institutionActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.go.id",
  displayName: "Institution Admin",
  globalRole: null,
  disabled: false,
  memberships: [
    {
      institutionId: scope.institutionId,
      institutionSlug: scope.institutionSlug,
      institutionName: "Test Institution",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  ],
};

const managementContext: ManagementActorContext = createInstitutionManagementContext(
  {
    actor: institutionActor,
    membership: {
      institutionId: scope.institutionId,
      institutionSlug: scope.institutionSlug,
      institutionName: "Test Institution",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  },
  scope.institutionSlug,
);

const markdown = `---
name: layanan-ppid
description: Menjawab layanan PPID.
---
Gunakan sumber resmi.
`;

const openaiYaml = `interface:
  display_name: Layanan PPID
  short_description: Membantu menjawab layanan PPID secara terarah.
  default_prompt: Gunakan $layanan-ppid untuk menjawab permintaan layanan PPID.
`;

function validPackageFiles() {
  return [
    { path: "SKILL.md", bytes: Buffer.from(markdown) },
    { path: "agents/openai.yaml", bytes: Buffer.from(openaiYaml) },
  ];
}

describe("Skill revision service", () => {
  it("rejects non-global mutation targets before creating an upload", async () => {
    const repo = repository();
    const result = await createSkillRevisionService(repo).commit({
      management: managementContext,
      targetScope: scope,
      agentId: "00000000-0000-4000-8000-000000000003",
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "manual",
      modelName: null,
      files: validPackageFiles(),
    });

    expect(result).toMatchObject({ status: "validation", message: "Skill target tidak valid." });
    expect(repo.createUpload).not.toHaveBeenCalled();
  });

  it("commits through the canonical scoped repository adapter", async () => {
    const repo = repository();
    const service = createSkillRevisionService(repo);

    const result = await service.commit({
      management: managementContext,
      targetScope: scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "manual",
      modelName: null,
      files: validPackageFiles(),
    });

    expect(result.status).toBe("success");
    expect(repo.commitSkillRevision).toHaveBeenCalledWith(
      {
        management: managementContext,
        targetScope: scope,
        agentId: GLOBAL_AGENT_ID,
      },
      expect.objectContaining({ source: "manual", expectedLockVersion: 1 }),
    );
  });

  it("uploads immutable ID-based keys before committing metadata", async () => {
    const repo = repository();
    const service = createSkillRevisionService(repo);
    const result = await service.commit({
      management: managementContext,
      targetScope: scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "manual",
      modelName: null,
      files: validPackageFiles(),
    });
    expect(result.status).toBe("success");
    expect(repo.uploadObject).toHaveBeenCalledWith(
      expect.objectContaining({
        key: expect.stringMatching(/^[0-9a-f-]+\/[0-9a-f-]+\/[0-9a-f-]+\/[0-9a-f-]+$/),
      }),
    );
    expect(vi.mocked(repo.uploadObject).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(repo.commitSkillRevision).mock.invocationCallOrder[0],
    );
  });

  it("removes pre-commit objects after a non-conflict failure and preserves conflict uploads for retry", async () => {
    const failedRepo = repository();
    vi.mocked(failedRepo.commitSkillRevision).mockRejectedValueOnce(new Error("DATABASE_DOWN"));
    const service = createSkillRevisionService(failedRepo);
    await expect(
      service.commit({
        management: managementContext,
        targetScope: scope,
        agentId: GLOBAL_AGENT_ID,
        skillId: null,
        packageId: null,
        expectedLockVersion: 1,
        source: "manual",
        modelName: null,
        files: validPackageFiles(),
      }),
    ).resolves.toMatchObject({ status: "unavailable" });
    expect(failedRepo.removeObjects).toHaveBeenCalled();
    expect(failedRepo.appendFailureAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        result: "failure",
      }),
    );
  });

  it("verifies stored bytes before returning them", async () => {
    const repo = repository();
    vi.mocked(repo.loadStoredFile).mockResolvedValue({
      storageKey: "internal",
      checksum: "0".repeat(64),
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: 10,
    });
    vi.mocked(repo.downloadObject).mockResolvedValue(Buffer.from("tampered"));
    const service = createSkillRevisionService(repo);
    await expect(
      service.readFile({
        scope,
        agentId: GLOBAL_AGENT_ID,
        skillId: "00000000-0000-4000-8000-000000000004",
        fileId: "00000000-0000-4000-8000-000000000005",
      }),
    ).rejects.toThrow("Checksum file tersimpan tidak cocok.");
  });

  it("passes the locked Gemma identity to committed AI revision metadata", async () => {
    const repo = repository();
    const service = createSkillRevisionService(repo);

    await service.commit({
      management: managementContext,
      targetScope: scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "ai",
      modelName: GENERATION_MODEL,
      files: validPackageFiles(),
    });

    expect(repo.commitSkillRevision).toHaveBeenCalledWith(
      expect.objectContaining({ management: managementContext, targetScope: scope }),
      expect.objectContaining({ source: "ai", modelName: GENERATION_MODEL }),
    );
  });

  it("returns a validation result when checkpoint bytes are not a valid Skill package", async () => {
    const repo = repository();
    const result = await createSkillRevisionService(repo).commit({
      management: managementContext,
      targetScope: scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "ai",
      modelName: GENERATION_MODEL,
      files: [{ path: "notes.txt", bytes: Buffer.from("not a package") }],
    });

    expect(result).toMatchObject({
      status: "validation",
      validation: { status: "invalid" },
    });
    expect(repo.createUpload).not.toHaveBeenCalled();
  });

  it("maps malformed SKILL.md frontmatter to validation instead of throwing", async () => {
    const repo = repository();
    const result = await createSkillRevisionService(repo).commit({
      management: managementContext,
      targetScope: scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "ai",
      modelName: GENERATION_MODEL,
      files: [{ path: "SKILL.md", bytes: Buffer.from("not markdown") }],
    });

    expect(result).toMatchObject({ status: "validation", validation: { status: "invalid" } });
  });

  it("opens a stored legacy skill as a canonical editable SKILL.md", async () => {
    const repo = repository();
    vi.mocked(repo.loadStudio).mockResolvedValue({
      agentId: GLOBAL_AGENT_ID,
      skillId: "00000000-0000-4000-8000-000000000004",
      packageId: null,
      revisionId: null,
      lockVersion: 5,
      source: "manual",
      specFlavor: "generic",
      validation: { status: "valid", errors: [], warnings: [] },
      projection: {
        name: "Layanan PPID",
        description: "",
        instructions: "",
      },
      files: [],
      publicationStatus: "unpublished",
      archivedAt: null,
      systemRole: null,
    });

    const state = await createSkillRevisionService(repo).load({
      scope,
      agentId: GLOBAL_AGENT_ID,
      skillId: "00000000-0000-4000-8000-000000000004",
    });

    expect(state).toMatchObject({
      mode: "create",
      skillId: "00000000-0000-4000-8000-000000000004",
      packageId: null,
      packageRevisionId: null,
      activePath: "SKILL.md",
    });
    expect(projectSkillMarkdown(state.files[0].text!)).toEqual({
      name: "layanan-ppid",
      description: "Jelaskan kapan Skill ini harus digunakan.",
      instructions: "",
    });
  });
});

type TableRow = Record<string, unknown>;

class FakeQuery {
  private filters: Array<{ column: string; op: "eq" | "is"; value: unknown }> = [];
  private single = false;
  constructor(private rows: TableRow[]) {}

  eq(column: string, value: unknown) {
    this.filters.push({ column, op: "eq", value });
    return this;
  }

  is(column: string, value: unknown) {
    this.filters.push({ column, op: "is", value });
    return this;
  }

  order() {
    return this;
  }

  select() {
    return this;
  }

  maybeSingle() {
    this.single = true;
    return this;
  }

  private result() {
    const matched = this.rows.filter((row) =>
      this.filters.every(({ column, op, value }) =>
        op === "eq" ? row[column] === value : row[column] == null,
      ),
    );
    return { data: this.single ? (matched[0] ?? null) : matched, error: null };
  }

  then<T>(resolve: (value: unknown) => T, reject?: (reason?: unknown) => T) {
    return Promise.resolve(this.result()).then(resolve, reject);
  }
}

function repositoryWithClient(
  tables: Partial<Record<"skills" | "skill_package_revisions" | "skill_package_files", TableRow[]>>,
): SkillRepository {
  const client = {
    from: (table: string) => new FakeQuery((tables as Record<string, TableRow[]>)[table] ?? []),
    storage: {
      from: () => ({
        download: vi.fn(async (_key: string) => {
          throw new Error("STORAGE_SHOULD_NOT_BE_REACHED");
        }),
      }),
    },
    rpc: vi.fn(),
  };
  return createSupabaseSkillRepository(client as unknown as ReturnType<typeof createAdminSupabase>);
}

describe("inline skill object locators", () => {
  it("decodes a checksummed inline+base64 stored file", async () => {
    const text = "---\nname: workflow\ndescription: Workflow.\n---\nBody\n";
    const bytes = new TextEncoder().encode(text);
    const key = `inline+base64:${Buffer.from(bytes).toString("base64")}`;
    const repository = repositoryWithClient({});
    const decoded = await repository.downloadObject(key);
    expect(decoded).toBeInstanceOf(Uint8Array);
    expect([...decoded]).toEqual([...bytes]);
  });

  it("rejects malformed and oversized inline locators", async () => {
    const repository = repositoryWithClient({});
    await expect(repository.downloadObject("inline+base64:not base64")).rejects.toThrow(
      "INLINE_SKILL_OBJECT_INVALID",
    );
    const oversized = Buffer.alloc(70 * 1024).toString("base64");
    await expect(repository.downloadObject(`inline+base64:${oversized}`)).rejects.toThrow(
      "INLINE_SKILL_OBJECT_TOO_LARGE",
    );
  });
});

describe("pinned revision loads", () => {
  it("loads a pinned revision that differs from the active pointer", async () => {
    const agentId = "00000000-0000-4000-8000-000000000001";
    const skillId = "00000000-0000-4000-8000-0000000000c1";
    const packageId = "00000000-0000-4000-8000-0000000000c2";
    const fileId = "00000000-0000-4000-8000-0000000000c4";
    const oldText = "---\nname: workflow\ndescription: Workflow.\n---\nBody\n";
    const oldBytes = new TextEncoder().encode(oldText);
    const oldKey = `inline+base64:${Buffer.from(oldBytes).toString("base64")}`;
    const oldChecksum = sha256(oldBytes);
    const oldRoot = rootChecksum([
      { path: "SKILL.md", checksum: oldChecksum, byteSize: oldBytes.byteLength },
    ]);

    const repository = repositoryWithClient({
      skills: [
        {
          id: skillId,
          agent_id: agentId,
          owner_scope: "platform",
          institution_id: null,
          package_id: packageId,
          package_revision_id: "revision-new",
          publication_status: "published",
          archived_at: null,
        },
      ],
      skill_package_revisions: [
        {
          id: "revision-old",
          package_id: packageId,
          institution_id: null,
          source: "migration",
          spec_flavor: "generic",
          validation_status: "valid",
          warnings: [],
          root_checksum: oldRoot,
        },
        {
          id: "revision-new",
          package_id: packageId,
          institution_id: null,
          source: "migration",
          spec_flavor: "generic",
          validation_status: "valid",
          warnings: [],
          root_checksum: "f".repeat(64),
        },
      ],
      skill_package_files: [
        {
          id: fileId,
          revision_id: "revision-old",
          institution_id: null,
          path: "SKILL.md",
          storage_key: oldKey,
          mime_type: "text/markdown",
          byte_size: oldBytes.byteLength,
          checksum: oldChecksum,
          is_text: true,
        },
      ],
    });

    const loaded = await repository.loadRevision({
      scope: platformScope(),
      agentId,
      skillId,
      revisionId: "revision-old",
    });

    expect(loaded).not.toBeNull();
    expect(loaded!.revisionId).toBe("revision-old");
    expect(loaded!.rootChecksum).toBe(oldRoot);
    expect(loaded!.files).toHaveLength(1);
    expect(loaded!.files[0]).toMatchObject({
      id: fileId,
      path: "SKILL.md",
      storageKey: oldKey,
      checksum: oldChecksum,
      text: oldText,
    });
  });
});

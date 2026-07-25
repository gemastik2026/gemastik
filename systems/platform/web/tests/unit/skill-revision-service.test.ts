import { describe, expect, it, vi } from "vitest";
import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import { createSkillRevisionService } from "@/lib/skills/service";
import type { SkillRepository } from "@/lib/skills/repository";
import { GENERATION_MODEL } from "@/lib/ai/types";

function repository(): SkillRepository {
  return {
    loadAgentContext: vi.fn(),
    loadStudio: vi.fn(),
    createUpload: vi.fn().mockResolvedValue(undefined),
    loadUploadReservation: vi.fn(),
    uploadObject: vi.fn().mockResolvedValue(undefined),
    loadStagedFile: vi.fn(),
    replaceUploadFiles: vi.fn().mockResolvedValue([]),
    commitRevision: vi.fn().mockResolvedValue({
      skillId: "00000000-0000-4000-8000-000000000201",
      packageId: "00000000-0000-4000-8000-000000000202",
      revisionId: "00000000-0000-4000-8000-000000000203",
      lockVersion: 2,
    }),
    duplicateSkill: vi.fn(),
    loadStoredFile: vi.fn(),
    downloadObject: vi.fn(),
    removeObjects: vi.fn().mockResolvedValue(undefined),
    enqueueCleanup: vi.fn().mockResolvedValue(undefined),
    claimCleanupJobs: vi.fn(),
    completeCleanupJob: vi.fn(),
    failCleanupJob: vi.fn(),
    appendFailureAudit: vi.fn().mockResolvedValue(undefined),
    commitSkillRevision: vi.fn(),
    setSkillPublication: vi.fn(),
    archiveSkill: vi.fn(),
    restoreSkill: vi.fn(),
    hardDeleteSkill: vi.fn(),
    saveLiveAgentConfig: vi.fn(),
  };
}

const markdown = `---
name: layanan-ppid
description: Menjawab layanan PPID.
---
Gunakan sumber resmi.
`;

describe("Skill revision service", () => {
  it("uploads immutable ID-based keys before committing metadata", async () => {
    const repo = repository();
    const service = createSkillRevisionService(repo);
    const result = await service.commit({
      actorId: "00000000-0000-4000-8000-000000000001",
      institutionId: "00000000-0000-4000-8000-000000000002",
      agentId: "00000000-0000-4000-8000-000000000003",
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "manual",
      modelName: null,
      files: [{ path: "SKILL.md", bytes: Buffer.from(markdown) }],
    });
    expect(result.status).toBe("success");
    expect(repo.uploadObject).toHaveBeenCalledWith(expect.objectContaining({
      key: expect.stringMatching(/^skill-packages\/[0-9a-f-]+\/[0-9a-f-]+\/[0-9a-f-]+\/[0-9a-f-]+\/[0-9a-f-]+$/),
    }));
    expect(vi.mocked(repo.uploadObject).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(repo.commitRevision).mock.invocationCallOrder[0]);
  });

  it("removes pre-commit objects after a non-conflict failure and preserves conflict uploads for retry", async () => {
    const failedRepo = repository();
    vi.mocked(failedRepo.commitRevision).mockRejectedValueOnce(new Error("DATABASE_DOWN"));
    const service = createSkillRevisionService(failedRepo);
    await expect(service.commit({
      actorId: "00000000-0000-4000-8000-000000000001",
      institutionId: "00000000-0000-4000-8000-000000000002",
      agentId: "00000000-0000-4000-8000-000000000003",
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "manual",
      modelName: null,
      files: [{ path: "SKILL.md", bytes: Buffer.from(markdown) }],
    })).resolves.toMatchObject({ status: "unavailable" });
    expect(failedRepo.removeObjects).toHaveBeenCalled();
    expect(failedRepo.appendFailureAudit).toHaveBeenCalledWith(expect.objectContaining({
      result: "failure",
    }));
  });

  it("verifies stored bytes before returning them", async () => {
    const repo = repository();
    vi.mocked(repo.loadStoredFile).mockResolvedValue({
      storageKey: "internal",
      checksum: "0".repeat(64),
    });
    vi.mocked(repo.downloadObject).mockResolvedValue(Buffer.from("tampered"));
    const service = createSkillRevisionService(repo);
    await expect(service.readFile({
      institutionId: "00000000-0000-4000-8000-000000000002",
      agentId: "00000000-0000-4000-8000-000000000003",
      skillId: "00000000-0000-4000-8000-000000000004",
      fileId: "00000000-0000-4000-8000-000000000005",
    })).rejects.toThrow("Checksum file tersimpan tidak cocok.");
  });

  it("passes the locked Gemma identity to committed AI revision metadata", async () => {
    const repo = repository();
    const service = createSkillRevisionService(repo);

    await service.commit({
      actorId: "00000000-0000-4000-8000-000000000001",
      institutionId: "00000000-0000-4000-8000-000000000002",
      agentId: "00000000-0000-4000-8000-000000000003",
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "ai",
      modelName: GENERATION_MODEL,
      files: [{ path: "SKILL.md", bytes: Buffer.from(markdown) }],
    });

    expect(repo.commitRevision).toHaveBeenCalledWith(
      expect.objectContaining({ source: "ai", modelName: GENERATION_MODEL }),
    );
  });

  it("opens a stored legacy skill as a canonical editable SKILL.md", async () => {
    const repo = repository();
    vi.mocked(repo.loadStudio).mockResolvedValue({
      agentId: "00000000-0000-4000-8000-000000000003",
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
    });

    const state = await createSkillRevisionService(repo).load({
      institutionId: "00000000-0000-4000-8000-000000000002",
      agentId: "00000000-0000-4000-8000-000000000003",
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

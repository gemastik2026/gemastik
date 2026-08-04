import { describe, expect, it, vi } from "vitest";
import { institutionScope, platformScope } from "@/lib/resources/scope";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: mocks.from }),
}));

import {
  createSupabaseSkillRepository,
  applyInstitutionScope,
  parseSkillMutationReceipt,
} from "@/lib/skills/repository";

describe("SkillRepository.appendFailureAudit", () => {
  it("stores ownership in metadata instead of a missing audit_events column", async () => {
    mocks.insert.mockResolvedValue({ error: null });
    mocks.from.mockReturnValue({ insert: mocks.insert });
    const repository = createSupabaseSkillRepository();

    await repository.appendFailureAudit({
      scope: institutionScope({
        institutionId: "00000000-0000-4000-8000-000000000701",
        institutionSlug: "ppid",
      }),
      actorId: "00000000-0000-4000-8000-000000000702",
      action: "skill.commit_failed",
      objectId: "00000000-0000-4000-8000-000000000703",
      result: "failure",
      metadata: { phase: "upload" },
    });

    expect(mocks.from).toHaveBeenCalledWith("audit_events");
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({
      institution_id: "00000000-0000-4000-8000-000000000701",
      metadata: { phase: "upload", owner_scope: "institution" },
    }));
    expect(mocks.insert.mock.calls[0]?.[0]).not.toHaveProperty("owner_scope");
  });

  it("accepts the legacy lifecycle receipt returned by the linked PPID database", () => {
    expect(parseSkillMutationReceipt({
      skill_id: "00000000-0000-4000-8000-000000000703",
      revision_id: "00000000-0000-4000-8000-000000000704",
      publication_status: "unpublished",
      lock_version: 1,
    })).toMatchObject({
      skillId: "00000000-0000-4000-8000-000000000703",
      activePackageRevisionId: "00000000-0000-4000-8000-000000000704",
      publicationStatus: "unpublished",
      lockVersion: 1,
    });
  });

  it("scopes package tables by institution without requiring an owner_scope column", () => {
    const query = { eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis() };
    const result = applyInstitutionScope(query, institutionScope({
      institutionId: "00000000-0000-4000-8000-000000000701",
      institutionSlug: "ppid",
    }));

    expect(result).toBe(query);
    expect(query.eq).toHaveBeenCalledWith("institution_id", "00000000-0000-4000-8000-000000000701");
    expect(query.eq).not.toHaveBeenCalledWith("owner_scope", "institution");
  });

  it("uses only the scoped commit RPC parameters accepted by the current schema", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        skill_id: "00000000-0000-4000-8000-000000000703",
        package_id: "00000000-0000-4000-8000-000000000705",
        package_revision_id: "00000000-0000-4000-8000-000000000704",
        active_package_revision_id: "00000000-0000-4000-8000-000000000704",
        publication_status: "unpublished",
        lock_version: 1,
      },
      error: null,
    });
    const repository = createSupabaseSkillRepository({ rpc } as never);
    await repository.replaceUploadFiles("upload-id", [{
      id: "file-id",
      path: "SKILL.md",
      storageKey: "8daa0c01-21bd-453f-bb06-431fd92021b7/skill/revision/checksum",
      mimeType: "text/markdown",
      byteSize: 1,
      checksum: "a".repeat(64),
      isText: true,
    }]);

    await repository.commitSkillRevision({
      actorId: "00000000-0000-4000-8000-000000000702",
      scope: institutionScope({
        institutionId: "8daa0c01-21bd-453f-bb06-431fd92021b7",
        institutionSlug: "ppid",
      }),
      agentId: GLOBAL_AGENT_ID,
    }, {
      skillId: "00000000-0000-4000-8000-000000000703",
      packageId: "00000000-0000-4000-8000-000000000705",
      revisionId: "00000000-0000-4000-8000-000000000704",
      uploadId: "upload-id",
      expectedLockVersion: 0,
      source: "migration",
      rootChecksum: "a".repeat(64),
      specFlavor: "generic",
      validation: { status: "valid", errors: [], warnings: [] },
      modelName: null,
      projection: { name: "ppid-test", description: "Test", instructions: "Test" },
    });

    expect(rpc).toHaveBeenCalledWith("commit_skill_revision", expect.objectContaining({
      p_owner_scope: "institution",
      p_institution_id: "8daa0c01-21bd-453f-bb06-431fd92021b7",
    }));
    expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_package_id");
  });

  it("sends null institution_id for platform-scoped commits", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        skill_id: "00000000-0000-4000-8000-000000000703",
        package_id: "00000000-0000-4000-8000-000000000705",
        package_revision_id: "00000000-0000-4000-8000-000000000704",
        active_package_revision_id: "00000000-0000-4000-8000-000000000704",
        publication_status: "unpublished",
        lock_version: 1,
      },
      error: null,
    });
    const repository = createSupabaseSkillRepository({ rpc } as never);
    await repository.replaceUploadFiles("upload-id", [{
      id: "file-id",
      path: "SKILL.md",
      storageKey: "platform/skill/revision/checksum",
      mimeType: "text/markdown",
      byteSize: 1,
      checksum: "a".repeat(64),
      isText: true,
    }]);

    const receipt = await repository.commitSkillRevision({
      actorId: "00000000-0000-4000-8000-000000000702",
      scope: platformScope(),
      agentId: GLOBAL_AGENT_ID,
    }, {
      skillId: "00000000-0000-4000-8000-000000000703",
      packageId: "00000000-0000-4000-8000-000000000705",
      revisionId: "00000000-0000-4000-8000-000000000704",
      uploadId: "upload-id",
      expectedLockVersion: 0,
      source: "migration",
      rootChecksum: "a".repeat(64),
      specFlavor: "generic",
      validation: { status: "valid", errors: [], warnings: [] },
      modelName: null,
      projection: { name: "platform-test", description: "Test", instructions: "Test" },
    });

    expect(rpc).toHaveBeenCalledWith("commit_skill_revision", expect.objectContaining({
      p_owner_scope: "platform",
      p_institution_id: null,
    }));
    expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_package_id");
    expect(receipt).toMatchObject({
      skillId: "00000000-0000-4000-8000-000000000703",
      packageId: "00000000-0000-4000-8000-000000000705",
      revisionId: "00000000-0000-4000-8000-000000000704",
      lockVersion: 1,
    });
  });
});

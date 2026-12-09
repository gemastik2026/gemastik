import { beforeEach, describe, expect, it, vi } from "vitest";
import { institutionScope } from "@/lib/resources/scope";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: mocks.from }),
}));

import { createSupabaseSkillRepository } from "@/lib/skills/repository";

const INSTITUTION_ID = "00000000-0000-4000-8000-000000000701";
const AGENT_ID = GLOBAL_AGENT_ID;
const SKILL_ID = "00000000-0000-4000-8000-000000000702";
const PACKAGE_ID = "00000000-0000-4000-8000-000000000703";
const FILE_ID = "00000000-0000-4000-8000-000000000704";
const REVISION_ID = "00000000-0000-4000-8000-000000000705";

type QueryChain = {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  is: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
};

function buildChain(maybeSingleResult: unknown): QueryChain {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: maybeSingleResult, error: null }),
  };
}

function scopeTables(chains: Record<string, QueryChain>) {
  mocks.from.mockImplementation((table: string) => chains[table] ?? buildChain(null));
}

const storedFileRow = {
  revision_id: REVISION_ID,
  storage_key: "platform/skill/revision/checksum",
  checksum: "c".repeat(64),
  path: "assets/data.bin",
  mime_type: "application/octet-stream",
  byte_size: 11,
};

describe("SkillRepository.loadStoredFile", () => {
  beforeEach(() => {
    mocks.from.mockReset();
  });

  it("filters the skill row by id, agent, and owner/institution scope", async () => {
    const skills = buildChain({ id: SKILL_ID, package_id: PACKAGE_ID });
    scopeTables({ skills });
    const repository = createSupabaseSkillRepository();

    await repository.loadStoredFile({
      scope: institutionScope({ institutionId: INSTITUTION_ID, institutionSlug: "ppid" }),
      agentId: AGENT_ID,
      skillId: SKILL_ID,
      fileId: FILE_ID,
    });

    expect(mocks.from).toHaveBeenCalledWith("skills");
    expect(skills.select).toHaveBeenCalledWith("id, package_id");
    expect(skills.eq).toHaveBeenCalledWith("id", SKILL_ID);
    expect(skills.eq).toHaveBeenCalledWith("agent_id", AGENT_ID);
    expect(skills.eq).toHaveBeenCalledWith("owner_scope", "institution");
    expect(skills.eq).toHaveBeenCalledWith("institution_id", INSTITUTION_ID);
  });

  it("filters the stored file row by id and institution scope", async () => {
    const skills = buildChain({ id: SKILL_ID, package_id: PACKAGE_ID });
    const files = buildChain(storedFileRow);
    const revisions = buildChain({ id: REVISION_ID });
    scopeTables({ skills, skill_package_files: files, skill_package_revisions: revisions });
    const repository = createSupabaseSkillRepository();

    const result = await repository.loadStoredFile({
      scope: institutionScope({ institutionId: INSTITUTION_ID, institutionSlug: "ppid" }),
      agentId: AGENT_ID,
      skillId: SKILL_ID,
      fileId: FILE_ID,
    });

    expect(mocks.from).toHaveBeenCalledWith("skill_package_files");
    expect(files.select).toHaveBeenCalledWith(
      "revision_id, storage_key, checksum, path, mime_type, byte_size",
    );
    expect(files.eq).toHaveBeenCalledWith("id", FILE_ID);
    expect(files.eq).toHaveBeenCalledWith("institution_id", INSTITUTION_ID);
    expect(result).toEqual({
      storageKey: storedFileRow.storage_key,
      checksum: storedFileRow.checksum,
      path: storedFileRow.path,
      mimeType: storedFileRow.mime_type,
      byteSize: storedFileRow.byte_size,
    });
  });

  it("returns null when the file revision belongs to a different package", async () => {
    const skills = buildChain({ id: SKILL_ID, package_id: PACKAGE_ID });
    const files = buildChain(storedFileRow);
    const revisions = buildChain(null);
    scopeTables({ skills, skill_package_files: files, skill_package_revisions: revisions });
    const repository = createSupabaseSkillRepository();

    const result = await repository.loadStoredFile({
      scope: institutionScope({ institutionId: INSTITUTION_ID, institutionSlug: "ppid" }),
      agentId: AGENT_ID,
      skillId: SKILL_ID,
      fileId: FILE_ID,
    });

    expect(mocks.from).toHaveBeenCalledWith("skill_package_revisions");
    expect(revisions.eq).toHaveBeenCalledWith("id", REVISION_ID);
    expect(revisions.eq).toHaveBeenCalledWith("package_id", PACKAGE_ID);
    expect(result).toBeNull();
  });

  it("returns null for a fileId that does not resolve in the caller's institution", async () => {
    const skills = buildChain({ id: SKILL_ID, package_id: PACKAGE_ID });
    scopeTables({ skills });
    const repository = createSupabaseSkillRepository();

    const result = await repository.loadStoredFile({
      scope: institutionScope({ institutionId: INSTITUTION_ID, institutionSlug: "ppid" }),
      agentId: AGENT_ID,
      skillId: SKILL_ID,
      fileId: FILE_ID,
    });

    expect(mocks.from).toHaveBeenCalledWith("skill_package_files");
    expect(result).toBeNull();
  });

  it("scopes platform reads to a null institution_id", async () => {
    const skills = buildChain({ id: SKILL_ID, package_id: PACKAGE_ID });
    const files = buildChain(storedFileRow);
    const revisions = buildChain({ id: REVISION_ID });
    scopeTables({ skills, skill_package_files: files, skill_package_revisions: revisions });
    const repository = createSupabaseSkillRepository();

    const result = await repository.loadStoredFile({
      scope: { kind: "platform" },
      agentId: AGENT_ID,
      skillId: SKILL_ID,
      fileId: FILE_ID,
    });

    expect(skills.eq).toHaveBeenCalledWith("owner_scope", "platform");
    expect(skills.is).toHaveBeenCalledWith("institution_id", null);
    expect(files.is).toHaveBeenCalledWith("institution_id", null);
    expect(result).toEqual({
      storageKey: storedFileRow.storage_key,
      checksum: storedFileRow.checksum,
      path: storedFileRow.path,
      mimeType: storedFileRow.mime_type,
      byteSize: storedFileRow.byte_size,
    });
  });
});

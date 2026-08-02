import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Json } from "@/lib/supabase/database.types";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { insertInstitutionWithDefaultAgent } from "../helpers/workspace-agent";
import {
  createCreatorBootstrapRepository,
  loadCurrentCreatorWorkflow,
  loadPinnedCreatorWorkflow,
} from "@/lib/skill-creator/workflow";

// NOTE: Requires the new RPCs applied: commit_skill_revision, set_skill_publication,
// archive_skill, restore_skill, hard_delete_skill, save_live_agent_config

const suite = integrationEnabled ? describe : describe.skip;
const password = "Only-for-confirmed-development-42!";
const suffix = crypto.randomUUID();
const emailPlatform = `rev-platform-${suffix}@example.invalid`;
const emailAdmin = `rev-admin-${suffix}@example.invalid`;

suite("skill package revision lifecycle", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  let institutionId = "";
  let adminId = "";
  let agentId = "";
  let skillId = "";
  let uploadId = "";

  beforeAll(async () => {
    for (const email of [emailPlatform, emailAdmin]) {
      const { data, error } = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    const platformId = userIds[0];
    adminId = userIds[1];

    const { error: profileError } = await admin!.from("profiles").upsert([
      { id: platformId, email: emailPlatform, global_role: "platform_admin" },
      { id: adminId, email: emailAdmin },
    ]);
    if (profileError) throw profileError;

    const tenant = await insertInstitutionWithDefaultAgent(admin!, {
      name: `Revision Tenant ${suffix}`,
      slug: `rev-${suffix}`,
      createdBy: platformId,
      agentName: "Revision Agent",
    });
    institutionId = tenant.institutionId;
    agentId = tenant.agentId;

    const { error: membershipError } = await admin!.from("institution_members").insert([
      { institution_id: institutionId, user_id: adminId, role: "institution_admin", status: "active" },
    ]);
    if (membershipError) throw membershipError;

    skillId = crypto.randomUUID();
    uploadId = crypto.randomUUID();

    await admin!.from("skills").insert({
      id: skillId, institution_id: institutionId, agent_id: agentId,
      name: "revisi-test", description: "test", instructions: "",
    });

    await admin!.from("skill_package_uploads").insert({
      id: uploadId, institution_id: institutionId, agent_id: agentId, skill_id: skillId,
      actor_id: adminId, expires_at: new Date(Date.now() + 3600000).toISOString(),
    });

    await admin!.from("skill_package_upload_files").insert([
      { upload_id: uploadId, path: "SKILL.md", storage_key: `${institutionId}/${uploadId}/SKILL.md`, mime_type: "text/markdown", byte_size: 50, checksum: "abc123", is_text: true },
      { upload_id: uploadId, path: "instructions.md", storage_key: `${institutionId}/${uploadId}/instructions.md`, mime_type: "text/markdown", byte_size: 100, checksum: "def456", is_text: true },
    ]);
  });

  it("forces the exec_shell Creator revision while retaining a pinned historical revision", async () => {
    const repository = createCreatorBootstrapRepository();
    const current = await loadCurrentCreatorWorkflow(repository);
    expect(current.revisionId).toBe("00000000-0000-4000-8000-0000000000c5");
    expect(current.instructions).toContain("exec_shell");

    const { data: revisions, error } = await admin!.from("skill_package_revisions")
      .select("id")
      .eq("package_id", "00000000-0000-4000-8000-0000000000c2")
      .order("created_at", { ascending: true });
    expect(error).toBeNull();
    expect(revisions!.map((revision) => revision.id)).toContain("00000000-0000-4000-8000-0000000000c3");
    expect(revisions!.map((revision) => revision.id)).toContain(current.revisionId);

    const historicalId = revisions!.find((revision) => revision.id !== current.revisionId)?.id;
    expect(historicalId).toBeTruthy();
    const pinned = await loadPinnedCreatorWorkflow(repository, historicalId!);
    expect(pinned.revisionId).toBe(historicalId);
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from("skill_package_files").delete().in("revision_id", [crypto.randomUUID()]);
    await admin.from("skill_package_revisions").delete().in("package_id", [crypto.randomUUID()]);
    await admin.from("skill_packages").delete().eq("institution_id", institutionId);
    await admin.from("skill_package_uploads").delete().eq("institution_id", institutionId);
    await admin.from("audit_events").delete().eq("institution_id", institutionId);
    await admin.from("institutions").delete().eq("id", institutionId);
    for (const userId of userIds) await admin.auth.admin.deleteUser(userId);
  });

  it("commits a package revision atomically and returns IDs", async () => {
    const { data: result, error: commitError } = await admin!.rpc("commit_skill_package_revision", {
      actor_id: adminId,
      target_institution_id: institutionId,
      expected_lock_version: 1,
      target_agent_id: agentId,
      upload_id: uploadId,
      skill_name: "revisi-dari-paket",
    }).retry(false);
    expect(commitError).toBeNull();
    expect(result).not.toBeNull();
    expect(result!.length).toBeGreaterThan(0);
    const row = result![0] as { skill_id: string; package_id: string; revision_id: string; lock_version: number };
    expect(row.skill_id).toBe(skillId);
    expect(row.package_id).toBeTruthy();
    expect(row.revision_id).toBeTruthy();
    expect(row.lock_version).toBe(2);

    const { data: skill, error: skillError } = await admin!.from("skills").select("package_id,package_revision_id,package_root_checksum").eq("id", skillId).single();
    expect(skillError).toBeNull();
    expect(skill!.package_id).toBe(row.package_id);
    expect(skill!.package_revision_id).toBe(row.revision_id);
    expect(skill!.package_root_checksum).toBe("abc123");

    const { data: pkg, error: pkgError } = await admin!.from("skill_packages").select("active_revision_id").eq("id", row.package_id).single();
    expect(pkgError).toBeNull();
    expect(pkg!.active_revision_id).toBe(row.revision_id);

    const { data: files, error: filesError } = await admin!.from("skill_package_files").select("path,mime_type,byte_size,is_text").eq("revision_id", row.revision_id).order("path");
    expect(filesError).toBeNull();
    expect(files).toEqual([
      { path: "SKILL.md", mime_type: "text/markdown", byte_size: 50, is_text: true },
      { path: "instructions.md", mime_type: "text/markdown", byte_size: 100, is_text: true },
    ]);

    const { data: leftoverUpload, error: leftoverError } = await admin!.from("skill_package_uploads").select("id").eq("id", uploadId).maybeSingle();
    expect(leftoverError).toBeNull();
    expect(leftoverUpload).toBeNull();

    const { data: leftoverFiles, error: leftoverFilesError } = await admin!.from("skill_package_upload_files").select("id").eq("upload_id", uploadId);
    expect(leftoverFilesError).toBeNull();
    expect(leftoverFiles).toEqual([]);
  });

  it("rejects commit with wrong lock version", async () => {
    const freshUploadId = crypto.randomUUID();
    await admin!.from("skill_package_uploads").insert({
      id: freshUploadId, institution_id: institutionId, agent_id: agentId, skill_id: skillId,
      actor_id: adminId, expires_at: new Date(Date.now() + 3600000).toISOString(),
    });
    await admin!.from("skill_package_upload_files").insert({
      upload_id: freshUploadId, path: "SKILL.md", storage_key: "test/SKILL.md", mime_type: "text/markdown", byte_size: 10, checksum: "xyz", is_text: true,
    });
    const { error: staleError } = await admin!.rpc("commit_skill_package_revision", {
      actor_id: adminId,
      target_institution_id: institutionId,
      expected_lock_version: 1,
      target_agent_id: agentId,
      upload_id: freshUploadId,
      skill_name: "stale-test",
    }).retry(false);
    expect(staleError).toMatchObject({ code: "40001" });
  });

  it("rejects commit with missing SKILL.md", async () => {
    const badUploadId = crypto.randomUUID();
    await admin!.from("skill_package_uploads").insert({
      id: badUploadId, institution_id: institutionId, agent_id: agentId, skill_id: skillId,
      actor_id: adminId, expires_at: new Date(Date.now() + 3600000).toISOString(),
    });
    await admin!.from("skill_package_upload_files").insert({
      upload_id: badUploadId, path: "readme.md", storage_key: "test/readme.md", mime_type: "text/markdown", byte_size: 10, checksum: "xyz", is_text: true,
    });
    const { error: noSkMdError } = await admin!.rpc("commit_skill_package_revision", {
      actor_id: adminId,
      target_institution_id: institutionId,
      expected_lock_version: 2,
      target_agent_id: agentId,
      upload_id: badUploadId,
      skill_name: "no-sk-md",
    }).retry(false);
    expect(noSkMdError).toMatchObject({ code: "42501", message: "SKILL_MD_REQUIRED" });
  });

  it("duplicates a skill with its package", async () => {
    const { data: sourceSkill, error: sourceError } = await admin!.from("skills")
      .select("package_id")
      .eq("id", skillId)
      .single();
    expect(sourceError).toBeNull();
    expect(sourceSkill!.package_id).toBeTruthy();

    const { data: result, error: dupError } = await admin!.rpc("duplicate_skill_with_package", {
      actor_id: adminId,
      target_institution_id: institutionId,
      expected_lock_version: 2,
      target_agent_id: agentId,
      source_skill_id: skillId,
      new_skill_name: "revisi-duplikat",
    }).retry(false);
    expect(dupError).toBeNull();
    expect(result).not.toBeNull();
    const dupRow = result![0] as { skill_id: string; package_id: string; revision_id: string; lock_version: number };
    expect(dupRow.skill_id).not.toBe(skillId);
    expect(dupRow.package_id).not.toBe(sourceSkill!.package_id);
    expect(dupRow.revision_id).toBeTruthy();
    expect(dupRow.lock_version).toBe(3);

    const { data: dupSkill, error: dupSkillError } = await admin!.from("skills")
      .select("name,package_id,package_revision_id")
      .eq("id", dupRow.skill_id)
      .single();
    expect(dupSkillError).toBeNull();
    expect(dupSkill!.name).toBe("revisi-duplikat");
    expect(dupSkill!.package_id).toBe(dupRow.package_id);
    expect(dupSkill!.package_revision_id).toBe(dupRow.revision_id);

    const { data: dupFiles, error: dupFilesError } = await admin!.from("skill_package_files")
      .select("path,byte_size")
      .eq("revision_id", dupRow.revision_id)
      .order("path");
    expect(dupFilesError).toBeNull();
    expect(dupFiles).toHaveLength(2);
    expect(dupFiles![0].path).toBe("SKILL.md");
    expect(dupFiles![1].path).toBe("instructions.md");
  });

  it("replaces upload files atomically", async () => {
    const replaceUploadId = crypto.randomUUID();
    await admin!.from("skill_package_uploads").insert({
      id: replaceUploadId, institution_id: institutionId, agent_id: agentId,
      actor_id: adminId, expires_at: new Date(Date.now() + 3600000).toISOString(),
    });
    await admin!.from("skill_package_upload_files").insert([
      { upload_id: replaceUploadId, path: "SKILL.md", storage_key: "old/SKILL.md", mime_type: "text/markdown", byte_size: 10, checksum: "old1", is_text: true },
      { upload_id: replaceUploadId, path: "old.txt", storage_key: "old/old.txt", mime_type: "text/plain", byte_size: 20, checksum: "old2", is_text: true },
    ]);

    const { error: replaceError } = await admin!.rpc("replace_skill_package_upload_files", {
      target_upload_id: replaceUploadId,
      files: [
        { path: "SKILL.md", storageKey: "new/SKILL.md", mimeType: "text/markdown", byteSize: 30, checksum: "new1", isText: true },
        { path: "config.yaml", storageKey: "new/config.yaml", mimeType: "text/yaml", byteSize: 40, checksum: "new2", isText: true },
      ] as unknown as Json,
    }).retry(false);
    expect(replaceError).toBeNull();

    const { data: replacedFiles, error: replacedError } = await admin!.from("skill_package_upload_files")
      .select("path,byte_size,checksum")
      .eq("upload_id", replaceUploadId)
      .order("path");
    expect(replacedError).toBeNull();
    expect(replacedFiles).toHaveLength(2);
    expect(replacedFiles![0]).toEqual({ path: "SKILL.md", byte_size: 30, checksum: "new1" });
    expect(replacedFiles![1]).toEqual({ path: "config.yaml", byte_size: 40, checksum: "new2" });
  });
});

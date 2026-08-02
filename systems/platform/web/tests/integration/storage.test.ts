import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, anonymousClient, authenticatedClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;
const password = "Only-for-confirmed-development-42!";
const suffix = crypto.randomUUID();
const emailA = `storage-a-${suffix}@example.invalid`;
const emailB = `storage-b-${suffix}@example.invalid`;
const sourceId = crypto.randomUUID();

suite("private knowledge file storage", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  let institutionA = "";
  let institutionB = "";
  let pathA = "";

  beforeAll(async () => {
    for (const email of [emailA, emailB]) {
      const { data, error } = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    const { error: profileError } = await admin!.from("profiles").upsert([{ id: userIds[0], email: emailA }, { id: userIds[1], email: emailB }]);
    if (profileError) throw profileError;
    const { data: institutions, error: institutionError } = await admin!.from("institutions").insert([
      { name: `Storage Tenant A ${suffix}`, slug: `storage-a-${suffix}`, created_by: userIds[0] },
      { name: `Storage Tenant B ${suffix}`, slug: `storage-b-${suffix}`, created_by: userIds[1] },
    ]).select("id");
    if (institutionError || !institutions) throw institutionError ?? new Error("Instansi pengujian tidak dibuat.");
    [institutionA, institutionB] = institutions.map((institution) => institution.id);
    const { error: membershipError } = await admin!.from("institution_members").insert([
      { institution_id: institutionA, user_id: userIds[0] }, { institution_id: institutionB, user_id: userIds[1] },
    ]);
    if (membershipError) throw membershipError;
    pathA = `${institutionA}/${sourceId}/file.txt`;
  });

  afterAll(async () => {
    if (!admin) return;
    if (pathA) await admin.storage.from("knowledge-files").remove([pathA]);
    if (institutionA) await admin.from("institutions").delete().eq("id", institutionA);
    if (institutionB) await admin.from("institutions").delete().eq("id", institutionB);
    for (const userId of userIds) await admin.auth.admin.deleteUser(userId);
  });

  it("allows only the owning tenant to download, update, or delete its private object", async () => {
    const tenantA = await authenticatedClient(emailA, password);
    const tenantB = await authenticatedClient(emailB, password);
    const { error: uploadError } = await tenantA.storage.from("knowledge-files").upload(pathA, new Blob(["milik tenant A"], { type: "text/plain" }));
    expect(uploadError).toBeNull();
    const { data: downloaded, error: downloadError } = await tenantA.storage.from("knowledge-files").download(pathA);
    expect(downloadError).toBeNull();
    expect(await downloaded!.text()).toBe("milik tenant A");

    const { error: readError } = await tenantB.storage.from("knowledge-files").download(pathA);
    expect(readError).not.toBeNull();
    const { error: updateError } = await tenantB.storage.from("knowledge-files").update(pathA, new Blob(["tidak boleh"], { type: "text/plain" }));
    expect(updateError).not.toBeNull();
    await tenantB.storage.from("knowledge-files").remove([pathA]);
    const { data: afterDeleteAttempt, error: afterDeleteError } = await tenantA.storage.from("knowledge-files").download(pathA);
    expect(afterDeleteError).toBeNull();
    expect(await afterDeleteAttempt!.text()).toBe("milik tenant A");
  });

  it("denies cross-tenant signed URL creation so no artifact URL ever exists", async () => {
    const tenantA = await authenticatedClient(emailA, password);
    const tenantB = await authenticatedClient(emailB, password);
    const { error: ownError } = await tenantA.storage.from("knowledge-files").createSignedUrl(pathA, 60);
    expect(ownError).toBeNull();
    const { data: foreign, error: foreignError } = await tenantB.storage.from("knowledge-files").createSignedUrl(pathA, 60);
    expect(foreignError).not.toBeNull();
    expect(foreign).toBeNull();
  });

  it("issues the owner a signed URL that expires after the requested 60 seconds", async () => {
    const tenantA = await authenticatedClient(emailA, password);
    const { data, error } = await tenantA.storage.from("knowledge-files").createSignedUrl(pathA, 60);
    expect(error).toBeNull();
    expect(data?.signedUrl).toContain("token=");
    const token = data!.signedUrl.match(/[?&]token=([^&]+)/)?.[1];
    expect(token).toBeTruthy();
    const payload = JSON.parse(Buffer.from(token!.split(".")[1] ?? "", "base64url").toString("utf8"));
    expect(payload.exp - payload.iat).toBe(60);
  });

  it("keeps raw private objects unreadable through the public client", async () => {
    const anon = anonymousClient();
    const { data: raw, error: rawError } = await anon.storage.from("knowledge-files").download(pathA);
    expect(rawError).not.toBeNull();
    expect(raw).toBeNull();
  });
});

suite("private skill-packages storage", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  let institutionA = "";
  let institutionB = "";
  let pathA = "";

  beforeAll(async () => {
    for (const email of [emailA, emailB]) {
      const { data, error } = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    const { error: profileError } = await admin!.from("profiles").upsert([{ id: userIds[0], email: emailA }, { id: userIds[1], email: emailB }]);
    if (profileError) throw profileError;
    const { data: institutions, error: institutionError } = await admin!.from("institutions").insert([
      { name: `SkillPkg Storage A ${suffix}`, slug: `skpkg-a-${suffix}`, created_by: userIds[0] },
      { name: `SkillPkg Storage B ${suffix}`, slug: `skpkg-b-${suffix}`, created_by: userIds[1] },
    ]).select("id");
    if (institutionError || !institutions) throw institutionError ?? new Error("Tenant pengujian tidak dibuat.");
    [institutionA, institutionB] = institutions.map((institution) => institution.id);
    const { error: membershipError } = await admin!.from("institution_members").insert([
      { institution_id: institutionA, user_id: userIds[0] }, { institution_id: institutionB, user_id: userIds[1] },
    ]);
    if (membershipError) throw membershipError;
    pathA = `${institutionA}/${crypto.randomUUID()}/SKILL.md`;
  });

  afterAll(async () => {
    if (!admin) return;
    if (pathA) await admin.storage.from("skill-packages").remove([pathA]);
    if (institutionA) await admin.from("institutions").delete().eq("id", institutionA);
    if (institutionB) await admin.from("institutions").delete().eq("id", institutionB);
    for (const userId of userIds) await admin.auth.admin.deleteUser(userId);
  });

  it("removes obsolete storage objects during source cleanup", async () => {
    if (!admin) return;
    const srcId = crypto.randomUUID();
    const active = `${institutionA}/${srcId}/active.pdf`;
    const obsolete1 = `${institutionA}/${srcId}/old.pdf`;
    const obsolete2 = `${institutionA}/${srcId}/older.txt`;
    await admin.storage.from("knowledge-files").upload(active, new Blob(["current"], { type: "application/pdf" }));
    await admin.storage.from("knowledge-files").upload(obsolete1, new Blob(["old"], { type: "application/pdf" }));
    await admin.storage.from("knowledge-files").upload(obsolete2, new Blob(["older"], { type: "text/plain" }));
    const { data: listBefore } = await admin.storage.from("knowledge-files").list(`${institutionA}/${srcId}`);
    expect(listBefore?.length).toBe(3);
    const { error: removeError } = await admin.storage.from("knowledge-files").remove([obsolete1, obsolete2]);
    expect(removeError).toBeNull();
    const { data: listAfter } = await admin.storage.from("knowledge-files").list(`${institutionA}/${srcId}`);
    expect(listAfter?.length).toBe(1);
    expect(listAfter?.[0]?.name).toBe("active.pdf");
    await admin.storage.from("knowledge-files").remove([active]);
  });

  it("allows only the owning tenant to access its skill-packages objects", async () => {
    const tenantA = await authenticatedClient(emailA, password);
    const tenantB = await authenticatedClient(emailB, password);
    const { error: uploadError } = await tenantA.storage.from("skill-packages").upload(pathA, new Blob(["# Test Skill\n"], { type: "text/markdown" }));
    expect(uploadError).toBeNull();

    const { data: downloaded, error: downloadError } = await tenantA.storage.from("skill-packages").download(pathA);
    expect(downloadError).toBeNull();
    expect(await downloaded!.text()).toBe("# Test Skill\n");

    const { error: crossReadError } = await tenantB.storage.from("skill-packages").download(pathA);
    expect(crossReadError).not.toBeNull();

    const { error: crossDeleteError } = await tenantB.storage.from("skill-packages").remove([pathA]);

    const { data: stillExists, error: stillExistsError } = await tenantA.storage.from("skill-packages").download(pathA);
    expect(stillExistsError).toBeNull();
    expect(await stillExists!.text()).toBe("# Test Skill\n");
    if (crossDeleteError !== null) {
      expect(crossDeleteError.message).not.toContain("milik tenant");
    }
  });
});

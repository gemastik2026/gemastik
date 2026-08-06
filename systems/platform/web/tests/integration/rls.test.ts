import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, authenticatedClient, integrationEnabled } from "./helpers/supabase";
import { insertInstitutionWithDefaultAgent } from "../helpers/workspace-agent";

const suite = integrationEnabled ? describe : describe.skip;
const password = "Only-for-confirmed-development-42!";
const suffix = crypto.randomUUID();
const emailA = `tenant-a-${suffix}@example.invalid`;
const emailB = `tenant-b-${suffix}@example.invalid`;
const emailPlatform = `platform-${suffix}@example.invalid`;
const emailInvitee = `invitee-${suffix}@example.invalid`;
const auditObjectId = `audit-${suffix}`;

suite("hosted RLS isolation", () => {
  // Vitest evaluates a skipped suite's callback, so only create the privileged
  // client after the explicit target/credential gate has enabled this suite.
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];

  beforeAll(async () => {
    for (const email of [emailA, emailB, emailPlatform, emailInvitee]) {
      const { data, error } = await admin!.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    const { error: profileError } = await admin!.from("profiles").upsert([
      { id: userIds[0], email: emailA },
      { id: userIds[1], email: emailB },
      { id: userIds[2], email: emailPlatform, global_role: "platform_admin" },
    ]);
    if (profileError) throw profileError;

    const tenantA = await insertInstitutionWithDefaultAgent(admin!, {
      name: `Tenant A ${suffix}`,
      slug: `tenant-a-${suffix}`,
      createdBy: userIds[2],
      agentName: "Agent A",
    });
    const tenantB = await insertInstitutionWithDefaultAgent(admin!, {
      name: `Tenant B ${suffix}`,
      slug: `tenant-b-${suffix}`,
      createdBy: userIds[2],
      agentName: "Agent B",
    });
    institutionIds.push(tenantA.institutionId, tenantB.institutionId);

    const { error: memberError } = await admin!.from("institution_members").insert([
      { institution_id: institutionIds[0], user_id: userIds[0] },
      { institution_id: institutionIds[1], user_id: userIds[1] },
    ]);
    if (memberError) throw memberError;
  });

  afterAll(async () => {
    await admin!.from("audit_events").delete().eq("object_id", auditObjectId);
    for (const id of institutionIds) await admin!.from("institutions").delete().eq("id", id);
    for (const id of userIds) await admin!.auth.admin.deleteUser(id);
  });

  it("lets a tenant read only its own rows", async () => {
    const tenantA = await authenticatedClient(emailA, password);
    const { data, error } = await tenantA.from("agents").select("name, institution_id");
    expect(error).toBeNull();
    expect(data).toEqual([{ name: "Agent A", institution_id: institutionIds[0] }]);
  });

  it("does not give a platform admin tenant detail access", async () => {
    const platform = await authenticatedClient(emailPlatform, password);
    const { data, error } = await platform.from("agents").select("id");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("does not expose owner-scoped Knowledge resources to browser roles", async () => {
    const tenantA = await authenticatedClient(emailA, password);
    const { data, error } = await tenantA.from("knowledge_sources").select("id,knowledge_space_id").limit(1);
    expect(error).not.toBeNull();
    expect(data).toBeNull();
  });

  it("blocks an inactive institution immediately", async () => {
    await admin!.from("institutions").update({ status: "inactive" }).eq("id", institutionIds[0]);
    const tenantA = await authenticatedClient(emailA, password);
    const { data } = await tenantA.from("agents").select("id");
    expect(data).toEqual([]);
    await admin!.from("institutions").update({ status: "active" }).eq("id", institutionIds[0]);
  });

  it("allows an unscoped audit event only for failed platform institution creation", async () => {
    const { error: arbitraryUnscopedError } = await admin!.from("audit_events").insert({
      institution_id: null,
      actor_id: userIds[2],
      action: "institution.status_changed",
      object_type: "institution",
      object_id: auditObjectId,
      result: "failure",
    });
    expect(arbitraryUnscopedError).not.toBeNull();

    const { error: platformCreationFailureError } = await admin!.from("audit_events").insert({
      institution_id: null,
      actor_id: userIds[2],
      action: "institution.created",
      object_type: "institution",
      object_id: auditObjectId,
      result: "failure",
    });
    expect(platformCreationFailureError).toBeNull();
  });

  it("accepts owner-scoped audit rows for cross-owner scrape operations", async () => {
    // A Platform admin operating on an institution-owned job records the actual
    // target owner (scoped row) with safe owner metadata and no forbidden keys.
    const { error } = await admin!.from("audit_events").insert({
      institution_id: institutionIds[0],
      actor_id: userIds[2],
      action: "web_scrape.job_failed",
      object_type: "web_scrape_job",
      object_id: `scrape-${suffix}`,
      result: "failure",
      metadata: {
        target_owner_scope: "institution",
        owner_scope: "institution",
        portal: "workspace",
        cache_tags: ["scraping:platform", `scraping:institution:${institutionIds[0]}`],
        failure_code: "WEB_SCRAPE_FETCH_FAILED",
      },
    });
    expect(error).toBeNull();
    await admin!.from("audit_events").delete().eq("object_id", `scrape-${suffix}`);
  });

  it("expires an unavailable invitation and atomically reissues only a delivered replacement", async () => {
    const { data: expiredInvitation, error: invitationError } = await admin!
      .from("invitations")
      .insert({
        institution_id: institutionIds[0],
        email: emailInvitee,
        invited_by: userIds[0],
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      })
      .select("id")
      .single();
    expect(invitationError).toBeNull();

    const invitee = await authenticatedClient(emailInvitee, password);
    const { data: acceptedInstitutionId, error: acceptanceError } = await invitee.rpc(
      "accept_invitation",
      { invitation_id: expiredInvitation!.id },
    );
    expect(acceptanceError).toBeNull();
    expect(acceptedInstitutionId).toBeNull();

    const { data: expiredStatus, error: statusError } = await admin!
      .from("invitations")
      .select("status")
      .eq("id", expiredInvitation!.id)
      .single();
    expect(statusError).toBeNull();
    expect(expiredStatus).toEqual({ status: "expired" });

    const replacementArgs = {
      p_institution_id: institutionIds[0],
      p_email: emailInvitee,
      p_invited_by: userIds[0],
      p_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const { data: firstAttemptId, error: firstAttemptError } = await admin!.rpc(
      "create_pending_invitation",
      replacementArgs,
    );
    expect(firstAttemptError).toBeNull();
    expect(firstAttemptId).toBeTruthy();

    const { data: replacementId, error: replacementError } = await admin!.rpc(
      "create_pending_invitation",
      replacementArgs,
    );
    expect(replacementError).toBeNull();
    expect(replacementId).toBeTruthy();
    expect(replacementId).not.toBe(firstAttemptId);

    const { data: retiredAttempt, error: retiredAttemptError } = await admin!
      .from("invitations")
      .select("status,delivery_status")
      .eq("id", firstAttemptId!)
      .single();
    expect(retiredAttemptError).toBeNull();
    expect(retiredAttempt).toEqual({ status: "revoked", delivery_status: "sending" });

    const { error: deliveryError } = await admin!.rpc("mark_invitation_email_sent", {
      p_invitation_id: replacementId!,
    });
    expect(deliveryError).toBeNull();

    const { error: duplicateDeliveryError } = await admin!.rpc(
      "create_pending_invitation",
      replacementArgs,
    );
    expect(duplicateDeliveryError).not.toBeNull();

    const { data: acceptedReplacementId, error: acceptedReplacementError } = await invitee.rpc(
      "accept_invitation",
      { invitation_id: replacementId! },
    );
    expect(acceptedReplacementError).toBeNull();
    expect(acceptedReplacementId).toBe(institutionIds[0]);
  });
});

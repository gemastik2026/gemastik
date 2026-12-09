import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, authenticatedClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;
const password = "Only-for-confirmed-development-42!";
const suffix = crypto.randomUUID();
const emailA = `audit-tenant-a-${suffix}@example.invalid`;
const emailB = `audit-tenant-b-${suffix}@example.invalid`;
const auditObjectId = `audit-readable-${suffix}`;

suite("tenant audit database access", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];

  beforeAll(async () => {
    for (const email of [emailA, emailB]) {
      const created = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (created.error) throw created.error;
      userIds.push(created.data.user.id);
    }

    for (const [index, userId] of userIds.entries()) {
      const institution = await admin!
        .from("institutions")
        .insert({
          name: `Audit tenant ${index} ${suffix}`,
          slug: `audit-tenant-${index}-${suffix}`,
          created_by: userId,
        })
        .select("id")
        .single();
      if (institution.error) throw institution.error;
      institutionIds.push(institution.data.id);

      const member = await admin!.from("institution_members").insert({
        institution_id: institution.data.id,
        user_id: userId,
        role: "institution_admin",
        status: "active",
      });
      if (member.error) throw member.error;
    }
  });

  afterAll(async () => {
    await admin
      ?.from("audit_events")
      .delete()
      .in("object_id", [auditObjectId, `${auditObjectId}-other`]);
    for (const institutionId of institutionIds)
      await admin?.from("institutions").delete().eq("id", institutionId);
    for (const userId of userIds) await admin?.auth.admin.deleteUser(userId);
  });

  it("allows a tenant admin to read its own audit events without exposing another tenant", async () => {
    const insert = await admin!.from("audit_events").insert([
      {
        institution_id: institutionIds[0],
        actor_id: userIds[0],
        action: "audit.readable",
        object_type: "audit",
        object_id: auditObjectId,
        result: "success",
      },
      {
        institution_id: institutionIds[1],
        actor_id: userIds[1],
        action: "audit.hidden",
        object_type: "audit",
        object_id: `${auditObjectId}-other`,
        result: "success",
      },
    ]);
    expect(insert.error).toBeNull();

    const tenantA = await authenticatedClient(emailA, password);
    const { data, error } = await tenantA
      .from("audit_events")
      .select("institution_id,object_id")
      .order("object_id");

    expect(error).toBeNull();
    expect(data).toEqual([{ institution_id: institutionIds[0], object_id: auditObjectId }]);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { insertInstitutionWithDefaultAgent } from "../helpers/workspace-agent";

const suite = integrationEnabled ? describe : describe.skip;

suite("workspace singleton agent invariant", () => {
  const db = integrationEnabled ? adminClient() : null;
  const institutionIds: string[] = [];
  const userIds: string[] = [];

  afterEach(async () => {
    for (const institutionId of institutionIds.splice(0)) {
      await db!.from("institutions").delete().eq("id", institutionId);
    }
    for (const userId of userIds.splice(0)) {
      await db!.auth.admin.deleteUser(userId);
    }
  });

  it("creates one same-name agent and blocks a second agent", async () => {
    const suffix = crypto.randomUUID();
    const email = `singleton-${suffix}@example.invalid`;
    const user = await db!.auth.admin.createUser({ email, email_confirm: true });
    if (user.error) throw user.error;
    userIds.push(user.data.user.id);
    await db!.from("profiles").upsert({ id: user.data.user.id, email });

    const created = await insertInstitutionWithDefaultAgent(db!, {
      name: `Singleton Institution ${suffix}`,
      slug: `singleton-${suffix}`,
      createdBy: user.data.user.id,
    });
    institutionIds.push(created.institutionId);

    expect(created).toMatchObject({
      agentName: `Singleton Institution ${suffix}`,
      createdBy: user.data.user.id,
      updatedBy: user.data.user.id,
    });

    const rows = await db!.from("agents")
      .select("id")
      .eq("institution_id", created.institutionId);
    expect(rows.error).toBeNull();
    expect(rows.data).toHaveLength(1);

    const duplicate = await db!.from("agents").insert({
      institution_id: created.institutionId,
      name: "Second agent",
      created_by: user.data.user.id,
      updated_by: user.data.user.id,
    });
    expect(duplicate.error).toMatchObject({ code: "23505" });
  });
});

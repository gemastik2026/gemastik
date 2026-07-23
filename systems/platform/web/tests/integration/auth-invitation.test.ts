import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { requestPasswordReset } from "@/lib/auth/actions";
import { createInstitutionService, createProductionInstitutionAdminPort } from "@/lib/institutions/service";
import type { Database } from "@/lib/supabase/database.types";
import { adminClient, authenticatedClient, integrationEnabled } from "./helpers/supabase";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  ),
}));

const suite = integrationEnabled ? describe : describe.skip;
const tag = crypto.randomUUID();
const email = `task16-invite-${tag}@example.com`;
const platformEmail = `task16-platform-${tag}@example.com`;
const password = "Task16-development-only-42!";

suite("hosted Auth invitation contract", () => {
  const admin = integrationEnabled ? adminClient() : null;
  let platformId = "";
  let inviteeId = "";
  let institutionId = "";
  let invitationId = "";

  beforeAll(async () => {
    vi.stubEnv("RUN_PLATFORM_E2E", "true");
    vi.stubEnv("SUPABASE_TEST_TARGET_CONFIRMED", "true");
    vi.stubEnv("SUPABASE_AUTH_TEST_NO_EMAIL", "true");
    const created = await admin!.auth.admin.createUser({ email: platformEmail, password, email_confirm: true });
    if (created.error) throw created.error;
    platformId = created.data.user.id;
    const profile = await admin!.from("profiles").update({ global_role: "platform_admin" }).eq("id", platformId);
    if (profile.error) throw profile.error;

    const service = createInstitutionService(createProductionInstitutionAdminPort(), {
      appUrl: "http://127.0.0.1:3000",
    });
    const institution = await service.create({ name: `Task 16 ${tag}`, slug: `task16-${tag}` }, { id: platformId });
    institutionId = institution.id;
    const invitation = await service.invite(institutionId, { email }, { id: platformId });
    invitationId = invitation.id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (institutionId) {
      await admin!.from("audit_events").delete().eq("institution_id", institutionId);
      await admin!.from("institutions").delete().eq("id", institutionId);
    }
    if (inviteeId) await admin!.auth.admin.deleteUser(inviteeId);
    if (platformId) await admin!.auth.admin.deleteUser(platformId);
  });

  it("creates a pending invitation and Auth user through the real service", async () => {
    const invitation = await admin!.from("invitations").select("id,status,delivery_status,email").eq("id", invitationId).single();
    expect(invitation.error).toBeNull();
    expect(invitation.data).toMatchObject({ status: "pending", delivery_status: "sent", email });
    const users = await admin!.auth.admin.listUsers({ page: 1, perPage: 1000 });
    expect(users.error).toBeNull();
    const authUser = users.data.users.find((user) => user.email === email);
    expect(authUser).toBeTruthy();
    inviteeId = authUser!.id;
  });

  it("accepts after the harness sets a password and rejects invitation reuse", async () => {
    const updated = await admin!.auth.admin.updateUserById(inviteeId, { password, email_confirm: true });
    expect(updated.error).toBeNull();
    const invitee = await authenticatedClient(email, password);
    const accepted = await invitee.rpc("accept_invitation", { invitation_id: invitationId });
    expect(accepted.error).toBeNull();
    expect(accepted.data).toBe(institutionId);
    const membership = await admin!.from("institution_members").select("status").eq("institution_id", institutionId).eq("user_id", inviteeId).single();
    expect(membership.data).toEqual({ status: "active" });
    const reused = await invitee.rpc("accept_invitation", { invitation_id: invitationId });
    expect(reused.error?.message).toMatch(/unavailable/i);
  });

  it("returns identical enumeration-safe application copy for existing and absent accounts", async () => {
    vi.stubEnv("APP_URL", "http://127.0.0.1:3000");
    const existingForm = new FormData();
    existingForm.set("email", email);
    const absentForm = new FormData();
    absentForm.set("email", `absent-${tag}@example.invalid`);
    const existing = await requestPasswordReset(existingForm);
    const absent = await requestPasswordReset(absentForm);
    expect(existing).toEqual({ success: "Jika akun terdaftar, email pemulihan telah dikirim." });
    expect(absent).toEqual(existing);
  });
});

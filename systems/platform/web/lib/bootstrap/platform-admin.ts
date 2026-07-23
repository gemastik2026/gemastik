import { z } from "zod";
import { serverEnv } from "@/lib/env";
import { createAdminSupabase } from "@/lib/supabase/admin-node";

const emailSchema = z.email();

type BootstrapAdminClient = {
  auth: {
    admin: {
      listUsers: (params: { page: number; perPage: number }) => Promise<{
        data: { users: Array<{ id: string; email?: string | null }> };
        error: unknown;
      }>;
      inviteUserByEmail: (email: string, options: { redirectTo: string }) => Promise<{
        data: { user: { id: string } | null };
        error: unknown;
      }>;
    };
  };
  from: (table: "profiles") => {
    upsert: (
      values: { id: string; email: string; global_role: "platform_admin" },
      options: { onConflict: "id" },
    ) => PromiseLike<{ error: unknown }>;
  };
};

type BootstrapDependencies = {
  appUrl: string;
  createAdminSupabase: () => BootstrapAdminClient;
};

export type BootstrapResult = {
  email: string;
  invited: boolean;
};

export async function bootstrapPlatformAdmin(
  rawEmail: unknown,
  dependencies?: BootstrapDependencies,
): Promise<BootstrapResult> {
  const parsed = emailSchema.safeParse(
    typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : rawEmail,
  );
  if (!parsed.success) throw new Error("A valid email is required.");

  const runtime = dependencies ?? {
    appUrl: serverEnv().APP_URL,
    createAdminSupabase: () => createAdminSupabase() as BootstrapAdminClient,
  };
  const supabase = runtime.createAdminSupabase();
  let user: { id: string; invited: boolean } | undefined;

  for (let page = 1; !user; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error("Unable to list users.");
    const existingUser = data.users.find((item) => item.email?.toLowerCase() === parsed.data);
    if (existingUser) {
      user = { id: existingUser.id, invited: false };
      break;
    }
    if (data.users.length < 1000) break;
  }

  if (!user) {
    const { data, error } = await supabase.auth.admin.inviteUserByEmail(parsed.data, {
      redirectTo: `${runtime.appUrl}/auth/confirm?next=/update-password`,
    });
    if (error || !data.user) throw new Error("Unable to invite user.");
    user = { id: data.user.id, invited: true };
  }

  const { error } = await supabase.from("profiles").upsert(
    { id: user.id, email: parsed.data, global_role: "platform_admin" },
    { onConflict: "id" },
  );
  if (error) throw new Error("Unable to promote user.");

  return { email: parsed.data, invited: user.invited };
}

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin-node";

const emailSchema = z.email();

type BootstrapAdminClient = {
  auth: {
    admin: {
      listUsers: (params: { page: number; perPage: number }) => Promise<{
        data: { users: Array<{ id: string; email?: string | null }> };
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
  createAdminSupabase: () => BootstrapAdminClient;
};

export type BootstrapResult = {
  email: string;
  invited: false;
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
    createAdminSupabase: () => createAdminSupabase() as BootstrapAdminClient,
  };
  const supabase = runtime.createAdminSupabase();
  let user: { id: string } | undefined;

  for (let page = 1; !user; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error("Unable to list users.");
    const existingUser = data.users.find((item) => item.email?.toLowerCase() === parsed.data);
    if (existingUser) {
      user = { id: existingUser.id };
      break;
    }
    if (data.users.length < 1000) break;
  }

  if (!user) throw new Error("Unable to find user.");

  const { error } = await supabase.from("profiles").upsert(
    { id: user.id, email: parsed.data, global_role: "platform_admin" },
    { onConflict: "id" },
  );
  if (error) throw new Error("Unable to promote user.");

  return { email: parsed.data, invited: false };
}

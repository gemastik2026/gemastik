import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;

const EMAIL = "i9f18@slmail.me";
const PASSWORD = "faishal123";
const INSTITUTION_NAME = "PPID";
const INSTITUTION_SLUG = "ppid";

function createAdminClient(url: string, secretKey: string) {
  return createClient<Database>(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function main() {
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY");
    process.exit(1);
  }

  const supabase = createAdminClient(SUPABASE_URL, SUPABASE_SECRET_KEY);

  // 1. Create / find platform admin auth user
  console.log(`[1/3] Creating platform admin: ${EMAIL}`);
  let userId: string;

  const { data: existingUsers, error: listError } = await supabase.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  });
  if (listError) throw new Error(`Failed to list users: ${listError.message}`);

  const existing = existingUsers.users.find((u) => u.email?.toLowerCase() === EMAIL.toLowerCase());

  if (existing) {
    userId = existing.id;
    console.log(`  Auth user already exists (id: ${userId})`);
  } else {
    const { data: created, error: createError } = await supabase.auth.admin.createUser({
      email: EMAIL,
      password: PASSWORD,
      email_confirm: true,
    });
    if (createError) {
      throw new Error(`Failed to create user: ${createError.message}`);
    }
    userId = created.user.id;
    console.log(`  Auth user created (id: ${userId})`);
  }

  // 2. Promote to platform_admin
  console.log("[2/3] Promoting to platform_admin...");
  const { error: upsertError } = await supabase
    .from("profiles")
    .upsert({ id: userId, email: EMAIL, global_role: "platform_admin" }, { onConflict: "id" });
  if (upsertError) throw new Error(`Failed to promote: ${upsertError.message}`);
  console.log("  Done.");

  // 3. Create institution
  console.log(`[3/3] Creating institution: ${INSTITUTION_NAME} (${INSTITUTION_SLUG})`);
  let institutionId: string;
  const { data: existingInst } = await supabase
    .from("institutions")
    .select("id")
    .eq("slug", INSTITUTION_SLUG)
    .maybeSingle();

  if (existingInst) {
    institutionId = existingInst.id;
    console.log(`  Institution already exists (id: ${institutionId})`);
  } else {
    const { data: institution, error: instError } = await supabase
      .from("institutions")
      .insert({ name: INSTITUTION_NAME, slug: INSTITUTION_SLUG, created_by: userId })
      .select("id")
      .single();
    if (instError) {
      throw new Error(`Failed to create institution: ${instError.message}`);
    }
    institutionId = institution.id;
    console.log(`  Institution created (id: ${institutionId})`);
  }

  const { data: agent, error: agentError } = await supabase
    .from("agents")
    .select("id,name")
    .eq("institution_id", institutionId)
    .single();
  if (agentError) {
    throw new Error(`Default agent verification failed: ${agentError.message}`);
  }
  console.log(`  Default agent ready (id: ${agent.id}, name: ${agent.name})`);

  console.log("\n=== Done ===");
  console.log(`Platform Admin: ${EMAIL} / ${PASSWORD}`);
  console.log(`Institution:    ${INSTITUTION_NAME} (${INSTITUTION_SLUG})`);
  console.log(`Login URL:     http://localhost:3000/login`);
}

main().catch((err: unknown) => {
  console.error(`\nBootstrap failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

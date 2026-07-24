import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY;

export const integrationEnabled = Boolean(
  url && publishableKey && secretKey &&
  process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true",
);

export function adminClient() {
  if (!url || !secretKey) throw new Error("Supabase integration env belum lengkap");
  return createClient<Database>(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function anonymousClient() {
  if (!url || !publishableKey) throw new Error("Supabase integration env belum lengkap");
  return createClient<Database>(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function authenticatedClient(email: string, password: string) {
  if (!url || !publishableKey) throw new Error("Supabase integration env belum lengkap");
  const client = createClient<Database>(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return client;
}

export async function seedKnowledgeFixture(_options: { withPublishedAgent: true }) {
  const db = adminClient();
  const suffix = crypto.randomUUID();
  const email = `lightrag-${suffix}@example.invalid`;
  const password = "Only-for-confirmed-development-42!";
  const { data: created, error: userError } = await db.auth.admin.createUser({
    email, password, email_confirm: true,
  });
  if (userError) throw userError;
  const adminId = created.user.id;
  await db.from("profiles").upsert({ id: adminId, email });
  const { data: institution, error: institutionError } = await db
    .from("institutions")
    .insert({
      name: `LightRAG ${suffix}`,
      slug: `lightrag-${suffix}`,
      created_by: adminId,
    })
    .select("id")
    .single();
  if (institutionError) throw institutionError;
  const institutionId = institution.id;
  await db.from("institution_members").insert({
    institution_id: institutionId,
    user_id: adminId,
    role: "institution_admin",
    status: "active",
  });
  const { data: agent, error: agentError } = await db
    .from("agents")
    .insert({
      institution_id: institutionId,
      name: `LightRAG Agent ${suffix}`,
      created_by: adminId,
      updated_by: adminId,
      status: "published",
    })
    .select("id")
    .single();
  if (agentError) throw agentError;
  const { data: version, error: versionError } = await db
    .from("agent_versions")
    .insert({
      institution_id: institutionId,
      agent_id: agent.id,
      version_number: 1,
      snapshot: {},
      published_by: adminId,
      published_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (versionError) throw versionError;
  await db.from("agents").update({ active_version_id: version.id })
    .eq("id", agent.id).eq("institution_id", institutionId);
  const sourceId = crypto.randomUUID();
  await db.from("knowledge_sources").insert({
    id: sourceId,
    institution_id: institutionId,
    kind: "text",
    title: `Policy ${suffix}`,
    content_text: "Serving policy",
    created_by: adminId,
    status: "ready",
    is_active: true,
    serving_state: "serving",
  });
  const { data: active, error: activeError } = await db
    .from("knowledge_source_revisions")
    .insert({
      institution_id: institutionId,
      source_id: sourceId,
      revision_number: 1,
      status: "ready",
      serving_state: "serving",
      activated_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (activeError) throw activeError;
  const { data: pending, error: pendingError } = await db
    .from("knowledge_source_revisions")
    .insert({
      institution_id: institutionId,
      source_id: sourceId,
      revision_number: 2,
      status: "pending",
      serving_state: "not_serving",
    })
    .select("id")
    .single();
  if (pendingError) throw pendingError;
  await db.from("knowledge_sources").update({ active_revision_id: active.id })
    .eq("id", sourceId).eq("institution_id", institutionId);
  await db.from("agent_knowledge_scopes").insert({
    institution_id: institutionId,
    agent_id: agent.id,
    source_id: sourceId,
  });
  await db.from("knowledge_jobs").insert({
    institution_id: institutionId,
    source_id: sourceId,
    revision_id: pending.id,
    operation: "index_revision",
    max_attempts: 3,
  });
  return {
    adminId,
    institutionId,
    agentId: agent.id,
    sourceId,
    activeRevisionId: active.id,
    pendingRevisionId: pending.id,
    cleanup: async () => {
      await db.from("audit_events").delete().eq("institution_id", institutionId);
      await db.from("institutions").delete().eq("id", institutionId);
      await db.auth.admin.deleteUser(adminId);
    },
  };
}

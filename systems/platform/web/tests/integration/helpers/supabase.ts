import { createClient } from "@supabase/supabase-js";
import { vi } from "vitest";
import type { Database } from "@/lib/supabase/database.types";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY;

export const integrationEnabled = Boolean(
  url && publishableKey && secretKey && process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true",
);

type DynamicRpcResult = { data: unknown; error: { message?: string; code?: string } | null };
type DynamicRpcBuilder = {
  retry(retryable: boolean): Promise<DynamicRpcResult>;
  then<TResult1 = DynamicRpcResult, TResult2 = never>(
    onfulfilled?: ((value: DynamicRpcResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

export function rpcCall(
  client: { rpc: unknown },
  name: string,
  args: Record<string, unknown>,
): DynamicRpcBuilder {
  return (client.rpc as (rpcName: string, rpcArgs: Record<string, unknown>) => DynamicRpcBuilder)(
    name,
    args,
  );
}

type DynamicQueryResult = { data: unknown; error: unknown };
type DynamicQuery = {
  select(columns: string): DynamicQuery;
  eq(column: string, value: unknown): DynamicQuery;
  is(column: string, value: null): DynamicQuery;
  in(column: string, values: string[]): DynamicQuery;
  order(column: string, options?: { ascending?: boolean }): DynamicQuery;
  limit(count: number): DynamicQuery;
  single(): Promise<{ data: unknown; error: unknown }>;
  maybeSingle(): Promise<{ data: unknown; error: unknown }>;
  then<TResult1 = DynamicQueryResult, TResult2 = never>(
    onfulfilled?: ((value: DynamicQueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

export function queryTable(client: { from: unknown }, table: string): DynamicQuery {
  return (client.from as (tableName: string) => DynamicQuery)(table);
}

// Server services that build an admin client through lib/supabase/admin rely on
// serverEnv(), whose schema demands the full AI-plane configuration. Local
// integration runs only provide the three Supabase variables, so stub the rest
// with values that satisfy the schema before exercising those services.
export function stubServerEnv() {
  vi.stubEnv("APP_URL", "http://127.0.0.1:3000");
  vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:21434");
  vi.stubEnv("GOV_AGENT_COOKIE_HASH_KEY", Buffer.alloc(32, 1).toString("base64"));
  vi.stubEnv("GOV_AGENT_ATTACHMENT_KEY", Buffer.alloc(32, 2).toString("base64"));
  vi.stubEnv("LIGHTRAG_ADAPTER_URL", "http://127.0.0.1:19621");
  vi.stubEnv("LIGHTRAG_SERVICE_TOKEN", "x".repeat(32));
  vi.stubEnv("LIGHTRAG_SIGNING_SECRET", Buffer.alloc(32, 3).toString("base64"));
  vi.stubEnv("LIGHTRAG_WORKSPACE_SECRET", Buffer.alloc(32, 4).toString("base64"));
}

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

const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";
const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");

export async function seedKnowledgeFixture(_options: { withPublishedAgent: true }) {
  const db = adminClient();
  const suffix = crypto.randomUUID();
  const email = `lightrag-${suffix}@example.invalid`;
  const password = "Only-for-confirmed-development-42!";
  const { data: created, error: userError } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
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
  const agentId = GLOBAL_AGENT_ID;
  await db.from("institution_members").insert({
    institution_id: institutionId,
    user_id: adminId,
    role: "institution_admin",
    status: "active",
  });
  const { data: space, error: spaceError } = await db
    .from("knowledge_spaces")
    .insert({
      owner_scope: "institution",
      institution_id: institutionId,
    })
    .select("id")
    .single();
  if (spaceError) throw spaceError;
  const spaceId = space.id;
  const sourceId = crypto.randomUUID();
  await db.from("knowledge_sources").insert({
    id: sourceId,
    knowledge_space_id: spaceId,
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
      knowledge_space_id: spaceId,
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
      knowledge_space_id: spaceId,
      source_id: sourceId,
      revision_number: 2,
      status: "pending",
      serving_state: "not_serving",
      title_snapshot: `Policy ${suffix}`,
      content_storage_bucket: "knowledge-files",
      content_storage_path: `${institutionId}/${sourceId}/revisions/pending.md`,
      content_checksum: hex64(),
    })
    .select("id")
    .single();
  if (pendingError) throw pendingError;
  await db
    .from("knowledge_sources")
    .update({
      active_revision_id: active.id,
      latest_revision_id: pending.id,
    })
    .eq("id", sourceId)
    .eq("knowledge_space_id", spaceId);
  await db.from("knowledge_jobs").insert({
    knowledge_space_id: spaceId,
    source_id: sourceId,
    revision_id: pending.id,
    operation: "index_revision",
    max_attempts: 3,
  });
  return {
    adminId,
    institutionId,
    institutionSlug: `lightrag-${suffix}`,
    spaceId,
    agentId,
    sourceId,
    activeRevisionId: active.id,
    pendingRevisionId: pending.id,
    cleanup: async () => {
      await db.from("knowledge_sources").delete().eq("id", sourceId);
      await db.from("institutions").delete().eq("id", institutionId);
      await db.auth.admin.deleteUser(adminId);
    },
  };
}

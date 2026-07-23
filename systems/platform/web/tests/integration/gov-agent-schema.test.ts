import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import type { Database } from "@/lib/supabase/database.types";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID();
const password = "Only-for-confirmed-development-42!";
const vector = `[${Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0).join(",")}]`;

suite("hosted Gov-Agent schema and tenant isolation", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const users: string[] = [];
  const institutions: string[] = [];
  let institutionA = "";
  let agentA = "";
  let versionA = "";
  let batchA = "";
  let sourceA = "";
  let revisionA = "";

  beforeAll(async () => {
    for (const label of ["A", "B"]) {
      const email = `gov-agent-${label}-${suffix}@example.invalid`;
      const { data: user, error: userError } = await admin!.auth.admin.createUser({
        email, password, email_confirm: true,
      });
      if (userError) throw userError;
      users.push(user.user.id);
      await admin!.from("profiles").upsert({ id: user.user.id, email });

      const { data: institution, error: instError } = await admin!
        .from("institutions")
        .insert({ name: `Gov-Agent ${label} ${suffix}`, slug: `gov-agent-${label.toLowerCase()}-${suffix}`, created_by: user.user.id })
        .select("id")
        .single();
      if (instError || !institution) throw instError ?? new Error("Institution missing");
      institutions.push(institution.id);

      await admin!.from("institution_members").insert({
        institution_id: institution.id, user_id: user.user.id, role: "institution_admin", status: "active",
      });

      const { data: agent, error: agentError } = await admin!
        .from("agents")
        .insert({ institution_id: institution.id, name: `Gov-Agent ${label}`, created_by: user.user.id, updated_by: user.user.id })
        .select("id")
        .single();
      if (agentError || !agent) throw agentError ?? new Error("Agent missing");

      const { data: version, error: verError } = await admin!
        .from("agent_versions")
        .insert({ agent_id: agent.id, institution_id: institution.id, version_number: 1, published_by: user.user.id, snapshot: {} })
        .select("id")
        .single();
      if (verError || !version) throw verError ?? new Error("Version missing");

      const sourceId = crypto.randomUUID();
      const { error: srcError } = await admin!
        .from("knowledge_sources")
        .insert({ id: sourceId, institution_id: institution.id, kind: "text", title: `Source ${label}`, content_text: "Content", created_by: user.user.id, status: "ready" });
      if (srcError) throw srcError;

      const revisionId = crypto.randomUUID();
      const { error: revError } = await admin!
        .from("knowledge_source_revisions")
        .insert({ id: revisionId, institution_id: institution.id, source_id: sourceId, revision_number: 1, status: "ready" });
      if (revError) throw revError;

      const batchId = crypto.randomUUID();
      const { error: batchError } = await admin!
        .from("knowledge_ingestion_batches")
        .insert({
          id: batchId,
          institution_id: institution.id,
          agent_id: agent.id,
          agent_version_id: version.id,
          source_id: sourceId,
          revision_id: revisionId,
          pipeline_hash: Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join(""),
          status: "active",
          node_count: 0,
        });
      if (batchError) throw batchError;

      if (label === "A") {
        institutionA = institution.id;
        agentA = agent.id;
        versionA = version.id;
        sourceA = sourceId;
        revisionA = revisionId;
        batchA = batchId;
      }
    }
  });

  afterAll(async () => {
    for (const id of institutions) await admin!.from("institutions").delete().eq("id", id);
    for (const id of users) await admin!.auth.admin.deleteUser(id);
  });

  it("blocks anon read on llamaindex_nodes", async () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
    const anon = createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data } = await anon.from("llamaindex_nodes").select("id");
    expect(data).toEqual([]);
  });

  it("blocks anon read on agent_sensitive_values", async () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
    const anon = createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data } = await anon.from("agent_sensitive_values").select("id");
    expect(data).toEqual([]);
  });

  it("allows service_role to call match_documents", async () => {
    const { error } = await admin!.rpc("match_documents", {
      query_embedding: vector,
      match_count: 6,
      filter: {
        institution_id: institutionA,
        agent_version_id: versionA,
        publication_status: "published",
        ingestion_batch_id: batchA,
      },
    });
    expect(error).toBeNull();
  });
});

import { afterAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { KnowledgeWorker } from "@/worker/knowledge-worker";
import type { Database } from "@/lib/supabase/database.types";

const requested = process.env.RUN_KNOWLEDGE_WORKER_CONTRACT === "true";
const hostedReady = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL
  && process.env.SUPABASE_SECRET_KEY
  && process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true",
);
const contract = requested ? describe : describe.skip;
const suffix = crypto.randomUUID();
const created = { userId: "", institutionId: "" };

function must(error: { message: string } | null, context: string) {
  if (error) throw new Error(`${context}: ${error.message}`);
}

contract("knowledge worker contract", () => {
  const admin = hostedReady
    ? createClient<Database>(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SECRET_KEY!,
        { auth: { persistSession: false, autoRefreshToken: false } },
      )
    : undefined;

  afterAll(async () => {
    if (admin && created.institutionId) {
      await admin.from("institutions").delete().eq("id", created.institutionId);
    }
    if (admin && created.userId) await admin.auth.admin.deleteUser(created.userId);
  });

  it("claims, ingests through LlamaIndex pipeline, and atomically activates a text source", async () => {
    if (!admin || !hostedReady) {
      throw new Error("KNOWLEDGE_WORKER_CONTRACT_HOSTED_CREDENTIALS_UNAVAILABLE");
    }

    const email = `knowledge-worker-${suffix}@example.invalid`;
    const createdUser = await admin.auth.admin.createUser({
      email,
      password: "Contract-only-development-42!",
      email_confirm: true,
    });
    must(createdUser.error, "create user");
    if (!createdUser.data.user) throw new Error("create user returned no user");
    created.userId = createdUser.data.user.id;
    must((await admin.from("profiles").upsert({ id: created.userId, email })).error, "upsert profile");

    const institution = await admin.from("institutions").insert({
      name: `Knowledge Worker ${suffix}`,
      slug: `knowledge-worker-${suffix}`,
      created_by: created.userId,
    }).select("id").single();
    must(institution.error, "create institution");
    created.institutionId = institution.data!.id;

    const agent = await admin.from("agents").insert({
      institution_id: created.institutionId,
      name: "Contract agent",
      created_by: created.userId,
      updated_by: created.userId,
    }).select("id").single();
    must(agent.error, "create agent");
    const version = await admin.from("agent_versions").insert({
      institution_id: created.institutionId,
      agent_id: agent.data!.id,
      version_number: 1,
      snapshot: "{}",
      published_by: created.userId,
    }).select("id").single();
    must(version.error, "create version");
    await admin.from("agents").update({ active_version_id: version.data!.id }).eq("id", agent.data!.id).eq("institution_id", created.institutionId);

    const source = await admin.from("knowledge_sources").insert({
      institution_id: created.institutionId,
      kind: "text",
      title: "Syarat layanan PPID",
      content_text: "Permohonan informasi PPID memerlukan identitas pemohon, rincian informasi, dan tujuan penggunaan informasi.",
      status: "pending",
      created_by: created.userId,
    }).select("id").single();
    must(source.error, "create source");
    await admin.from("agent_knowledge_scopes").insert({
      institution_id: created.institutionId, agent_id: agent.data!.id, source_id: source.data!.id,
    });
    const revision = await admin.from("knowledge_source_revisions").insert({
      institution_id: created.institutionId,
      source_id: source.data!.id,
      revision_number: 1,
      status: "pending",
    }).select("id").single();
    must(revision.error, "create revision");
    const job = await admin.from("knowledge_jobs").insert({
      institution_id: created.institutionId,
      source_id: source.data!.id,
      revision_id: revision.data!.id,
      status: "pending",
    }).select("id").single();
    must(job.error, "create job");

    const worker = new KnowledgeWorker(`contract-${suffix}`);
    const running = worker.run();
    try {
      await expect.poll(async () => {
        const result = await admin.from("knowledge_jobs")
          .select("status,progress,error")
          .eq("id", job.data!.id)
          .single();
        must(result.error, "read job");
        return result.data;
      }, { timeout: 120_000, interval: 500 }).toEqual({
        status: "completed",
        progress: 100,
        error: null,
      });
    } finally {
      worker.stop();
      await running;
    }

    const [activated, batches] = await Promise.all([
      admin.from("knowledge_sources")
        .select("status,active_revision_id,last_error")
        .eq("id", source.data!.id)
        .single(),
      admin.from("knowledge_ingestion_batches")
        .select("id,status,node_count")
        .eq("revision_id", revision.data!.id),
    ]);
    must(activated.error, "read source");
    expect(activated.data).toEqual({
      status: "ready",
      active_revision_id: revision.data!.id,
      last_error: null,
    });
    expect(batches.data).toHaveLength(1);
    expect(batches.data![0]).toMatchObject({ status: "active" });
    const batchId = batches.data![0].id;
    const { data: nodes, error: nodeError } = await admin.from("llamaindex_nodes")
      .select("content,embedding")
      .eq("ingestion_batch_id", batchId);
    must(nodeError, "read nodes");
    expect(nodes).toHaveLength(1);
    expect(nodes![0].content).toEqual(expect.stringContaining("identitas pemohon"));
    const vector = String(nodes![0].embedding)
      .replace(/^\[|\]$/g, "")
      .split(",");
    expect(vector).toHaveLength(768);
    expect(vector.every((entry) => Number.isFinite(Number(entry)))).toBe(true);
  }, 180_000);
});

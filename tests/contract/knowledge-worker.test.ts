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

  it("claims, embeds, chunks, and atomically activates a text source", async () => {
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

    const source = await admin.from("knowledge_sources").insert({
      institution_id: created.institutionId,
      kind: "text",
      title: "Syarat layanan PPID",
      content_text: "Permohonan informasi PPID memerlukan identitas pemohon, rincian informasi, dan tujuan penggunaan informasi.",
      status: "pending",
      created_by: created.userId,
    }).select("id").single();
    must(source.error, "create source");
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
      }, { timeout: 60_000, interval: 500 }).toEqual({
        status: "completed",
        progress: 100,
        error: null,
      });
    } finally {
      worker.stop();
      await running;
    }

    const [activated, chunks] = await Promise.all([
      admin.from("knowledge_sources")
        .select("status,active_revision_id,last_error")
        .eq("id", source.data!.id)
        .single(),
      admin.from("knowledge_chunks")
        .select("chunk_index,content,embedding")
        .eq("revision_id", revision.data!.id)
        .order("chunk_index"),
    ]);
    must(activated.error, "read source");
    must(chunks.error, "read chunks");
    expect(activated.data).toEqual({
      status: "ready",
      active_revision_id: revision.data!.id,
      last_error: null,
    });
    expect(chunks.data).toHaveLength(1);
    expect(chunks.data![0]).toMatchObject({
      chunk_index: 0,
      content: expect.stringContaining("identitas pemohon"),
    });
    const vector = String(chunks.data![0]!.embedding)
      .replace(/^\[|\]$/g, "")
      .split(",");
    expect(vector).toHaveLength(768);
    expect(vector.every((entry) => Number.isFinite(Number(entry)))).toBe(true);
  }, 120_000);
});

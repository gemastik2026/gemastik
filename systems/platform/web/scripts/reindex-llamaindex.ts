import { createAdminSupabase } from "@/lib/supabase/admin";
import { computePipelineHash } from "@/lib/llamaindex/ingestion";

const POLL_INTERVAL_MS = 5_000;
const MAX_POLLS = 60;

async function main() {
  if (process.env.LLAMAINDEX_REINDEX_CONFIRMED !== "true") {
    process.stderr.write("LLAMAINDEX_REINDEX_CONFIRMED=true required\n");
    process.exit(1);
  }

  const supabase = createAdminSupabase();
  const pipelineHash = computePipelineHash();

  const { data: sources, error: sourceError } = await supabase
    .from("knowledge_sources")
    .select("id, institution_id, active_revision_id, title")
    .eq("is_active", true)
    .not("active_revision_id", "is", null);
  if (sourceError) { process.stderr.write(`Source query failed: ${sourceError.message}\n`); process.exit(1); }
  if (!sources || sources.length === 0) { console.log("No active sources found."); return; }

  const toReindex: Array<{ id: string; institutionId: string; revisionId: string; title: string }> = [];
  for (const source of sources) {
    const { data: batches } = await supabase
      .from("knowledge_ingestion_batches")
      .select("pipeline_hash")
      .eq("revision_id", source.active_revision_id);
    const needsReindex = !batches || batches.length === 0 || batches.some((b) => b.pipeline_hash !== pipelineHash);
    if (needsReindex) {
      toReindex.push({ id: source.id, institutionId: source.institution_id, revisionId: source.active_revision_id!, title: source.title });
    }
  }

  if (toReindex.length === 0) { console.log("All active revisions have current pipeline hash."); return; }

  console.log(`Found ${toReindex.length} source(s) needing reindex.`);

  const jobIds: string[] = [];
  for (const entry of toReindex) {
    const { data: maxRow } = await supabase
      .from("knowledge_source_revisions")
      .select("revision_number")
      .eq("source_id", entry.id)
      .eq("institution_id", entry.institutionId)
      .order("revision_number", { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextNumber = (maxRow?.revision_number ?? 0) + 1;

    const { data: revision, error: revError } = await supabase
      .from("knowledge_source_revisions")
      .insert({ institution_id: entry.institutionId, source_id: entry.id, revision_number: nextNumber, status: "pending" })
      .select("id")
      .single();
    if (revError || !revision) { console.error(`Failed to create revision for ${entry.id}: ${revError?.message}`); continue; }

    const { data: job, error: jobError } = await supabase
      .from("knowledge_jobs")
      .insert({ institution_id: entry.institutionId, source_id: entry.id, revision_id: revision.id, status: "pending" })
      .select("id")
      .single();
    if (jobError || !job) { console.error(`Failed to create job for ${entry.id}: ${jobError?.message}`); continue; }

    await supabase
      .from("knowledge_sources")
      .update({ status: "ready", last_error: null, updated_at: new Date().toISOString() })
      .eq("id", entry.id)
      .eq("institution_id", entry.institutionId);

    jobIds.push(job.id);
    console.log(`  Queued ${entry.id} (${entry.title}) -> revision ${revision.id}, job ${job.id}`);
  }

  if (jobIds.length === 0) { console.error("No jobs were created."); process.exit(1); }

  console.log(`Polling ${jobIds.length} job(s)...`);
  let completedCount = 0;
  let failedCount = 0;
  let unvalidatedCount = 0;

  for (let poll = 0; poll < MAX_POLLS; poll++) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

    const { data: jobs, error: pollError } = await supabase
      .from("knowledge_jobs")
      .select("id, revision_id, status, error")
      .in("id", jobIds);
    if (pollError) { console.error(`Poll failed: ${pollError.message}`); continue; }

    completedCount = 0;
    failedCount = 0;
    unvalidatedCount = 0;

    for (const job of jobs ?? []) {
      if (job.status === "completed") {
        const { data: batches } = await supabase
          .from("knowledge_ingestion_batches")
          .select("status")
          .eq("revision_id", job.revision_id);
        if (batches && batches.length > 0 && batches.some((b) => b.status !== "active")) unvalidatedCount++;
        completedCount++;
      } else if (job.status === "failed") {
        failedCount++;
      }
    }

    const pending = jobIds.length - completedCount - failedCount;
    const statuses = [`completed=${completedCount}`, `failed=${failedCount}`, `pending=${pending}`];
    if (unvalidatedCount > 0) statuses.push(`unvalidated=${unvalidatedCount}`);
    console.log(`  poll ${poll + 1}: ${statuses.join(", ")}`);

    if (pending === 0) break;
  }

  const finalPending = jobIds.length - completedCount - failedCount;
  if (finalPending > 0) {
    console.error(`Timed out: ${finalPending} job(s) still pending.`);
    process.exit(1);
  }
  if (failedCount > 0) {
    console.error(`${failedCount} job(s) failed.`);
    process.exit(1);
  }
  if (unvalidatedCount > 0) {
    console.error(`${unvalidatedCount} completed job(s) have unvalidated batches.`);
    process.exit(1);
  }

  console.log(`Reindex complete: ${completedCount} job(s) succeeded.`);
}

if (process.argv[1]?.endsWith("reindex-llamaindex.ts")) {
  void main().catch((error) => {
    process.stderr.write(`Reindex failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

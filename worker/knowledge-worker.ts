import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { aiGateway } from "@/lib/ai/gateway";
import { EMBEDDING_DIMENSIONS } from "@/lib/ai/types";
import { chunkDocument } from "@/lib/knowledge/chunk";
import { extractKnowledge } from "@/lib/knowledge/extract";
import { fetchPublicDocument } from "@/lib/knowledge/url-policy";
import { classifyKnowledgeFailure, InputFailure } from "@/lib/knowledge/retry";
import { cleanupSupersededSourceFiles } from "@/lib/knowledge/service";
import type { Json } from "@/lib/supabase/database.types";

const BUCKET = "knowledge-files";
const LEASE_SECONDS = 90;
const POLL_MS = 1_000;

type ClaimedJob = { id: string; institution_id: string; source_id: string; revision_id: string };
type Source = { id: string; institution_id: string; kind: "file" | "text" | "url"; title: string; storage_path: string | null; content_text: string | null; source_url: string | null; mime_type: string | null; active_revision_id: string | null; is_active: boolean };

function safeMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "Pemrosesan sumber pengetahuan gagal.";
  return message.replace(/[\r\n]+/g, " ").slice(0, 500);
}
function vector(value: number[]) { return `[${value.join(",")}]`; }
function batches<T>(items: T[], size: number) { return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size)); }

export class KnowledgeWorker {
  private stopping = false;
  private active: Promise<void> | undefined;
  readonly workerId: string;

  constructor(workerId = `knowledge-${process.pid}-${crypto.randomUUID()}`) { this.workerId = workerId; }
  stop() { this.stopping = true; }

  async run() {
    while (!this.stopping) {
      const supabase = createAdminSupabase();
      const { data, error } = await supabase.rpc("claim_knowledge_job", { worker_id: this.workerId, lease_seconds: LEASE_SECONDS });
      if (error) { console.error("knowledge-worker claim failed", safeMessage(error)); await this.wait(POLL_MS); continue; }
      const job = data?.[0] as ClaimedJob | undefined;
      if (!job) { await this.wait(POLL_MS); continue; }
      this.active = this.process(job).finally(() => { this.active = undefined; });
      await this.active;
    }
  }

  async drain() { if (this.active) await this.active; }
  private wait(milliseconds: number) { return new Promise<void>((resolve) => setTimeout(resolve, milliseconds)); }

  private async process(job: ClaimedJob) {
    const supabase = createAdminSupabase();
    const controller = new AbortController(); let leaseLost = false;
    const renew = async () => {
      const { data, error } = await supabase.rpc("renew_knowledge_job_lease", { job_id: job.id, worker_id: this.workerId, lease_seconds: LEASE_SECONDS });
      if (error || data !== true) { leaseLost = true; controller.abort(new Error("Knowledge job lease lost")); }
    };
    let renewal: ReturnType<typeof setInterval> | undefined;
    try {
      const { data: source, error: sourceError } = await supabase.from("knowledge_sources")
        .select("id,institution_id,kind,title,storage_path,content_text,source_url,mime_type,active_revision_id,is_active")
        .eq("id", job.source_id).eq("institution_id", job.institution_id).maybeSingle();
      const { data: revision, error: revisionError } = await supabase.from("knowledge_source_revisions")
        .select("id,institution_id,source_id").eq("id", job.revision_id).eq("institution_id", job.institution_id).eq("source_id", job.source_id).maybeSingle();
      if (sourceError || revisionError || !source || !revision || !source.is_active || source.institution_id !== job.institution_id || revision.institution_id !== job.institution_id || revision.source_id !== job.source_id) {
        throw new InputFailure("JOB_TENANT_MISMATCH", "Pekerjaan dan sumber pengetahuan tidak berada pada instansi yang sama.");
      }
      renewal = setInterval(() => { void renew(); }, 30_000);
      const typedSource = source as Source;
      let bytes: Uint8Array; let mimeType: string; let finalUrl: string | undefined;
      if (typedSource.kind === "file") {
        if (!typedSource.storage_path || !typedSource.mime_type) throw new InputFailure("INVALID_FILE_CONTENT", "Metadata file sumber tidak lengkap.");
        const { data: blob, error } = await supabase.storage.from(BUCKET).download(typedSource.storage_path);
        if (error || !blob) throw Object.assign(new Error("File sumber tidak dapat diunduh."), { code: "STORAGE_DOWNLOAD" });
        bytes = new Uint8Array(await blob.arrayBuffer()); mimeType = typedSource.mime_type;
      } else if (typedSource.kind === "text") {
        if (!typedSource.content_text) throw new InputFailure("INVALID_FILE_CONTENT", "Teks sumber kosong.");
        bytes = new TextEncoder().encode(typedSource.content_text); mimeType = "text/plain";
      } else {
        if (!typedSource.source_url) throw new InputFailure("URL_INVALID", "URL sumber tidak tersedia.");
        const remote = await fetchPublicDocument(typedSource.source_url);
        bytes = remote.bytes; mimeType = remote.contentType; finalUrl = remote.finalUrl;
      }
      if (controller.signal.aborted || leaseLost) throw Object.assign(new Error("Lease pekerjaan berakhir."), { code: "LEASE_LOST" });
      const document = await extractKnowledge({ kind: typedSource.kind, title: typedSource.title, mimeType, bytes, finalUrl });
      const chunks = chunkDocument(document);
      if (!chunks.length) throw new InputFailure("INVALID_FILE_CONTENT", "Sumber tidak menghasilkan potongan pengetahuan.");
      const embeddings: number[][] = [];
      for (const batch of batches(chunks, 32)) {
        const vectors = await aiGateway.embed(batch.map((chunk) => chunk.content), controller.signal);
        if (vectors.some((embedding) => embedding.length !== EMBEDDING_DIMENSIONS)) throw new InputFailure("EMBEDDING_DIMENSION", "Dimensi embedding tidak sesuai.");
        embeddings.push(...vectors);
      }
      if (controller.signal.aborted || leaseLost) throw Object.assign(new Error("Lease pekerjaan berakhir."), { code: "LEASE_LOST" });
      const { error: deleteError } = await supabase.from("knowledge_chunks").delete()
        .eq("institution_id", job.institution_id).eq("source_id", job.source_id).eq("revision_id", job.revision_id);
      if (deleteError) throw deleteError;
      for (const start of batches(chunks.map((chunk, index) => ({
        institution_id: job.institution_id, source_id: job.source_id, revision_id: job.revision_id,
        chunk_index: chunk.chunkIndex, content: chunk.content, location: chunk.location as Json, checksum: chunk.checksum, embedding: vector(embeddings[index]),
      })), 100)) {
        const { error } = await supabase.from("knowledge_chunks").insert(start);
        if (error) throw error;
      }
      const { error: completeError } = await supabase.rpc("complete_knowledge_job", { job_id: job.id, worker_id: this.workerId });
      if (completeError) throw completeError;
      if (typedSource.kind === "file" && typedSource.active_revision_id !== null) {
        try {
          await cleanupSupersededSourceFiles({ institutionId: job.institution_id, sourceId: job.source_id, activatedRevisionId: job.revision_id });
        } catch (cleanupError) {
          const failure = classifyKnowledgeFailure(cleanupError);
          console.error("knowledge-worker post-activation cleanup failed", JSON.stringify({ jobId: job.id, ...failure, message: safeMessage(cleanupError) }));
        }
      }
    } catch (error) {
      const failure = classifyKnowledgeFailure(error);
      const { error: failError } = await supabase.rpc("fail_knowledge_job", {
        job_id: job.id, worker_id: this.workerId, retryable: failure.retryable,
        failure: { code: failure.code, message: safeMessage(error) },
      });
      if (failError) console.error("knowledge-worker failure report failed", safeMessage(failError));
    } finally { if (renewal) clearInterval(renewal); }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const worker = new KnowledgeWorker();
  const shutdown = () => { worker.stop(); void worker.drain().finally(() => process.exit(0)); };
  process.once("SIGINT", shutdown); process.once("SIGTERM", shutdown);
  void worker.run().catch((error) => { console.error("knowledge-worker terminated", safeMessage(error)); process.exitCode = 1; });
}

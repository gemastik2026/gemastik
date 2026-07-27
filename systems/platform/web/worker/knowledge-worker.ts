import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { fetchPublicDocument } from "@/lib/knowledge/url-policy";
import { classifyKnowledgeFailure, InputFailure } from "@/lib/knowledge/retry";
import { cleanupSupersededSourceFiles } from "@/lib/knowledge/service";
import { LightRagClient } from "@/lib/lightrag/client";
import { LightRagParseClient } from "@/lib/knowledge/parse-client";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import { indexRevisionForScopes, deleteMappedDocument } from "@/lib/lightrag/lifecycle";
import { serverEnv } from "@/lib/env";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

const BUCKET = "knowledge-files";
const LEASE_SECONDS = 90;
const POLL_MS = 1_000;

type ClaimedJob = {
  id: string;
  institution_id: string;
  source_id: string;
  revision_id: string;
  draft_id: string | null;
  operation: "parse_document" | "index_revision" | "delete_document";
  mapping_id: string | null;
};

type Source = { id: string; institution_id: string; kind: "file" | "text" | "url"; title: string; storage_path: string | null; content_text: string | null; source_url: string | null; mime_type: string | null; active_revision_id: string | null; is_active: boolean };

function safeMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "Pemrosesan sumber pengetahuan gagal.";
  return message.replace(/[\r\n]+/g, " ").slice(0, 500);
}

const env = serverEnv();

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
      if (job.draft_id) {
        const { data: draft, error: draftError } = await supabase.from("knowledge_parse_drafts")
          .select("id,institution_id").eq("id", job.draft_id).eq("institution_id", job.institution_id).maybeSingle();
        if (draftError || !draft) throw new InputFailure("JOB_TENANT_MISMATCH", "Draft tidak ditemukan atau tidak berada pada instansi yang sama.");
      }
      renewal = setInterval(() => { void renew(); }, 30_000);
      const typedSource = source as Source;

      switch (job.operation) {
        case "parse_document":
          await this.processParseJob(job, typedSource, supabase, controller.signal);
          break;
        case "index_revision":
          await this.processIndexJob(job, typedSource, supabase, controller.signal);
          break;
        case "delete_document":
          await this.processDeleteJob(job, supabase, controller.signal);
          break;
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

  private async processParseJob(job: ClaimedJob, typedSource: Source, supabase: ReturnType<typeof createAdminSupabase>, signal: AbortSignal) {
    if (typedSource.kind !== "file" || !typedSource.storage_path) {
      throw new InputFailure("INVALID_FILE_CONTENT", "Hanya sumber file yang dapat di-parse.");
    }
    const { data: draft, error: draftError } = await supabase.from("knowledge_parse_drafts")
      .select("id,original_checksum")
      .eq("id", job.draft_id!)
      .eq("institution_id", job.institution_id)
      .single();
    if (draftError || !draft) throw new InputFailure("INVALID_FILE_CONTENT", "Draft tidak ditemukan.");

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 5,
    });

    const { data: blob, error: storageError } = await supabase.storage.from(BUCKET).download(typedSource.storage_path);
    if (storageError || !blob) throw Object.assign(new Error("File sumber tidak dapat diunduh."), { code: "STORAGE_DOWNLOAD" });
    const bytes = new Uint8Array(await blob.arrayBuffer());

    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== draft.original_checksum) {
      throw new InputFailure("INPUT_CHECKSUM_MISMATCH", "Checksum file sumber tidak sesuai.");
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 15,
    });

    const parseClient = parseClientFor(job.institution_id);
    const workspaceKey = deriveWorkspaceKey({
      secret: env.LIGHTRAG_WORKSPACE_SECRET,
      institutionId: job.institution_id,
      agentId: GLOBAL_AGENT_ID,
    });
    const idempotencyKey = job.id;

    const created = await parseClient.createParseJob(
      workspaceKey,
      {
        parseJobKey: job.draft_id!,
        filename: typedSource.title,
        mediaType: typedSource.mime_type ?? "application/octet-stream",
        inputChecksum: checksum,
      },
      bytes,
      idempotencyKey,
      signal,
    );

    if (created.replayed) {
      await supabase.rpc("update_knowledge_job_progress", {
        p_job_id: job.id, p_worker_id: this.workerId, p_progress: 50,
      });
    }

    let parseJob = created;
    while (parseJob.status === "queued" || parseJob.status === "parsing") {
      if (signal.aborted) throw Object.assign(new Error("Lease pekerjaan berakhir."), { code: "LEASE_LOST" });
      await this.wait(2_000);
      parseJob = await parseClient.getParseJob(workspaceKey, job.draft_id!, signal);
    }

    if (parseJob.status === "failed") {
      const failure = parseJob.failure;
      throw Object.assign(new Error(failure?.code ?? "PROCESSING_FAILED"), {
        code: failure?.code ?? "PROCESSING_FAILED",
        retryable: failure?.retryable ?? true,
      });
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 60,
    });

    const manifest = await parseClient.getParseManifest(workspaceKey, job.draft_id!, signal);
    if (manifest.inputChecksum !== checksum) {
      throw new InputFailure("INPUT_CHECKSUM_MISMATCH", "Checksum input pada manifest tidak sesuai.");
    }

    const markdownBytes = await parseClient.downloadParseArtifact(workspaceKey, job.draft_id!, "markdown", signal);
    const markdownChecksum = createHash("sha256").update(markdownBytes).digest("hex");
    if (markdownChecksum !== manifest.markdownChecksum) {
      throw new InputFailure("APPROVED_MARKDOWN_CHECKSUM_MISMATCH", "Checksum markdown tidak sesuai.");
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 75,
    });

    let derivativeBytes: Uint8Array | undefined;
    if (manifest.artifacts.derivative) {
      derivativeBytes = await parseClient.downloadParseArtifact(workspaceKey, job.draft_id!, "derivative", signal);
    }

    const parserMarkdownPath = `${job.institution_id}/${job.source_id}/${job.revision_id}/parser-markdown.md`;
    const derivativePath = derivativeBytes
      ? `${job.institution_id}/${job.source_id}/${job.revision_id}/derivative`
      : null;

    const { error: mdUploadError } = await supabase.storage.from(BUCKET).upload(parserMarkdownPath, markdownBytes, {
      contentType: "text/markdown",
      upsert: true,
    });
    if (mdUploadError) throw mdUploadError;

    if (derivativePath && derivativeBytes) {
      const { error: derivUploadError } = await supabase.storage.from(BUCKET).upload(derivativePath, derivativeBytes, {
        contentType: typedSource.mime_type ?? "application/octet-stream",
        upsert: true,
      });
      if (derivUploadError) throw derivUploadError;
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 90,
    });

    const { error: completeError } = await supabase.rpc("complete_knowledge_parse", {
      p_job_id: job.id,
      p_draft_id: job.draft_id!,
      p_parser_version: manifest.parserVersion,
      p_pipeline_version: manifest.pipelineVersion,
      p_parser_markdown_path: parserMarkdownPath,
      p_derivative_path: derivativePath ?? "",
      p_parse_metadata: { canonicalMediaType: manifest.canonicalMediaType },
      p_parse_statistics: manifest.statistics,
      p_warnings: manifest.warnings,
    });
    if (completeError) throw completeError;

    await parseClient.deleteParseJob(workspaceKey, job.draft_id!, job.id, signal);
  }

  private async processIndexJob(job: ClaimedJob, typedSource: Source, supabase: ReturnType<typeof createAdminSupabase>, signal: AbortSignal) {
    let bytes: Uint8Array; let mimeType: string;

    if (job.draft_id) {
      const { data: draft, error: draftError } = await supabase.from("knowledge_parse_drafts")
        .select("final_markdown_path,final_markdown_checksum")
        .eq("id", job.draft_id)
        .eq("institution_id", job.institution_id)
        .single();
      if (draftError || !draft || !draft.final_markdown_path || !draft.final_markdown_checksum) {
        throw new InputFailure("INVALID_FILE_CONTENT", "Draft belum memiliki markdown final.");
      }
      const { data: blob, error: storageError } = await supabase.storage.from(BUCKET).download(draft.final_markdown_path);
      if (storageError || !blob) throw Object.assign(new Error("Markdown final tidak dapat diunduh."), { code: "STORAGE_DOWNLOAD" });
      bytes = new Uint8Array(await blob.arrayBuffer());

      const checksum = createHash("sha256").update(bytes).digest("hex");
      if (checksum !== draft.final_markdown_checksum) {
        throw new InputFailure("APPROVED_MARKDOWN_CHECKSUM_MISMATCH", "Checksum markdown final tidak sesuai.");
      }
      mimeType = "text/markdown";
    } else if (typedSource.kind === "file") {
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
      bytes = remote.bytes; mimeType = remote.contentType;
    }
    if (signal.aborted) throw Object.assign(new Error("Lease pekerjaan berakhir."), { code: "LEASE_LOST" });

    await indexRevisionForScopes({
      db: supabase,
      clientForAgent: () => clientFor(job.institution_id),
      workspaceSecret: env.LIGHTRAG_WORKSPACE_SECRET,
      institutionId: job.institution_id,
      sourceId: job.source_id,
      revisionId: job.revision_id,
      jobId: job.id,
      workerId: this.workerId,
      mediaType: normalizeKnowledgeMediaType(mimeType),
      bytes,
      agentIds: [GLOBAL_AGENT_ID],
      signal,
    });

    if (typedSource.kind === "file" && typedSource.active_revision_id !== null) {
      try {
        await cleanupSupersededSourceFiles({ institutionId: job.institution_id, sourceId: job.source_id, activatedRevisionId: job.revision_id });
      } catch (cleanupError) {
        const failure = classifyKnowledgeFailure(cleanupError);
        console.error("knowledge-worker post-activation cleanup failed", JSON.stringify({ jobId: job.id, ...failure, message: safeMessage(cleanupError) }));
      }
    }
  }

  private async processDeleteJob(job: ClaimedJob, supabase: ReturnType<typeof createAdminSupabase>, signal: AbortSignal) {
    if (!job.mapping_id) throw new InputFailure("DELETE_MAPPING_MISSING", "Pemetaan dokumen tidak tersedia.");
    const { data: mapping, error } = await supabase
      .from("lightrag_document_mappings")
      .select("id,institution_id,agent_id,workspace_key,document_key,content_checksum,pipeline_hash")
      .eq("id", job.mapping_id)
      .eq("institution_id", job.institution_id)
      .single();
    if (error || !mapping) throw new InputFailure("DELETE_MAPPING_MISSING", "Pemetaan dokumen tidak tersedia.");
    await deleteMappedDocument({
      db: supabase,
      client: clientFor(job.institution_id),
      jobId: job.id,
      workerId: this.workerId,
      mapping,
      signal,
    });
  }
}

function parseClientFor(institutionId: string) {
  return new LightRagParseClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 300_000,
  });
}

function clientFor(institutionId: string) {
  return new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 120_000,
  });
}

function normalizeKnowledgeMediaType(value: string) {
  const normalized = value.split(";", 1)[0].trim().toLowerCase();
  if (normalized === "application/pdf" || normalized === "text/plain" ||
      normalized === "text/markdown" || normalized === "text/x-markdown" ||
      normalized === "text/html") return normalized;
  throw new InputFailure(
    "UNSUPPORTED_MEDIA_TYPE",
    "Jenis dokumen belum didukung oleh pemrosesan pengetahuan.",
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const worker = new KnowledgeWorker();
  const shutdown = () => { worker.stop(); void worker.drain().finally(() => process.exit(0)); };
  process.once("SIGINT", shutdown); process.once("SIGTERM", shutdown);
  void worker.run().catch((error) => { console.error("knowledge-worker terminated", safeMessage(error)); process.exitCode = 1; });
}

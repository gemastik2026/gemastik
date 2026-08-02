import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { fetchPublicDocument } from "@/lib/knowledge/url-policy";
import {
  InputFailure,
  safeWorkerFailure,
  SupersededKnowledgeJobError,
} from "@/lib/knowledge/retry";
import { normalizeKnowledgeMediaType } from "@/lib/knowledge/schema";
import { downloadVerifiedKnowledgeSnapshot } from "@/lib/knowledge/snapshots";
import { LightRagClient } from "@/lib/lightrag/client";
import { LightRagParseClient } from "@/lib/knowledge/parse-client";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import { indexRevisionForScopes, deleteMappedDocument } from "@/lib/lightrag/lifecycle";
import { serverEnv } from "@/lib/env";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

const BUCKET = "knowledge-files";
const LEASE_SECONDS = 90;
const POLL_MS = 1_000;
const RENEWAL_INTERVAL_MS = 30_000;

export type ClaimedJob = {
  id: string;
  institution_id: string;
  source_id: string;
  revision_id: string | null;
  draft_id: string | null;
  operation: "parse_document" | "index_revision" | "delete_document";
  mapping_id: string | null;
  campaign_item_id?: string;
};

export type KnowledgeSourceRow = {
  id: string;
  institution_id: string;
  kind: "file" | "text" | "url" | "web";
  title: string;
  storage_path: string | null;
  content_text: string | null;
  source_url: string | null;
  mime_type: string | null;
  active_revision_id: string | null;
  latest_revision_id: string | null;
  is_active: boolean;
};

export type KnowledgeRevisionRow = {
  id: string;
  institution_id: string;
  source_id: string;
  title_snapshot: string | null;
  content_storage_bucket: string | null;
  content_storage_path: string | null;
  content_checksum: string | null;
  superseded_at: string | null;
};

export type WorkerFailureLog = {
  jobId: string;
  sourceId: string;
  revisionId: string | null;
  code: string;
  retryable: boolean;
};

type StorageDownloadResult =
  | { data: Blob; error: null }
  | { data: null; error: { message: string } };

export type KnowledgeWorkerDependencies = {
  workerId: string;
  env: Pick<ReturnType<typeof serverEnv>, "LIGHTRAG_WORKSPACE_SECRET">;
  db(): ReturnType<typeof createAdminSupabase>;
  storage: {
    download(bucket: string, path: string): Promise<StorageDownloadResult>;
    upload(
      bucket: string,
      path: string,
      bytes: Uint8Array,
      options: { contentType: string; upsert: boolean },
    ): Promise<{ error: { message: string } | null }>;
  };
  fetchPublicDocument: typeof fetchPublicDocument;
  lightRagClient(institutionId: string): LightRagClient;
  parseClient(institutionId: string): LightRagParseClient;
  downloadSnapshot(input: {
    bucket: string;
    path: string;
    expectedChecksum: string;
    institutionId?: string;
    sourceId?: string;
  }): Promise<string>;
  log(entry: WorkerFailureLog): void;
  renewalIntervalMs?: number;
};

export class KnowledgeWorker {
  private stopping = false;
  private active: Promise<void> | undefined;
  readonly workerId: string;

  constructor(private readonly deps: KnowledgeWorkerDependencies) {
    this.workerId = deps.workerId;
  }

  stop() { this.stopping = true; }

  async run() {
    while (!this.stopping) {
      const supabase = this.deps.db();
      const { data, error } = await supabase.rpc("claim_knowledge_job", {
        worker_id: this.workerId,
        lease_seconds: LEASE_SECONDS,
      });
      if (error) {
        console.error("knowledge-worker claim failed", { code: safeWorkerFailure(error).code });
        await this.wait(POLL_MS);
        continue;
      }
      const job = data?.[0] as ClaimedJob | undefined;
      if (!job) { await this.wait(POLL_MS); continue; }
      this.active = this.process(job).finally(() => { this.active = undefined; });
      await this.active;
    }
  }

  async drain() { if (this.active) await this.active; }
  private wait(milliseconds: number) { return new Promise<void>((resolve) => setTimeout(resolve, milliseconds)); }

  async process(job: ClaimedJob) {
    const supabase = this.deps.db();
    const controller = new AbortController();
    let leaseLost = false;
    const renew = async () => {
      const { data, error } = await supabase.rpc("renew_knowledge_job_lease", {
        job_id: job.id,
        worker_id: this.workerId,
        lease_seconds: LEASE_SECONDS,
      });
      if (error || data !== true) {
        leaseLost = true;
        controller.abort(new Error("Knowledge job lease lost"));
      }
    };
    let renewal: ReturnType<typeof setInterval> | undefined;
    try {
      const source = await this.loadSource(supabase, job);
      this.validateOperation(job, source);
      const revision = job.operation === "index_revision"
        ? await this.loadRevision(supabase, job)
        : null;
      renewal = setInterval(() => { void renew(); }, this.deps.renewalIntervalMs ?? RENEWAL_INTERVAL_MS);

      switch (job.operation) {
        case "parse_document":
          await this.processParseJob(job, source, supabase, controller.signal);
          break;
        case "index_revision":
          await this.processIndexJob(job, source, revision!, supabase, controller.signal);
          break;
        case "delete_document":
          await this.processDeleteJob(job, supabase, controller.signal);
          break;
      }
    } catch (error) {
      await this.handleFailure(job, supabase, error, leaseLost);
    } finally {
      if (renewal) clearInterval(renewal);
    }
  }

  private async loadSource(
    supabase: ReturnType<typeof createAdminSupabase>,
    job: ClaimedJob,
  ): Promise<KnowledgeSourceRow> {
    const { data: source, error } = await supabase.from("knowledge_sources")
      .select("id,institution_id,kind,title,storage_path,content_text,source_url,mime_type,active_revision_id,latest_revision_id,is_active")
      .eq("id", job.source_id)
      .eq("institution_id", job.institution_id)
      .maybeSingle();
    if (error || !source || source.institution_id !== job.institution_id) {
      throw new InputFailure("JOB_TENANT_MISMATCH", "Pekerjaan dan sumber pengetahuan tidak berada pada instansi yang sama.");
    }
    return source as KnowledgeSourceRow;
  }

  private async loadRevision(
    supabase: ReturnType<typeof createAdminSupabase>,
    job: ClaimedJob,
  ): Promise<KnowledgeRevisionRow> {
    const { data: revision, error } = await supabase.from("knowledge_source_revisions")
      .select("id,institution_id,source_id,title_snapshot,content_storage_bucket,content_storage_path,content_checksum,superseded_at")
      .eq("id", job.revision_id!)
      .eq("institution_id", job.institution_id)
      .eq("source_id", job.source_id)
      .maybeSingle();
    if (error || !revision || revision.institution_id !== job.institution_id || revision.source_id !== job.source_id) {
      throw new InputFailure("JOB_TENANT_MISMATCH", "Pekerjaan dan revisi tidak berada pada instansi yang sama.");
    }
    return revision as KnowledgeRevisionRow;
  }

  private validateOperation(job: ClaimedJob, source: KnowledgeSourceRow) {
    switch (job.operation) {
      case "parse_document":
        if (!job.draft_id) throw new InputFailure("DRAFT_REQUIRED", "Draft tidak tersedia.");
        if (!source.is_active) throw new SupersededKnowledgeJobError();
        break;
      case "index_revision":
        if (!job.revision_id) throw new InputFailure("REVISION_REQUIRED", "Revisi tidak tersedia.");
        if (!source.is_active) throw new SupersededKnowledgeJobError();
        break;
      case "delete_document":
        if (!job.revision_id || !job.mapping_id) {
          throw new InputFailure("DELETE_MAPPING_MISSING", "Pemetaan dokumen tidak tersedia.");
        }
        break;
    }
  }

  private log(job: ClaimedJob, failure: { code: string; retryable: boolean }) {
    this.deps.log({
      jobId: job.id,
      sourceId: job.source_id,
      revisionId: job.revision_id,
      code: failure.code,
      retryable: failure.retryable,
    });
  }

  private async handleFailure(
    job: ClaimedJob,
    supabase: ReturnType<typeof createAdminSupabase>,
    error: unknown,
    leaseLost: boolean,
  ) {
    if (error instanceof SupersededKnowledgeJobError) {
      await this.finalizeSuperseded(job, supabase);
      this.log(job, { code: "JOB_SUPERSEDED", retryable: false });
      return;
    }
    if (leaseLost) {
      const { data: jobRow } = await supabase.from("knowledge_jobs")
        .select("status")
        .eq("id", job.id)
        .maybeSingle();
      if (jobRow?.status === "superseded" && job.operation === "index_revision") {
        await this.finalizeSuperseded(job, supabase);
      }
      return;
    }
    const failure = safeWorkerFailure(error);
    this.log(job, failure);
    const { error: failError } = await supabase.rpc("fail_knowledge_job", {
      job_id: job.id,
      worker_id: this.workerId,
      retryable: failure.retryable,
      failure: { code: failure.code, message: failure.message },
    });
    if (failError) {
      const reported = safeWorkerFailure(failError);
      this.log(job, reported);
    }
  }

  private async finalizeSuperseded(
    job: ClaimedJob,
    supabase: ReturnType<typeof createAdminSupabase>,
  ) {
    if (job.operation !== "index_revision" || !job.revision_id) return;
    const { data: mappings } = await supabase.from("lightrag_document_mappings")
      .select("id")
      .eq("revision_id", job.revision_id)
      .eq("institution_id", job.institution_id);
    const { error } = await supabase.rpc("finalize_superseded_knowledge_job", {
      job_id: job.id,
      expected_mapping_ids: (mappings ?? []).map((row) => row.id),
    });
    if (error) {
      const reported = safeWorkerFailure(error);
      this.log(job, reported);
    }
  }

  private async processParseJob(
    job: ClaimedJob,
    source: KnowledgeSourceRow,
    supabase: ReturnType<typeof createAdminSupabase>,
    signal: AbortSignal,
  ) {
    if (source.kind !== "file" || !source.storage_path) {
      throw new InputFailure("INVALID_FILE_CONTENT", "Hanya sumber file yang dapat di-parse.");
    }
    const draftId = job.draft_id!;
    const { data: draft, error: draftError } = await supabase.from("knowledge_parse_drafts")
      .select("id,original_checksum")
      .eq("id", draftId)
      .eq("institution_id", job.institution_id)
      .single();
    if (draftError || !draft) throw new InputFailure("INVALID_FILE_CONTENT", "Draft tidak ditemukan.");

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 5,
    });

    const downloaded = await this.deps.storage.download(BUCKET, source.storage_path);
    if (!downloaded.data) throw Object.assign(new Error("File sumber tidak dapat diunduh."), { code: "STORAGE_DOWNLOAD" });
    const bytes = new Uint8Array(await downloaded.data.arrayBuffer());

    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== draft.original_checksum) {
      throw new InputFailure("INPUT_CHECKSUM_MISMATCH", "Checksum file sumber tidak sesuai.");
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 15,
    });

    const parseClient = this.deps.parseClient(job.institution_id);
    const workspaceKey = deriveWorkspaceKey({
      secret: this.deps.env.LIGHTRAG_WORKSPACE_SECRET,
      institutionId: job.institution_id,
      agentId: GLOBAL_AGENT_ID,
    });
    const idempotencyKey = job.id;

    const created = await parseClient.createParseJob(
      workspaceKey,
      {
        parseJobKey: draftId,
        filename: source.title,
        mediaType: source.mime_type ?? "application/octet-stream",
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
      parseJob = await parseClient.getParseJob(workspaceKey, draftId, signal);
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

    const manifest = await parseClient.getParseManifest(workspaceKey, draftId, signal);
    if (manifest.inputChecksum !== checksum) {
      throw new InputFailure("INPUT_CHECKSUM_MISMATCH", "Checksum input pada manifest tidak sesuai.");
    }

    const markdownBytes = await parseClient.downloadParseArtifact(workspaceKey, draftId, "markdown", signal);
    const markdownChecksum = createHash("sha256").update(markdownBytes).digest("hex");
    if (markdownChecksum !== manifest.markdownChecksum) {
      throw new InputFailure("APPROVED_MARKDOWN_CHECKSUM_MISMATCH", "Checksum markdown tidak sesuai.");
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 75,
    });

    let derivativeBytes: Uint8Array | undefined;
    if (manifest.artifacts.derivative) {
      derivativeBytes = await parseClient.downloadParseArtifact(workspaceKey, draftId, "derivative", signal);
    }

    const parserMarkdownPath = [job.institution_id, job.source_id, "drafts", draftId, "parser-markdown.md"].join("/");
    const derivativePath = derivativeBytes
      ? [job.institution_id, job.source_id, "drafts", draftId, "derivative"].join("/")
      : null;

    const { error: mdUploadError } = await this.deps.storage.upload(BUCKET, parserMarkdownPath, markdownBytes, {
      contentType: "text/markdown",
      upsert: true,
    });
    if (mdUploadError) throw new Error(mdUploadError.message);

    if (derivativePath && derivativeBytes) {
      const { error: derivUploadError } = await this.deps.storage.upload(BUCKET, derivativePath, derivativeBytes, {
        contentType: source.mime_type ?? "application/octet-stream",
        upsert: true,
      });
      if (derivUploadError) throw new Error(derivUploadError.message);
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id, p_worker_id: this.workerId, p_progress: 90,
    });

    const { error: completeError } = await supabase.rpc("complete_knowledge_parse", {
      p_job_id: job.id,
      p_draft_id: draftId,
      p_parser_version: manifest.parserVersion,
      p_pipeline_version: manifest.pipelineVersion,
      p_parser_markdown_path: parserMarkdownPath,
      p_derivative_path: derivativePath ?? "",
      p_parse_metadata: { canonicalMediaType: manifest.canonicalMediaType },
      p_parse_statistics: manifest.statistics,
      p_warnings: manifest.warnings,
    });
    if (completeError) throw completeError;

    await parseClient.deleteParseJob(workspaceKey, draftId, job.id, signal);
  }

  private async processIndexJob(
    job: ClaimedJob,
    source: KnowledgeSourceRow,
    revision: KnowledgeRevisionRow,
    supabase: ReturnType<typeof createAdminSupabase>,
    signal: AbortSignal,
  ) {
    let bytes: Uint8Array;
    let mimeType: string;

    if (isLegacyIngestionFallback(job, revision)) {
      const legacy = await this.loadLegacyPayload(job, source);
      bytes = legacy.bytes;
      mimeType = legacy.mimeType;
    } else {
      if (revision.title_snapshot === null || revision.content_storage_path === null || revision.content_checksum === null) {
        throw new InputFailure("REVISION_SNAPSHOT_MISSING", "Revisi belum memiliki snapshot konten.");
      }
      const { data: isLatest, error: latestError } = await supabase.rpc("is_knowledge_job_latest", {
        job_id: job.id,
        worker_id: this.workerId,
      });
      if (latestError) throw latestError;
      if (isLatest !== true) throw new SupersededKnowledgeJobError();

      const markdown = await this.deps.downloadSnapshot({
        bucket: revision.content_storage_bucket ?? BUCKET,
        path: revision.content_storage_path,
        expectedChecksum: revision.content_checksum,
        institutionId: job.institution_id,
        sourceId: job.source_id,
      });
      bytes = new Uint8Array(new TextEncoder().encode(markdown));
      mimeType = "text/markdown";
    }
    if (signal.aborted) throw Object.assign(new Error("Lease pekerjaan berakhir."), { code: "LEASE_LOST" });

    const result = await indexRevisionForScopes({
      db: supabase,
      clientForAgent: () => this.deps.lightRagClient(job.institution_id),
      workspaceSecret: this.deps.env.LIGHTRAG_WORKSPACE_SECRET,
      institutionId: job.institution_id,
      sourceId: job.source_id,
      revisionId: job.revision_id!,
      jobId: job.id,
      workerId: this.workerId,
      mediaType: adapterMediaType(mimeType),
      bytes,
      agentIds: [GLOBAL_AGENT_ID],
      signal,
      beforeActivate: async () => {
        const { data: stillLatest, error: recheckError } = await supabase.rpc("is_knowledge_job_latest", {
          job_id: job.id,
          worker_id: this.workerId,
        });
        if (recheckError) throw recheckError;
        if (stillLatest !== true) throw new SupersededKnowledgeJobError();
      },
    });

    if (result.activated !== true) {
      const { error: finalizeError } = await supabase.rpc("finalize_superseded_knowledge_job", {
        job_id: job.id,
        expected_mapping_ids: result.mappings.map((mapping) => mapping.id),
      });
      if (finalizeError) throw finalizeError;
      throw new SupersededKnowledgeJobError();
    }
  }

  private async loadLegacyPayload(
    job: ClaimedJob,
    source: KnowledgeSourceRow,
  ): Promise<{ bytes: Uint8Array; mimeType: string }> {
    if (source.kind === "web") {
      throw new InputFailure("REVISION_SNAPSHOT_MISSING", "Sumber web belum memiliki snapshot konten.");
    }
    if (source.kind === "file") {
      if (!source.storage_path || !source.mime_type) throw new InputFailure("INVALID_FILE_CONTENT", "Metadata file sumber tidak lengkap.");
      const downloaded = await this.deps.storage.download(BUCKET, source.storage_path);
      if (!downloaded.data) throw Object.assign(new Error("File sumber tidak dapat diunduh."), { code: "STORAGE_DOWNLOAD" });
      return { bytes: new Uint8Array(await downloaded.data.arrayBuffer()), mimeType: source.mime_type };
    }
    if (source.kind === "text") {
      if (!source.content_text) throw new InputFailure("INVALID_FILE_CONTENT", "Teks sumber kosong.");
      return { bytes: new TextEncoder().encode(source.content_text), mimeType: "text/plain" };
    }
    throw new InputFailure(
      "REVISION_SNAPSHOT_MISSING",
      "Sumber URL belum memiliki snapshot konten; URL hanya diambil saat sumber dibuat.",
    );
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
      client: this.deps.lightRagClient(job.institution_id),
      jobId: job.id,
      workerId: this.workerId,
      mapping,
      signal,
    });
  }
}

function isLegacyIngestionFallback(job: ClaimedJob, revision: KnowledgeRevisionRow): boolean {
  return job.operation === "index_revision"
    && revision.content_storage_path === null
    && revision.title_snapshot === null;
}

function adapterMediaType(value: string) {
  try {
    return normalizeKnowledgeMediaType(value);
  } catch {
    throw new InputFailure(
      "UNSUPPORTED_MEDIA_TYPE",
      "Jenis dokumen belum didukung oleh pemrosesan pengetahuan.",
    );
  }
}

function productionDeps(): KnowledgeWorkerDependencies {
  const env = serverEnv();
  const supabase = createAdminSupabase();
  return {
    workerId: `knowledge-${process.pid}-${crypto.randomUUID()}`,
    env,
    db: () => createAdminSupabase(),
    storage: {
      download: async (bucket: string, path: string): Promise<StorageDownloadResult> => {
        const { data, error } = await supabase.storage.from(bucket).download(path);
        if (error || !data) return { data: null, error: { message: error?.message ?? "Object not found" } };
        return { data, error: null };
      },
      upload: async (bucket: string, path: string, bytes: Uint8Array, options: { contentType: string; upsert: boolean }) => {
        const { error } = await supabase.storage.from(bucket).upload(path, bytes, options);
        return { error };
      },
    },
    fetchPublicDocument: () => {
      throw new InputFailure(
        "URL_FETCH_FORBIDDEN",
        "Worker tidak mengambil URL; sumber URL diambil sekali saat dibuat.",
      );
    },
    lightRagClient: (institutionId) => new LightRagClient({
      baseUrl: env.LIGHTRAG_ADAPTER_URL,
      token: env.LIGHTRAG_SERVICE_TOKEN,
      signingSecret: env.LIGHTRAG_SIGNING_SECRET,
      timeoutMs: 120_000,
    }),
    parseClient: (institutionId) => new LightRagParseClient({
      baseUrl: env.LIGHTRAG_ADAPTER_URL,
      token: env.LIGHTRAG_SERVICE_TOKEN,
      signingSecret: env.LIGHTRAG_SIGNING_SECRET,
      timeoutMs: 300_000,
    }),
    downloadSnapshot: downloadVerifiedKnowledgeSnapshot,
    log: (entry) => console.error("knowledge-worker failure", JSON.stringify(entry)),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const worker = new KnowledgeWorker(productionDeps());
  const shutdown = () => { worker.stop(); void worker.drain().finally(() => process.exit(0)); };
  process.once("SIGINT", shutdown); process.once("SIGTERM", shutdown);
  void worker.run().catch((error) => {
    console.error("knowledge-worker terminated", safeWorkerFailure(error).code);
    process.exitCode = 1;
  });
}

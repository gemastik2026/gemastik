import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { fetchPublicDocument } from "@/lib/knowledge/url-policy";
import { classifyKnowledgeFailure, InputFailure } from "@/lib/knowledge/retry";
import { normalizeKnowledgeMediaType } from "@/lib/knowledge/schema";
import { createKnowledgeParseMetadata } from "@/lib/knowledge/parse-metadata";
import { cleanupSupersededSourceFiles } from "@/lib/knowledge/storage-cleanup";
import { knowledgeStoragePath, loadKnowledgeSpaceById } from "@/lib/knowledge/context";
import { LightRagClient } from "@/lib/lightrag/client";
import { LightRagParseClient } from "@/lib/knowledge/parse-client";
import { deriveKnowledgeParseJobKey, deriveWorkspaceKey } from "@/lib/lightrag/keys";
import {
  indexRevisionWithoutServing,
  stageRevisionForServingScopes,
  deleteRevisionFromServingScopes,
  deleteMappedDocument,
  type ServingMapping,
} from "@/lib/lightrag/lifecycle";
import type { AdapterMediaType } from "@/lib/lightrag/client";
import { serverEnv } from "@/lib/env";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { stableFailureCode } from "@/lib/audit/sanitize";
import {
  safeKnowledgePublicationEvent,
  scrapeMetricLines,
  type KnowledgePublicationAction,
  type KnowledgePublicationState,
} from "@/lib/web-scraping/telemetry";

const BUCKET = "knowledge-files";
const LEASE_SECONDS = 90;
const POLL_MS = 1_000;

type ClaimedJob = {
  id: string;
  knowledge_space_id: string;
  source_id: string;
  revision_id: string | null;
  draft_id: string | null;
  operation: "parse_document" | "index_revision" | "delete_document";
  mapping_id: string | null;
  campaign_item_id?: string;
};

export type ClaimedPublicationJob = {
  id: string;
  spaceId: string;
  sourceId: string;
  revisionId: string;
  action: "publish" | "unpublish";
  artifactBucket: "knowledge-files" | "web-scrape-files";
  artifactStorageKey: string;
  artifactMediaType: AdapterMediaType;
  artifactChecksum: string;
  expectedMappingIds: string[];
  attempt: number;
  maxAttempts: number;
  leaseOwner: string;
  remoteMutationStartedAt: string | null;
};

export type KnowledgeWorkerDependencies = {
  createDb?(): SupabaseClient<Database>;
  claimPublicationJob?(
    db: SupabaseClient<Database>,
    workerId: string,
  ): Promise<ClaimedPublicationJob | null>;
  claimKnowledgeJob?(db: SupabaseClient<Database>, workerId: string): Promise<ClaimedJob | null>;
  processPublication?: (
    publication: ClaimedPublicationJob,
    db: SupabaseClient<Database>,
    signal: AbortSignal,
  ) => Promise<void>;
  processIngestion?: (
    job: ClaimedJob,
    db: SupabaseClient<Database>,
    signal: AbortSignal,
  ) => Promise<void>;
  workspaceSecret?: string;
  clientFor?(): LightRagClient;
};

type Source = {
  id: string;
  knowledge_space_id: string;
  kind: "file" | "text" | "url";
  title: string;
  storage_path: string | null;
  content_text: string | null;
  source_url: string | null;
  mime_type: string | null;
  active_revision_id: string | null;
  is_active: boolean;
};

function safeMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "Pemrosesan sumber pengetahuan gagal.";
  return message.replace(/[\r\n]+/g, " ").slice(0, 500);
}

function safeErrorDetails(error: unknown) {
  if (!error || typeof error !== "object") return { value: String(error) };
  const candidate = error as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    details?: unknown;
    hint?: unknown;
    status?: unknown;
  };
  return {
    name: typeof candidate.name === "string" ? candidate.name : undefined,
    code: typeof candidate.code === "string" ? candidate.code : undefined,
    message: typeof candidate.message === "string" ? candidate.message : undefined,
    details: typeof candidate.details === "string" ? candidate.details.slice(0, 300) : undefined,
    hint: typeof candidate.hint === "string" ? candidate.hint.slice(0, 300) : undefined,
    status: typeof candidate.status === "number" ? candidate.status : undefined,
  };
}

function logPublicationMetrics(
  publication: ClaimedPublicationJob,
  input: {
    action: KnowledgePublicationAction;
    toState: KnowledgePublicationState;
    outcome: "success" | "failure";
    failureCode?: string;
  },
): void {
  const action: "knowledge.published" | "knowledge.unpublished" =
    input.action === "publish" ? "knowledge.published" : "knowledge.unpublished";
  try {
    const event = safeKnowledgePublicationEvent({
      portal: "platform",
      contextInstitutionId: null,
      resourceId: publication.sourceId,
      action: input.action,
      toState: input.toState,
      outcome: input.outcome,
      ...(input.failureCode ? { failureCode: input.failureCode } : {}),
    });
    for (const line of scrapeMetricLines(action, event)) console.info(line);
  } catch (error) {
    const code =
      stableFailureCode((error as { code?: string }).code) ?? "KNOWLEDGE_TELEMETRY_FAILED";
    console.error(`knowledge-worker publication telemetry rejected ${code}`);
  }
}

function workerEnv() {
  return serverEnv();
}

export async function claimPublicationJob(
  db: SupabaseClient<Database>,
  workerId: string,
  leaseSeconds = LEASE_SECONDS,
): Promise<ClaimedPublicationJob | null> {
  const { data, error } = await db.rpc("claim_knowledge_publication_job", {
    worker_id: workerId,
    lease_seconds: leaseSeconds,
  });
  if (error) throw error;
  const row = data[0] as unknown as
    | {
        id: string;
        knowledge_space_id?: string;
        source_id: string;
        revision_id: string;
        action: "publish" | "unpublish";
        artifact_bucket: "knowledge-files" | "web-scrape-files";
        artifact_storage_key: string;
        artifact_media_type: AdapterMediaType;
        artifact_checksum: string;
        expected_mapping_ids: string[];
        attempt: number;
        max_attempts: number;
        lease_owner: string;
        remote_mutation_started_at: string | null;
      }
    | undefined;
  if (!row) return null;
  let spaceId = row.knowledge_space_id;
  if (!spaceId) {
    const { data: source, error: sourceError } = await db
      .from("knowledge_sources")
      .select("knowledge_space_id")
      .eq("id", row.source_id)
      .maybeSingle();
    if (sourceError) throw sourceError;
    spaceId =
      typeof source?.knowledge_space_id === "string" ? source.knowledge_space_id : undefined;
  }
  if (!spaceId) throw new Error("KNOWLEDGE_PUBLICATION_SPACE_MISSING");
  return {
    id: row.id,
    spaceId,
    sourceId: row.source_id,
    revisionId: row.revision_id,
    action: row.action,
    artifactBucket: row.artifact_bucket,
    artifactStorageKey: row.artifact_storage_key,
    artifactMediaType: row.artifact_media_type,
    artifactChecksum: row.artifact_checksum,
    expectedMappingIds: row.expected_mapping_ids,
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    leaseOwner: row.lease_owner,
    remoteMutationStartedAt: row.remote_mutation_started_at,
  };
}

export async function claimKnowledgeJob(
  db: SupabaseClient<Database>,
  workerId: string,
  leaseSeconds = LEASE_SECONDS,
): Promise<ClaimedJob | null> {
  const { data, error } = await db.rpc("claim_knowledge_job", {
    worker_id: workerId,
    lease_seconds: leaseSeconds,
  });
  if (error) throw error;
  const job = data[0] as ClaimedJob | undefined;
  return job ?? null;
}

export async function markKnowledgePublicationRemoteStarted(
  db: SupabaseClient<Database>,
  jobId: string,
  workerId: string,
): Promise<void> {
  const { error } = await db.rpc("mark_knowledge_publication_remote_started", {
    job_id: jobId,
    worker_id: workerId,
  });
  if (error) throw error;
}

export async function completeKnowledgePublish(
  db: SupabaseClient<Database>,
  jobId: string,
  workerId: string,
  expectedMappingIds: string[],
): Promise<void> {
  const { error } = await db.rpc("complete_knowledge_publish", {
    job_id: jobId,
    worker_id: workerId,
    expected_mapping_ids: expectedMappingIds,
  });
  if (error) throw error;
}

export async function completeKnowledgePublishRollback(
  db: SupabaseClient<Database>,
  jobId: string,
  workerId: string,
  expectedMappingIds: string[],
  failure: { code: string; message: string },
): Promise<void> {
  const { error } = await db.rpc("complete_knowledge_publish_rollback", {
    job_id: jobId,
    worker_id: workerId,
    expected_mapping_ids: expectedMappingIds,
    failure,
  });
  if (error) throw error;
}

export async function completeKnowledgeUnpublish(
  db: SupabaseClient<Database>,
  jobId: string,
  workerId: string,
  expectedMappingIds: string[],
): Promise<void> {
  const { error } = await db.rpc("complete_knowledge_unpublish", {
    job_id: jobId,
    worker_id: workerId,
    expected_mapping_ids: expectedMappingIds,
  });
  if (error) throw error;
}

export async function failKnowledgePublication(
  db: SupabaseClient<Database>,
  jobId: string,
  workerId: string,
  failure: { code: string; message: string },
): Promise<void> {
  const { error } = await db.rpc("fail_knowledge_publication", {
    job_id: jobId,
    worker_id: workerId,
    failure,
  });
  if (error) throw error;
}

async function downloadPublicationArtifact(
  db: SupabaseClient<Database>,
  publication: ClaimedPublicationJob,
): Promise<Uint8Array> {
  const { data: blob, error } = await db.storage
    .from(publication.artifactBucket)
    .download(publication.artifactStorageKey);
  if (error) {
    throw Object.assign(new Error("STORAGE_DOWNLOAD"), { code: "STORAGE_DOWNLOAD" });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== publication.artifactChecksum) {
    throw Object.assign(new Error("ARTIFACT_CHECKSUM_MISMATCH"), {
      code: "ARTIFACT_CHECKSUM_MISMATCH",
      retryable: false,
    });
  }
  return bytes;
}

async function loadServingMappings(
  db: SupabaseClient<Database>,
  spaceId: string,
  mappingIds: string[],
): Promise<ServingMapping[]> {
  if (mappingIds.length === 0) return [];
  const { data, error } = await db
    .from("lightrag_document_mappings")
    .select("id,agent_id,workspace_key,document_key,content_checksum,pipeline_hash")
    .eq("knowledge_space_id", spaceId)
    .in("id", mappingIds);
  if (error) throw error;
  return data.map((row) => ({
    id: row.id,
    agentId: row.agent_id,
    workspaceKey: row.workspace_key,
    documentKey: row.document_key,
    contentChecksum: row.content_checksum,
    pipelineHash: row.pipeline_hash,
    state: "processed" as const,
  }));
}

export class KnowledgeWorker {
  private stopping = false;
  private active: Promise<void> | undefined;
  readonly workerId: string;

  constructor(
    workerId = `knowledge-${String(process.pid)}-${crypto.randomUUID()}`,
    private readonly deps: KnowledgeWorkerDependencies = {},
  ) {
    this.workerId = workerId;
  }
  stop() {
    this.stopping = true;
  }

  async run() {
    while (!this.stopping) {
      await this.runOne();
    }
  }

  /** Processes exactly one unit of work: a publication job first, then an
   * ingestion job, otherwise polls. Public so the scheduling contract is
   * directly testable. */
  async runOne(): Promise<void> {
    const db = this.deps.createDb ? this.deps.createDb() : createAdminSupabase();
    let publication: ClaimedPublicationJob | null = null;
    try {
      publication = await (this.deps.claimPublicationJob ?? claimPublicationJob)(db, this.workerId);
    } catch (error) {
      console.error("knowledge-worker publication claim failed", safeMessage(error));
      await this.wait(POLL_MS);
      return;
    }
    if (publication) {
      const process =
        this.deps.processPublication ??
        ((p, database, signal) => this.processPublication(p, database, signal));
      this.active = Promise.resolve(process(publication, db, new AbortController().signal)).finally(
        () => {
          this.active = undefined;
        },
      );
      await this.active;
      return;
    }

    let ingestion: ClaimedJob | null = null;
    try {
      ingestion = await (this.deps.claimKnowledgeJob ?? claimKnowledgeJob)(db, this.workerId);
    } catch (error) {
      console.error("knowledge-worker claim failed", safeMessage(error));
      await this.wait(POLL_MS);
      return;
    }
    if (ingestion) {
      const process = this.deps.processIngestion ?? ((job) => this.process(job));
      this.active = Promise.resolve(process(ingestion, db, new AbortController().signal)).finally(
        () => {
          this.active = undefined;
        },
      );
      await this.active;
      return;
    }
    await this.wait(POLL_MS);
  }

  async drain() {
    if (this.active) await this.active;
  }
  private wait(milliseconds: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
  }

  private async process(job: ClaimedJob) {
    const supabase = createAdminSupabase();
    const controller = new AbortController();
    const renew = async () => {
      const { data, error } = await supabase.rpc("renew_knowledge_job_lease", {
        job_id: job.id,
        worker_id: this.workerId,
        lease_seconds: LEASE_SECONDS,
      });
      if (error || !data) {
        controller.abort(new Error("Knowledge job lease lost"));
      }
    };
    let renewal: ReturnType<typeof setInterval> | undefined;
    try {
      const { data: source, error: sourceError } = await supabase
        .from("knowledge_sources")
        .select(
          "id,knowledge_space_id,kind,title,storage_path,content_text,source_url,mime_type,active_revision_id,is_active",
        )
        .eq("id", job.source_id)
        .eq("knowledge_space_id", job.knowledge_space_id)
        .maybeSingle();
      const revisionResult = job.revision_id
        ? await supabase
            .from("knowledge_source_revisions")
            .select("id,knowledge_space_id,source_id")
            .eq("id", job.revision_id)
            .eq("knowledge_space_id", job.knowledge_space_id)
            .eq("source_id", job.source_id)
            .maybeSingle()
        : { data: null, error: null };
      const revision = revisionResult.data;
      const revisionError = revisionResult.error;
      const revisionRequired = job.operation !== "parse_document" || job.revision_id !== null;
      const revisionMatches =
        !revisionRequired ||
        Boolean(
          revision &&
          revision.knowledge_space_id === job.knowledge_space_id &&
          revision.source_id === job.source_id,
        );
      if (
        sourceError ||
        revisionError ||
        !source ||
        !source.is_active ||
        source.knowledge_space_id !== job.knowledge_space_id ||
        !revisionMatches
      ) {
        throw new InputFailure(
          "JOB_SPACE_MISMATCH",
          "Pekerjaan dan sumber pengetahuan tidak berada pada Space yang sama.",
        );
      }
      if (job.draft_id) {
        const { data: draft, error: draftError } = await supabase
          .from("knowledge_parse_drafts")
          .select("id,knowledge_space_id")
          .eq("id", job.draft_id)
          .eq("knowledge_space_id", job.knowledge_space_id)
          .maybeSingle();
        if (draftError || !draft)
          throw new InputFailure(
            "JOB_SPACE_MISMATCH",
            "Draft tidak ditemukan atau tidak berada pada Space yang sama.",
          );
      }
      renewal = setInterval(() => {
        void renew();
      }, 30_000);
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
        job_id: job.id,
        worker_id: this.workerId,
        retryable: failure.retryable,
        failure: { code: failure.code, message: safeMessage(error) },
      });
      if (failError)
        console.error("knowledge-worker failure report failed", safeMessage(failError));
    } finally {
      if (renewal) clearInterval(renewal);
    }
  }

  private async processParseJob(
    job: ClaimedJob,
    typedSource: Source,
    supabase: ReturnType<typeof createAdminSupabase>,
    signal: AbortSignal,
  ) {
    if (typedSource.kind !== "file" || !typedSource.storage_path) {
      throw new InputFailure("INVALID_FILE_CONTENT", "Hanya sumber file yang dapat di-parse.");
    }
    if (!job.draft_id) {
      throw new InputFailure("INVALID_FILE_CONTENT", "Pekerjaan parse tidak memiliki draft.");
    }
    const { data: draft, error: draftError } = await supabase
      .from("knowledge_parse_drafts")
      .select("id,original_checksum")
      .eq("id", job.draft_id)
      .eq("knowledge_space_id", job.knowledge_space_id)
      .single();
    if (draftError) throw new InputFailure("INVALID_FILE_CONTENT", "Draft tidak ditemukan.");

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id,
      p_worker_id: this.workerId,
      p_progress: 5,
    });

    const { data: blob, error: storageError } = await supabase.storage
      .from(BUCKET)
      .download(typedSource.storage_path);
    if (storageError)
      throw Object.assign(new Error("File sumber tidak dapat diunduh."), {
        code: "STORAGE_DOWNLOAD",
      });
    const bytes = new Uint8Array(await blob.arrayBuffer());

    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== draft.original_checksum) {
      throw new InputFailure("INPUT_CHECKSUM_MISMATCH", "Checksum file sumber tidak sesuai.");
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id,
      p_worker_id: this.workerId,
      p_progress: 15,
    });

    const parseClient = parseClientFor();
    const workspaceKey = deriveWorkspaceKey({
      secret: workerEnv().LIGHTRAG_WORKSPACE_SECRET,
      agentId: GLOBAL_AGENT_ID,
    });
    const parseJobKey = deriveKnowledgeParseJobKey({
      secret: workerEnv().LIGHTRAG_WORKSPACE_SECRET,
      spaceKey: job.knowledge_space_id,
      draftId: job.draft_id,
    });
    const idempotencyKey = job.id;

    const created = await parseClient.createParseJob(
      workspaceKey,
      createKnowledgeParseMetadata({
        parseJobKey,
        filename: typedSource.title,
        mediaType: normalizeKnowledgeMediaType(typedSource.mime_type ?? "application/octet-stream"),
        inputChecksum: checksum,
      }),
      bytes,
      idempotencyKey,
      signal,
    );

    if (created.replayed) {
      await supabase.rpc("update_knowledge_job_progress", {
        p_job_id: job.id,
        p_worker_id: this.workerId,
        p_progress: 50,
      });
    }

    let parseJob = created;
    while (parseJob.status === "queued" || parseJob.status === "parsing") {
      if (signal.aborted)
        throw Object.assign(new Error("Lease pekerjaan berakhir."), { code: "LEASE_LOST" });
      await this.wait(2_000);
      parseJob = await parseClient.getParseJob(workspaceKey, parseJobKey, signal);
    }

    if (parseJob.status === "failed") {
      const failure = parseJob.failure;
      throw Object.assign(new Error(failure?.code ?? "PROCESSING_FAILED"), {
        code: failure?.code ?? "PROCESSING_FAILED",
        retryable: failure?.retryable ?? true,
      });
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id,
      p_worker_id: this.workerId,
      p_progress: 60,
    });

    const manifest = await parseClient.getParseManifest(workspaceKey, parseJobKey, signal);
    if (manifest.inputChecksum !== checksum) {
      throw new InputFailure(
        "INPUT_CHECKSUM_MISMATCH",
        "Checksum input pada manifest tidak sesuai.",
      );
    }

    const markdownBytes = await parseClient.downloadParseArtifact(
      workspaceKey,
      parseJobKey,
      "markdown",
      signal,
    );
    const markdownChecksum = createHash("sha256").update(markdownBytes).digest("hex");
    if (markdownChecksum !== manifest.markdownChecksum) {
      throw new InputFailure(
        "APPROVED_MARKDOWN_CHECKSUM_MISMATCH",
        "Checksum markdown tidak sesuai.",
      );
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id,
      p_worker_id: this.workerId,
      p_progress: 75,
    });

    let derivativeBytes: Uint8Array | undefined;
    if (manifest.artifacts.derivative) {
      derivativeBytes = await parseClient.downloadParseArtifact(
        workspaceKey,
        parseJobKey,
        "derivative",
        signal,
      );
    }

    const space = await loadKnowledgeSpaceById(supabase, job.knowledge_space_id);
    if (!space) throw new InputFailure("JOB_SPACE_MISMATCH", "Ruang pengetahuan tidak ditemukan.");
    const artifactStem = job.revision_id ?? job.draft_id;
    const parserMarkdownPath = knowledgeStoragePath(
      space,
      job.source_id,
      `${artifactStem}/parser-markdown.md`,
    );
    const derivativePath = derivativeBytes
      ? knowledgeStoragePath(space, job.source_id, `${artifactStem}/derivative`)
      : null;

    const { error: mdUploadError } = await supabase.storage
      .from(BUCKET)
      .upload(parserMarkdownPath, markdownBytes, {
        contentType: "text/markdown",
        upsert: true,
      });
    if (mdUploadError) throw mdUploadError;

    if (derivativePath && derivativeBytes) {
      const { error: derivUploadError } = await supabase.storage
        .from(BUCKET)
        .upload(derivativePath, derivativeBytes, {
          contentType: typedSource.mime_type ?? "application/octet-stream",
          upsert: true,
        });
      if (derivUploadError) throw derivUploadError;
    }

    await supabase.rpc("update_knowledge_job_progress", {
      p_job_id: job.id,
      p_worker_id: this.workerId,
      p_progress: 90,
    });

    const { error: completeError } = await supabase.rpc("complete_knowledge_parse", {
      p_job_id: job.id,
      p_draft_id: job.draft_id,
      p_parser_version: manifest.parserVersion,
      p_pipeline_version: manifest.pipelineVersion,
      p_parser_markdown_path: parserMarkdownPath,
      p_derivative_path: derivativePath ?? "",
      p_parse_metadata: { canonicalMediaType: manifest.canonicalMediaType },
      p_parse_statistics: manifest.statistics,
      p_warnings: manifest.warnings,
    });
    if (completeError) throw completeError;

    try {
      await parseClient.deleteParseJob(workspaceKey, parseJobKey, randomUUID(), signal);
    } catch (error) {
      // Artifact cleanup is best-effort after complete_knowledge_parse has
      // committed. A cleanup idempotency conflict must not turn a ready draft
      // back into a failed ingestion job.
      console.warn("knowledge parse artifact cleanup failed", safeMessage(error));
    }
  }

  private async processIndexJob(
    job: ClaimedJob,
    typedSource: Source,
    supabase: ReturnType<typeof createAdminSupabase>,
    signal: AbortSignal,
  ) {
    if (!job.revision_id) {
      throw new InputFailure("JOB_SPACE_MISMATCH", "Pekerjaan indeks tidak memiliki revision.");
    }
    let bytes: Uint8Array;
    let mimeType: string;

    if (job.draft_id) {
      const { data: draft, error: draftError } = await supabase
        .from("knowledge_parse_drafts")
        .select("final_markdown_path,final_markdown_checksum")
        .eq("id", job.draft_id)
        .eq("knowledge_space_id", job.knowledge_space_id)
        .single();
      if (draftError || !draft.final_markdown_path || !draft.final_markdown_checksum) {
        throw new InputFailure("INVALID_FILE_CONTENT", "Draft belum memiliki markdown final.");
      }
      const { data: blob, error: storageError } = await supabase.storage
        .from(BUCKET)
        .download(draft.final_markdown_path);
      if (storageError)
        throw Object.assign(new Error("Markdown final tidak dapat diunduh."), {
          code: "STORAGE_DOWNLOAD",
        });
      bytes = new Uint8Array(await blob.arrayBuffer());

      const checksum = createHash("sha256").update(bytes).digest("hex");
      if (checksum !== draft.final_markdown_checksum) {
        throw new InputFailure(
          "APPROVED_MARKDOWN_CHECKSUM_MISMATCH",
          "Checksum markdown final tidak sesuai.",
        );
      }
      mimeType = "text/markdown";
    } else if (typedSource.kind === "file") {
      if (!typedSource.storage_path || !typedSource.mime_type)
        throw new InputFailure("INVALID_FILE_CONTENT", "Metadata file sumber tidak lengkap.");
      const { data: blob, error } = await supabase.storage
        .from(BUCKET)
        .download(typedSource.storage_path);
      if (error)
        throw Object.assign(new Error("File sumber tidak dapat diunduh."), {
          code: "STORAGE_DOWNLOAD",
        });
      bytes = new Uint8Array(await blob.arrayBuffer());
      mimeType = typedSource.mime_type;
    } else if (typedSource.kind === "text") {
      if (!typedSource.content_text)
        throw new InputFailure("INVALID_FILE_CONTENT", "Teks sumber kosong.");
      bytes = new TextEncoder().encode(typedSource.content_text);
      mimeType = "text/plain";
    } else {
      if (!typedSource.source_url)
        throw new InputFailure("URL_INVALID", "URL sumber tidak tersedia.");
      const remote = await fetchPublicDocument(typedSource.source_url);
      bytes = remote.bytes;
      mimeType = remote.contentType;
    }
    if (signal.aborted)
      throw Object.assign(new Error("Lease pekerjaan berakhir."), { code: "LEASE_LOST" });

    await indexRevisionWithoutServing({
      db: supabase,
      client: this.clientForAgent(),
      workspaceSecret: workerEnv().LIGHTRAG_WORKSPACE_SECRET,
      spaceId: job.knowledge_space_id,
      sourceId: job.source_id,
      revisionId: job.revision_id,
      ingestionId: job.id,
      mediaType: adapterMediaType(mimeType),
      bytes,
      signal,
    });

    const { error: completeError } = await supabase.rpc("complete_knowledge_isolated_index", {
      job_id: job.id,
      worker_id: this.workerId,
    });
    if (completeError) throw completeError;

    if (typedSource.kind === "file") {
      try {
        await cleanupSupersededSourceFiles({
          sourceId: job.source_id,
          activatedRevisionId: job.revision_id,
        });
      } catch (cleanupError) {
        const failure = classifyKnowledgeFailure(cleanupError);
        console.error(
          "knowledge-worker post-index cleanup failed",
          JSON.stringify({ jobId: job.id, ...failure, message: safeMessage(cleanupError) }),
        );
      }
    }
  }

  private async processDeleteJob(
    job: ClaimedJob,
    supabase: ReturnType<typeof createAdminSupabase>,
    signal: AbortSignal,
  ) {
    if (!job.mapping_id)
      throw new InputFailure("DELETE_MAPPING_MISSING", "Pemetaan dokumen tidak tersedia.");
    const { data: mapping, error } = await supabase
      .from("lightrag_document_mappings")
      .select(
        "id,knowledge_space_id,agent_id,workspace_key,document_key,content_checksum,pipeline_hash",
      )
      .eq("id", job.mapping_id)
      .eq("knowledge_space_id", job.knowledge_space_id)
      .single();
    if (error) throw new InputFailure("DELETE_MAPPING_MISSING", "Pemetaan dokumen tidak tersedia.");
    await deleteMappedDocument({
      db: supabase,
      client: this.clientForAgent(),
      jobId: job.id,
      workerId: this.workerId,
      mapping,
      signal,
    });
  }

  private workspaceSecret() {
    return this.deps.workspaceSecret ?? workerEnv().LIGHTRAG_WORKSPACE_SECRET;
  }

  private clientForAgent() {
    return this.deps.clientFor ? this.deps.clientFor() : clientFor();
  }

  /** Processes a claimed publication job (publish or unpublish) under its own
   * lease. Terminal failures are routed to the reconciliation RPCs; this method
   * never throws. */
  async processPublication(
    publication: ClaimedPublicationJob,
    db: SupabaseClient<Database>,
    _signal: AbortSignal,
  ): Promise<void> {
    const controller = new AbortController();
    const renew = async () => {
      const { data, error } = await db.rpc("renew_knowledge_publication_lease", {
        job_id: publication.id,
        worker_id: this.workerId,
        lease_seconds: LEASE_SECONDS,
      });
      if (error || !data) controller.abort(new Error("Knowledge publication lease lost"));
    };
    const renewal = setInterval(() => {
      void renew();
    }, 30_000);
    let stagedMappings: ServingMapping[] = [];
    let completionAttempted = false;
    try {
      if (publication.action === "publish") {
        const artifact = await downloadPublicationArtifact(db, publication);
        await markKnowledgePublicationRemoteStarted(db, publication.id, publication.leaseOwner);
        stagedMappings = await stageRevisionForServingScopes({
          db,
          client: this.clientForAgent(),
          workspaceSecret: this.workspaceSecret(),
          spaceId: publication.spaceId,
          sourceId: publication.sourceId,
          revisionId: publication.revisionId,
          publicationJobId: publication.id,
          mediaType: publication.artifactMediaType,
          bytes: artifact,
          signal: controller.signal,
        });
        completionAttempted = true;
        await completeKnowledgePublish(
          db,
          publication.id,
          publication.leaseOwner,
          stagedMappings.map((mapping) => mapping.id),
        );
        logPublicationMetrics(publication, {
          action: "publish",
          toState: "published",
          outcome: "success",
        });
        return;
      }

      const mappings = await loadServingMappings(
        db,
        publication.spaceId,
        publication.expectedMappingIds,
      );
      await markKnowledgePublicationRemoteStarted(db, publication.id, publication.leaseOwner);
      await deleteRevisionFromServingScopes({
        db,
        client: this.clientForAgent(),
        spaceId: publication.spaceId,
        mappings,
        publicationJobId: publication.id,
        signal: controller.signal,
      });
      await completeKnowledgeUnpublish(
        db,
        publication.id,
        publication.leaseOwner,
        publication.expectedMappingIds,
      );
      logPublicationMetrics(publication, {
        action: "unpublish",
        toState: "unpublished",
        outcome: "success",
      });
    } catch (error) {
      const failure = classifyKnowledgeFailure(error);
      const failureJson = { code: failure.code, message: safeMessage(error) };
      const stableCode = stableFailureCode(failure.code) ?? "KNOWLEDGE_PUBLICATION_FAILED";
      console.error(
        "knowledge-worker publication failed",
        JSON.stringify({
          jobId: publication.id,
          action: publication.action,
          code: stableCode,
          message: safeMessage(error),
          error: safeErrorDetails(error),
        }),
      );
      if (publication.action === "publish" && stagedMappings.length > 0 && !completionAttempted) {
        // Pre-completion failure: the completion RPC was never attempted, so
        // these staged mappings cannot be serving. Delete them and record the
        // failure. Once completion has been attempted the outcome is
        // indeterminate (the RPC may have committed server-side while the
        // response was lost), so the mappings must be preserved and the job
        // routed to fail_knowledge_publication for reconciliation.
        try {
          await deleteRevisionFromServingScopes({
            db,
            client: this.clientForAgent(),
            spaceId: publication.spaceId,
            mappings: stagedMappings,
            publicationJobId: publication.id,
            signal: controller.signal,
          });
          await completeKnowledgePublishRollback(
            db,
            publication.id,
            publication.leaseOwner,
            stagedMappings.map((mapping) => mapping.id),
            failureJson,
          );
          logPublicationMetrics(publication, {
            action: "publish",
            toState: "published",
            outcome: "failure",
            failureCode: stableCode,
          });
          return;
        } catch {
          // Cleanup could not be confirmed; leave the job pending for reconciliation.
        }
      }
      try {
        await failKnowledgePublication(db, publication.id, publication.leaseOwner, failureJson);
      } catch (failError) {
        console.error("knowledge-worker publication failure report failed", safeMessage(failError));
      }
      logPublicationMetrics(publication, {
        action: publication.action,
        toState: publication.action === "publish" ? "published" : "unpublished",
        outcome: "failure",
        failureCode: stableCode,
      });
    } finally {
      clearInterval(renewal);
    }
  }
}

function parseClientFor() {
  return new LightRagParseClient({
    baseUrl: workerEnv().LIGHTRAG_ADAPTER_URL,
    token: workerEnv().LIGHTRAG_SERVICE_TOKEN,
    signingSecret: workerEnv().LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 300_000,
  });
}

function clientFor() {
  return new LightRagClient({
    baseUrl: workerEnv().LIGHTRAG_ADAPTER_URL,
    token: workerEnv().LIGHTRAG_SERVICE_TOKEN,
    signingSecret: workerEnv().LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 120_000,
  });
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const worker = new KnowledgeWorker();
  const shutdown = () => {
    worker.stop();
    void worker.drain().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  void worker.run().catch((error: unknown) => {
    console.error("knowledge-worker terminated", safeMessage(error));
    process.exitCode = 1;
  });
}

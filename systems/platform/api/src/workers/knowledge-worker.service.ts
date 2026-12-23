import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { StorageService } from "../storage/storage.service";
import { LIGHTRAG_CLIENT } from "../lightrag/lightrag.module";
import { LightRagClient, LightRagError } from "../lightrag/lightrag.client";
import {
  deriveKnowledgeDocumentKey,
  deriveKnowledgeGenerationWorkspaceKey,
  deriveKnowledgeIndexWorkspaceKey,
} from "../lightrag/lightrag.keys";
import {
  AiPlaneParseError,
  deriveKnowledgeParseWorkspaceKey,
  parseDocumentWithAiPlane,
} from "./ai-plane-parse";
import { LeaseHeartbeat, LeaseLostError, leaseRenewed } from "./lease-heartbeat";
import { extractText } from "./text-extraction";

type ClaimedJob = {
  id: string;
  knowledge_space_id: string;
  source_id: string;
  revision_id: string | null;
  draft_id: string | null;
  operation: "parse_document" | "index_revision" | "delete_document";
  mapping_id: string | null;
  attempt: number;
};

type SourceRow = {
  id: string;
  knowledge_space_id: string;
  kind: "file" | "text" | "url" | "web";
  title: string;
  storage_path: string | null;
  content_text: string | null;
  source_url: string | null;
  mime_type: string | null;
  is_active: boolean;
};

type RevisionRow = {
  id: string;
  content_storage_bucket: string | null;
  content_storage_path: string | null;
  content_checksum: string | null;
  title_snapshot: string | null;
};

type DraftRow = {
  id: string;
  revision_id: string | null;
  original_checksum: string | null;
  review_status: string;
};

type SpaceRow = {
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type PublicationJob = {
  id: string;
  source_id: string;
  revision_id: string;
  action: "publish" | "unpublish";
  status: string;
  attempt: number;
  max_attempts: number;
  lease_owner: string;
  lease_expires_at: Date;
  base_generation_id: string | null;
  candidate_generation_id: string | null;
  target_manifest: ManifestEntry[] | null;
  target_manifest_checksum: string | null;
  document_progress: Record<string, string>;
  knowledge_space_id: string;
};

type ManifestEntry = {
  sourceId: string;
  revisionId: string;
  documentKey: string;
  contentChecksum: string;
  artifactBucket: string;
  artifactStorageKey: string;
  artifactMediaType: string;
  artifactChecksum: string;
};

type GenerationDocument = {
  source_id: string;
  revision_id: string;
  document_key: string;
  content_checksum: string;
  artifact_bucket: string;
  artifact_storage_key: string;
  artifact_media_type: string;
  artifact_checksum: string;
  state: string;
  adapter_status: Record<string, unknown>;
};

type IndexedArtifact = {
  document_key: string;
  content_checksum: string;
  artifact_bucket: string;
  artifact_storage_key: string;
  artifact_media_type: string;
  artifact_checksum: string;
};

type PointerRow = {
  generation_id: string;
  workspace_key: string;
  state: string;
};

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableUuid(value: string): string {
  const hex = sha256(value).slice(0, 32).split("");
  hex[12] = "4";
  hex[16] = ((Number.parseInt(requiredValue(hex[16]), 16) & 0x3) | 0x8).toString(16);
  const text = hex.join("");
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(
    16,
    20,
  )}-${text.slice(20)}`;
}

function isRetryable(error: unknown): boolean {
  if (error instanceof LightRagError) return error.retryable;
  return error instanceof Error && "retryable" in error && typeof error.retryable === "boolean"
    ? error.retryable
    : true;
}

function errorCode(error: unknown, fallback: string): string {
  if (error instanceof LightRagError) return error.code;
  if (error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)) return error.message;
  return fallback;
}

@Injectable()
export class KnowledgeWorkerService {
  private readonly logger = new Logger(KnowledgeWorkerService.name);
  private readonly config: AppConfig;
  private readonly workerId: string;
  private readonly lastLeaseRenewal = new Map<string, number>();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    @Inject(LIGHTRAG_CLIENT) private readonly lightrag: LightRagClient,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.workerId =
      this.config.WORKER_ID ?? `knowledge-${String(process.pid)}-${String(Date.now())}`;
  }

  private workspaceSecret(): string {
    return this.config.LIGHTRAG_WORKSPACE_SECRET ?? this.config.LIGHTRAG_SIGNING_SECRET ?? "";
  }

  async tick(): Promise<boolean> {
    if (await this.claimKnowledgeJob()) return true;
    if (await this.claimPublication()) return true;
    if (await this.claimCleanup()) return true;
    return false;
  }

  private async claimKnowledgeJob(): Promise<boolean> {
    const rows = await this.dataSource.query<ClaimedJob[]>(
      `select id, knowledge_space_id, source_id, revision_id, draft_id,
              operation::text as operation, mapping_id, attempt
         from public.claim_knowledge_job($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const job = rows.at(0);
    if (!job) return false;

    const heartbeat = new LeaseHeartbeat(
      () => this.renewKnowledgeJobLease(job.id),
      this.config.WORKER_LEASE_SECONDS,
    );
    heartbeat.start();
    try {
      switch (job.operation) {
        case "index_revision":
          await this.indexRevision(job, heartbeat);
          break;
        case "parse_document":
          await this.parseDocument(job, heartbeat);
          break;
        case "delete_document":
          await this.deleteDocument(job, heartbeat);
          break;
      }
    } catch (error) {
      await heartbeat.stop();
      if (error instanceof LeaseLostError || heartbeat.lost) {
        this.logger.warn(`Knowledge job ${job.id} lease lost; skipping finalization`);
        return true;
      }
      const code = errorCode(error, "KNOWLEDGE_PROCESSING_FAILED");
      this.logger.warn(`Knowledge job ${job.id} failed: ${code}`);
      await this.dataSource
        .query(`select public.fail_knowledge_job($1, $2, $3::jsonb, $4)`, [
          job.id,
          this.workerId,
          JSON.stringify({
            code,
            message:
              error instanceof Error
                ? error.message.replace(/[\r\n]+/g, " ").slice(0, 500)
                : "Pemrosesan sumber pengetahuan gagal.",
          }),
          isRetryable(error),
        ])
        .catch(() => undefined);
    } finally {
      await heartbeat.stop();
    }
    return true;
  }

  private async renewKnowledgeJobLease(jobId: string): Promise<boolean> {
    const rows: unknown = await this.dataSource.query(
      `select public.renew_knowledge_job_lease($1::uuid, $2::text, $3::int) as renewed`,
      [jobId, this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    return leaseRenewed(rows);
  }

  private async loadSource(job: ClaimedJob): Promise<SourceRow> {
    const rows = await this.dataSource.query<SourceRow[]>(
      `select id, knowledge_space_id, kind::text as kind, title, storage_path,
              content_text, source_url, mime_type, is_active
         from public.knowledge_sources
        where id = $1 and knowledge_space_id = $2`,
      [job.source_id, job.knowledge_space_id],
    );
    if (!rows[0]) throw new Error("KNOWLEDGE_SOURCE_NOT_FOUND");
    return rows[0];
  }

  private async loadSpace(job: ClaimedJob): Promise<SpaceRow> {
    const rows = await this.dataSource.query<SpaceRow[]>(
      `select owner_scope::text as owner_scope, institution_id
         from public.knowledge_spaces where id = $1`,
      [job.knowledge_space_id],
    );
    if (!rows[0]) throw new Error("KNOWLEDGE_SPACE_NOT_FOUND");
    return rows[0];
  }

  private ownerPrefix(space: SpaceRow): string {
    return space.owner_scope === "platform" ? "platform" : (space.institution_id ?? "platform");
  }

  private bucketForArtifact(bucket: string): string {
    return bucket === "web-scrape-files"
      ? this.storage.buckets.scrape
      : this.storage.buckets.knowledge;
  }

  private async readRevisionArtifact(job: ClaimedJob): Promise<{
    bytes: Uint8Array;
    bucket: string;
    storageKey: string;
    checksum: string;
  }> {
    if (!job.revision_id) throw new Error("KNOWLEDGE_REVISION_MISSING");
    const rows = await this.dataSource.query<RevisionRow[]>(
      `select id, content_storage_bucket, content_storage_path,
              content_checksum, title_snapshot
         from public.knowledge_source_revisions
        where id = $1 and source_id = $2 and knowledge_space_id = $3`,
      [job.revision_id, job.source_id, job.knowledge_space_id],
    );
    const revision = rows.at(0);
    if (!revision?.content_storage_path) {
      throw Object.assign(new Error("KNOWLEDGE_ARTIFACT_MISSING"), { retryable: false });
    }
    const bucket = revision.content_storage_bucket ?? "knowledge-files";
    const bytes = await this.storage.getObjectBytes(
      this.bucketForArtifact(bucket),
      revision.content_storage_path,
    );
    const checksum = sha256(bytes);
    if (revision.content_checksum && checksum !== revision.content_checksum) {
      throw Object.assign(new Error("KNOWLEDGE_ARTIFACT_CHECKSUM_MISMATCH"), {
        retryable: false,
      });
    }
    return {
      bytes,
      bucket,
      storageKey: revision.content_storage_path,
      checksum,
    };
  }

  private async pipeline(): Promise<string> {
    const readiness = await this.lightrag.getReadiness(
      deriveKnowledgeIndexWorkspaceKey({
        secret: this.workspaceSecret(),
        knowledgeSpaceId: "00000000-0000-4000-8000-000000000000",
      }),
    );
    if (readiness.status !== "ready") {
      throw Object.assign(new Error("LIGHTRAG_NOT_READY"), { retryable: true });
    }
    return readiness.pipelineHash;
  }

  private async indexRevision(job: ClaimedJob, heartbeat: LeaseHeartbeat): Promise<void> {
    if (!job.revision_id) throw new Error("KNOWLEDGE_REVISION_MISSING");
    const source = await this.loadSource(job);
    const space = await this.loadSpace(job);
    const artifact = await this.readRevisionArtifact(job);
    const pipelineHash = await this.pipeline();
    heartbeat.ensureOwned();

    const immutableKey = `indexed/${this.ownerPrefix(space)}/${source.id}/${job.revision_id}/${artifact.checksum}.md`;
    await this.storage.putObject({
      bucket: this.bucketForArtifact(artifact.bucket),
      key: immutableKey,
      body: Buffer.from(artifact.bytes),
      contentType: "text/markdown",
    });
    heartbeat.ensureOwned();

    const documentKey = deriveKnowledgeDocumentKey({
      secret: this.workspaceSecret(),
      knowledgeSpaceId: job.knowledge_space_id,
      sourceId: source.id,
      revisionId: job.revision_id,
    });
    const workspaceKey = deriveKnowledgeIndexWorkspaceKey({
      secret: this.workspaceSecret(),
      knowledgeSpaceId: job.knowledge_space_id,
    });

    await this.dataSource.query(
      `select public.complete_knowledge_revision_index(
         $1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text, $7::text,
         $8::text, $9::text, $10::text, $11::text
       )`,
      [
        job.id,
        this.workerId,
        job.revision_id,
        workspaceKey,
        documentKey,
        artifact.checksum,
        pipelineHash,
        artifact.bucket,
        immutableKey,
        "text/markdown",
        artifact.checksum,
      ],
    );
  }

  private async parseDocument(job: ClaimedJob, heartbeat: LeaseHeartbeat): Promise<void> {
    if (!job.draft_id) throw new Error("KNOWLEDGE_DRAFT_MISSING");
    const drafts = await this.dataSource.query<DraftRow[]>(
      `select id, revision_id, original_checksum, review_status::text as review_status
         from public.knowledge_parse_drafts
        where id = $1 and knowledge_space_id = $2`,
      [job.draft_id, job.knowledge_space_id],
    );
    const draft = drafts.at(0);
    if (!draft) throw new Error("KNOWLEDGE_DRAFT_NOT_FOUND");
    if (draft.review_status !== "parsing") {
      throw Object.assign(new Error("KNOWLEDGE_DRAFT_NOT_PARSING"), {
        retryable: false,
      });
    }

    const source = await this.loadSource(job);
    const space = await this.loadSpace(job);
    let bytes: Uint8Array;
    let mime: string;
    if (source.kind === "file" && source.storage_path) {
      bytes = await this.storage.getObjectBytes(
        this.storage.buckets.knowledge,
        source.storage_path,
      );
      mime = source.mime_type ?? "application/octet-stream";
    } else if (source.kind === "text" && source.content_text) {
      bytes = new TextEncoder().encode(source.content_text);
      mime = source.mime_type ?? "text/plain";
    } else {
      throw Object.assign(new Error("KNOWLEDGE_SOURCE_EMPTY"), { retryable: false });
    }
    if (draft.original_checksum && sha256(bytes) !== draft.original_checksum) {
      throw Object.assign(new Error("INPUT_CHECKSUM_MISMATCH"), {
        retryable: false,
      });
    }
    heartbeat.ensureOwned();

    let markdown: Buffer;
    let parserVersion = "govagent-text-v1";
    let pipelineVersion = "govagent-text-v1";
    let parseMetadata: Record<string, unknown> = { canonicalMediaType: "text/markdown" };
    let parseStatistics: Record<string, unknown>;
    let warnings: string[] = [];

    const aiPlaneMediaType =
      mime === "application/pdf" ||
      mime === "image/png" ||
      mime === "image/jpeg" ||
      mime === "image/webp"
        ? mime
        : null;
    if (aiPlaneMediaType !== null) {
      const baseUrl = this.config.LIGHTRAG_ADAPTER_URL?.trim();
      const token = this.config.LIGHTRAG_SERVICE_TOKEN?.trim();
      const signingSecret = this.config.LIGHTRAG_SIGNING_SECRET?.trim();
      if (!baseUrl || !token || !signingSecret) {
        throw Object.assign(new Error("PARSER_UNAVAILABLE"), { retryable: false });
      }
      const expectedPipelineVersion = await this.pipeline();
      heartbeat.ensureOwned();
      let workspaceKey: string;
      try {
        workspaceKey = deriveKnowledgeParseWorkspaceKey({
          secret: this.workspaceSecret(),
          knowledgeSpaceId: job.knowledge_space_id,
        });
      } catch {
        throw Object.assign(new Error("PARSER_UNAVAILABLE"), { retryable: false });
      }
      let parsed: Awaited<ReturnType<typeof parseDocumentWithAiPlane>>;
      try {
        parsed = await parseDocumentWithAiPlane(
          { baseUrl, token, signingSecret },
          {
            workspaceKey,
            profile: "knowledge",
            filename: source.title,
            mediaType: aiPlaneMediaType,
            bytes,
            expectedPipelineVersion,
            timeoutMs: 1_800_000,
            signal: heartbeat.signal,
          },
        );
      } catch (error) {
        if (error instanceof Error && error.message === "PARSE_ABORTED") {
          heartbeat.ensureOwned();
          throw new LeaseLostError();
        }
        if (heartbeat.lost) throw new LeaseLostError();
        if (error instanceof AiPlaneParseError) {
          throw Object.assign(new Error(error.code), { retryable: error.retryable });
        }
        throw error;
      }
      heartbeat.ensureOwned();
      if (parsed.status !== "completed") {
        throw Object.assign(new Error("QUALITY_FLOOR_NOT_MET"), { retryable: false });
      }
      markdown = Buffer.from(parsed.markdown, "utf8");
      parserVersion = parsed.manifest.parserVersion;
      pipelineVersion = parsed.manifest.pipelineVersion;
      warnings = parsed.manifest.warnings;
      parseMetadata = {
        canonicalMediaType: parsed.manifest.canonicalMediaType,
        parseProfile: "knowledge",
        parserVersion,
        statistics: parsed.manifest.statistics,
      };
      parseStatistics = {
        characters: markdown.byteLength,
        chunks: 0,
        ...parsed.manifest.statistics,
      };
    } else {
      const text = extractText(bytes, mime);
      if (text === null) {
        throw Object.assign(new Error("PARSER_UNAVAILABLE"), { retryable: false });
      }
      markdown = Buffer.from(new TextEncoder().encode(text));
      parseStatistics = { characters: text.length, chunks: 0 };
    }

    heartbeat.ensureOwned();
    const path = `${this.ownerPrefix(space)}/${source.id}/${draft.id}/parser-markdown-${job.id}-${String(job.attempt)}-${randomUUID()}.md`;
    await this.storage.putObject({
      bucket: this.storage.buckets.knowledge,
      key: path,
      body: markdown,
      contentType: "text/markdown",
    });
    heartbeat.ensureOwned();

    await this.dataSource.query(
      `select public.complete_knowledge_parse(
         $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text,
         $7::jsonb, $8::jsonb, $9::jsonb, $10::text
       )`,
      [
        job.id,
        draft.id,
        parserVersion,
        pipelineVersion,
        path,
        "",
        JSON.stringify(parseMetadata),
        JSON.stringify(parseStatistics),
        JSON.stringify(warnings),
        this.workerId,
      ],
    );
  }

  private async deleteDocument(job: ClaimedJob, heartbeat: LeaseHeartbeat): Promise<void> {
    heartbeat.ensureOwned();
    await this.dataSource.transaction(async (manager) => {
      if (job.revision_id) {
        await manager.query(
          `delete from public.knowledge_chunks
            where revision_id = $1 and knowledge_space_id = $2`,
          [job.revision_id, job.knowledge_space_id],
        );
      }
      if (job.mapping_id) {
        await manager.query(
          `update public.lightrag_document_mappings
              set state = 'deleted', updated_at = now()
            where id = $1 and knowledge_space_id = $2`,
          [job.mapping_id, job.knowledge_space_id],
        );
      }
      await manager.query(
        `update public.knowledge_jobs
            set status = 'completed', progress = 100,
                completed_at = now(), lease_owner = null, lease_expires_at = null
          where id = $1 and lease_owner = $2`,
        [job.id, this.workerId],
      );
    });
  }

  private async renewPublication(job: PublicationJob): Promise<void> {
    const last = this.lastLeaseRenewal.get(job.id) ?? 0;
    if (Date.now() - last < 20_000) return;
    await this.dataSource.query(
      `select public.renew_knowledge_publication_lease($1::uuid, $2::text, $3::int)`,
      [job.id, this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    this.lastLeaseRenewal.set(job.id, Date.now());
  }

  private async claimPublication(): Promise<boolean> {
    const rows = await this.dataSource.query<PublicationJob[]>(
      `select id, source_id, revision_id, action::text as action, status::text as status,
              attempt, max_attempts, lease_owner, lease_expires_at,
              base_generation_id, candidate_generation_id, target_manifest,
              target_manifest_checksum, document_progress, knowledge_space_id
         from public.claim_knowledge_publication_job_v2($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const job = rows.at(0);
    if (!job) return false;
    this.lastLeaseRenewal.set(job.id, Date.now());

    try {
      await this.processPublication(job);
    } catch (error) {
      const code = errorCode(error, "KNOWLEDGE_PUBLICATION_FAILED");
      this.logger.warn(`Publication job ${job.id} failed: ${code}`);
      await this.dataSource
        .query(`select public.fail_knowledge_publication($1::uuid, $2::text, $3::jsonb)`, [
          job.id,
          this.workerId,
          JSON.stringify({
            code,
            message:
              error instanceof Error
                ? error.message.replace(/[\r\n]+/g, " ").slice(0, 500)
                : "Publikasi pengetahuan gagal.",
          }),
        ])
        .catch(() => undefined);
      const status = await this.dataSource
        .query<Array<{ status: string; candidate_generation_id: string | null }>>(
          `select status::text as status, candidate_generation_id
             from public.knowledge_publication_jobs where id = $1`,
          [job.id],
        )
        .catch(() => []);
      if (status[0]?.status === "failed" && status[0].candidate_generation_id) {
        await this.dataSource
          .query(`select public.abandon_knowledge_generation($1::uuid)`, [
            status[0].candidate_generation_id,
          ])
          .catch(() => undefined);
      }
    } finally {
      this.lastLeaseRenewal.delete(job.id);
    }
    return true;
  }

  private async pointer(spaceId: string): Promise<PointerRow> {
    const rows = await this.dataSource.query<PointerRow[]>(
      `select g.id as generation_id, g.workspace_key, g.state
         from public.knowledge_space_generation_pointers p
         join public.knowledge_generations g on g.id = p.generation_id
        where p.knowledge_space_id = $1`,
      [spaceId],
    );
    const existing = rows.at(0);
    if (existing) return existing;
    const generationId = randomUUID();
    await this.dataSource.query(
      `select * from public.ensure_knowledge_space_generation($1::uuid, $2::uuid, $3::text)`,
      [
        spaceId,
        generationId,
        deriveKnowledgeGenerationWorkspaceKey({
          secret: this.workspaceSecret(),
          knowledgeSpaceId: spaceId,
          generationId,
        }),
      ],
    );
    const created = await this.dataSource.query<PointerRow[]>(
      `select g.id as generation_id, g.workspace_key, g.state
         from public.knowledge_space_generation_pointers p
         join public.knowledge_generations g on g.id = p.generation_id
        where p.knowledge_space_id = $1`,
      [spaceId],
    );
    if (!created[0]) throw new Error("KNOWLEDGE_GENERATION_POINTER_MISSING");
    return created[0];
  }

  private async targetManifest(
    job: PublicationJob,
    baseGenerationId: string,
  ): Promise<ManifestEntry[]> {
    const base = await this.dataSource.query<Array<{ manifest: ManifestEntry[] }>>(
      `select public.knowledge_generation_manifest($1::uuid) as manifest`,
      [baseGenerationId],
    );
    let current = base.at(0)?.manifest ?? [];
    if (current.length === 0) {
      const serving = await this.dataSource.query<Array<{ manifest: ManifestEntry }>>(
        `select jsonb_build_object(
                  'sourceId', d.source_id,
                  'revisionId', d.revision_id,
                  'documentKey', d.document_key,
                  'contentChecksum', d.content_checksum,
                  'artifactBucket', d.artifact_bucket,
                  'artifactStorageKey', d.artifact_storage_key,
                  'artifactMediaType', d.artifact_media_type,
                  'artifactChecksum', d.artifact_checksum
                ) as manifest
           from public.knowledge_sources s
           join public.knowledge_indexed_documents d
             on d.source_id = s.id
            and d.revision_id = s.indexed_revision_id
            and d.knowledge_space_id = s.knowledge_space_id
          where s.knowledge_space_id = $1
            and s.active_revision_id is not null
            and s.serving_state = 'serving'`,
        [job.knowledge_space_id],
      );
      current = serving.map((row) => row.manifest);
    }
    if (job.action === "unpublish") {
      return current
        .filter((entry) => entry.sourceId !== job.source_id)
        .sort((left, right) => left.sourceId.localeCompare(right.sourceId));
    }

    const artifacts = await this.dataSource.query<Array<IndexedArtifact>>(
      `select d.document_key, d.content_checksum, d.artifact_bucket,
              d.artifact_storage_key, d.artifact_media_type, d.artifact_checksum
         from public.knowledge_indexed_documents d
        where d.source_id = $1 and d.revision_id = $2 and d.knowledge_space_id = $3
        limit 1`,
      [job.source_id, job.revision_id, job.knowledge_space_id],
    );
    const artifact = artifacts.at(0);
    if (!artifact) throw new Error("KNOWLEDGE_PUBLICATION_INDEX_MISSING");
    const entry: ManifestEntry = {
      sourceId: job.source_id,
      revisionId: job.revision_id,
      documentKey: artifact.document_key,
      contentChecksum: artifact.content_checksum,
      artifactBucket: artifact.artifact_bucket,
      artifactStorageKey: artifact.artifact_storage_key,
      artifactMediaType: artifact.artifact_media_type,
      artifactChecksum: artifact.artifact_checksum,
    };
    return [...current.filter((candidate) => candidate.sourceId !== job.source_id), entry].sort(
      (left, right) => left.sourceId.localeCompare(right.sourceId),
    );
  }

  private async prepareCandidate(
    job: PublicationJob,
    pointer: PointerRow,
  ): Promise<{ candidateId: string; workspaceKey: string }> {
    const target = await this.targetManifest(job, pointer.generation_id);
    const checksumRows = await this.dataSource.query<Array<{ checksum: string }>>(
      `select public.knowledge_manifest_checksum($1::jsonb) as checksum`,
      [JSON.stringify(target)],
    );
    const targetChecksum = checksumRows.at(0)?.checksum;
    if (!targetChecksum) throw new Error("KNOWLEDGE_MANIFEST_CHECKSUM_FAILED");

    if (
      job.candidate_generation_id &&
      job.base_generation_id === pointer.generation_id &&
      job.target_manifest_checksum === targetChecksum
    ) {
      const existing = await this.dataSource.query<PointerRow[]>(
        `select g.id as generation_id, g.workspace_key, g.state
           from public.knowledge_generations g where g.id = $1`,
        [job.candidate_generation_id],
      );
      if (existing[0] && existing[0].state !== "cleaned") {
        return {
          candidateId: existing[0].generation_id,
          workspaceKey: existing[0].workspace_key,
        };
      }
    }

    const candidateId = randomUUID();
    const workspaceKey = deriveKnowledgeGenerationWorkspaceKey({
      secret: this.workspaceSecret(),
      knowledgeSpaceId: job.knowledge_space_id,
      generationId: candidateId,
    });
    await this.dataSource.query(
      `select public.attach_knowledge_publication_candidate(
         $1::uuid, $2::text, $3::uuid, $4::uuid, $5::text, $6::jsonb
       )`,
      [
        job.id,
        this.workerId,
        pointer.generation_id,
        candidateId,
        workspaceKey,
        JSON.stringify(target),
      ],
    );
    return { candidateId, workspaceKey };
  }

  private async markDocument(
    candidateId: string,
    sourceId: string,
    state: string,
    adapterStatus: Record<string, unknown>,
    failure?: Record<string, unknown>,
  ): Promise<void> {
    await this.dataSource.query(
      `select public.mark_knowledge_generation_document($1::uuid, $2::uuid, $3::text, $4::jsonb, $5::jsonb)`,
      [
        candidateId,
        sourceId,
        state,
        JSON.stringify(adapterStatus),
        failure ? JSON.stringify(failure) : null,
      ],
    );
  }

  private async processPublication(job: PublicationJob): Promise<void> {
    const pointer = await this.pointer(job.knowledge_space_id);
    const candidate = await this.prepareCandidate(job, pointer);
    const documentRows = await this.dataSource.query<GenerationDocument[]>(
      `select source_id, revision_id, document_key, content_checksum,
              artifact_bucket, artifact_storage_key, artifact_media_type,
              artifact_checksum, state, adapter_status
         from public.knowledge_generation_documents
        where generation_id = $1
        order by source_id`,
      [candidate.candidateId],
    );
    const pipelineHash = await this.pipeline();

    for (const document of documentRows) {
      if (document.state === "processed") continue;
      await this.renewPublication(job);
      await this.markDocument(candidate.candidateId, document.source_id, "uploading", {});
      const bytes = await this.storage.getObjectBytes(
        this.bucketForArtifact(document.artifact_bucket),
        document.artifact_storage_key,
      );
      const checksum = sha256(bytes);
      if (checksum !== document.artifact_checksum || checksum !== document.content_checksum) {
        throw Object.assign(new Error("KNOWLEDGE_GENERATION_ARTIFACT_MISMATCH"), {
          retryable: false,
        });
      }
      const idempotencyKey = stableUuid(
        `${candidate.workspaceKey}:${document.document_key}:${document.content_checksum}`,
      );
      await this.lightrag.uploadDocument({
        workspaceKey: candidate.workspaceKey,
        metadata: {
          documentKey: document.document_key,
          filename: `${document.document_key}.md`,
          mediaType: "text/markdown",
          contentChecksum: document.content_checksum,
          pipelineHash,
        },
        file: bytes,
        idempotencyKey,
        correlationId: job.id,
      });
      await this.markDocument(candidate.candidateId, document.source_id, "processing", {
        uploadedAt: new Date().toISOString(),
      });

      const deadline = Date.now() + this.config.KNOWLEDGE_GENERATION_BUILD_TIMEOUT_MS;
      for (;;) {
        if (Date.now() > deadline) {
          throw Object.assign(new Error("KNOWLEDGE_GENERATION_PROCESSING_TIMEOUT"), {
            retryable: true,
          });
        }
        await this.renewPublication(job);
        const status = await this.lightrag.getDocument({
          workspaceKey: candidate.workspaceKey,
          documentKey: document.document_key,
        });
        if (status.status === "processed") {
          if (
            status.contentChecksum !== document.content_checksum ||
            status.pipelineHash !== pipelineHash
          ) {
            throw Object.assign(new Error("KNOWLEDGE_GENERATION_STATUS_MISMATCH"), {
              retryable: false,
            });
          }
          await this.markDocument(candidate.candidateId, document.source_id, "processed", {
            status: status.status,
            contentChecksum: status.contentChecksum,
            pipelineHash: status.pipelineHash,
          });
          break;
        }
        if (status.status === "failed" || status.status === "deleted") {
          throw Object.assign(new Error("KNOWLEDGE_GENERATION_PROCESSING_FAILED"), {
            retryable: status.failure?.retryable ?? true,
          });
        }
        await new Promise((resolve) =>
          setTimeout(resolve, this.config.KNOWLEDGE_GENERATION_POLL_MS),
        );
      }
    }

    const verification = await this.verifyCandidate(job, candidate, pipelineHash, documentRows);
    await this.dataSource.query(
      `select public.complete_knowledge_publication_switch($1::uuid, $2::text, $3::jsonb)`,
      [job.id, this.workerId, JSON.stringify(verification)],
    );
  }

  private async verifyCandidate(
    job: PublicationJob,
    candidate: { candidateId: string; workspaceKey: string },
    pipelineHash: string,
    documents: GenerationDocument[],
  ): Promise<Record<string, unknown>> {
    await this.renewPublication(job);
    const fresh = await this.dataSource.query<GenerationDocument[]>(
      `select source_id, revision_id, document_key, content_checksum,
              artifact_bucket, artifact_storage_key, artifact_media_type,
              artifact_checksum, state, adapter_status
         from public.knowledge_generation_documents
        where generation_id = $1
        order by source_id`,
      [candidate.candidateId],
    );
    if (fresh.length !== documents.length) {
      throw new Error("KNOWLEDGE_GENERATION_DOCUMENT_SET_INVALID");
    }
    if (
      job.action === "publish" &&
      !fresh.some(
        (document) =>
          document.source_id === job.source_id && document.revision_id === job.revision_id,
      )
    ) {
      throw new Error("KNOWLEDGE_GENERATION_REQUESTED_REVISION_MISSING");
    }
    for (const document of fresh) {
      if (document.state !== "processed") {
        throw new Error("KNOWLEDGE_GENERATION_DOCUMENT_UNPROCESSED");
      }
      const status = await this.lightrag.getDocument({
        workspaceKey: candidate.workspaceKey,
        documentKey: document.document_key,
      });
      if (
        status.status !== "processed" ||
        status.contentChecksum !== document.content_checksum ||
        status.pipelineHash !== pipelineHash
      ) {
        throw new Error("KNOWLEDGE_GENERATION_VERIFICATION_FAILED");
      }
    }

    const documentKeys = new Set(fresh.map((document) => document.document_key));
    const query = this.config.KNOWLEDGE_GENERATION_VERIFY_QUERY;
    let references: string[] = [];
    let finishReason = "no_evidence";
    for await (const event of this.lightrag.queryStream({
      workspaceKey: candidate.workspaceKey,
      query,
      correlationId: job.id,
    })) {
      if (event.type === "references") {
        references = event.references.map((reference) => reference.documentKey);
      } else if (event.type === "done") {
        finishReason = event.finishReason;
        break;
      } else if (event.type === "error") {
        throw Object.assign(new Error("KNOWLEDGE_GENERATION_VERIFICATION_QUERY_FAILED"), {
          retryable: event.retryable,
        });
      }
    }

    if (fresh.length === 0) {
      if (references.length > 0 || finishReason !== "no_evidence") {
        throw new Error("KNOWLEDGE_GENERATION_EMPTY_VERIFICATION_FAILED");
      }
    } else {
      if (references.length === 0 || references.some((key) => !documentKeys.has(key))) {
        throw new Error("KNOWLEDGE_GENERATION_REFERENCE_MISMATCH");
      }
      if (!references.some((key) => documentKeys.has(key))) {
        throw new Error("KNOWLEDGE_GENERATION_REQUESTED_REVISION_MISSING");
      }
    }

    return {
      status: "passed",
      checkedAt: new Date().toISOString(),
      documentCount: fresh.length,
      pipelineHash,
      references,
      finishReason,
    };
  }

  private async claimCleanup(): Promise<boolean> {
    const rows = await this.dataSource.query<
      Array<{ generation_id: string; workspace_key: string }>
    >(
      `select generation_id, workspace_key
         from public.claim_knowledge_generation_cleanup($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const generation = rows.at(0);
    if (!generation) return false;

    try {
      const documents = await this.dataSource.query<GenerationDocument[]>(
        `select source_id, revision_id, document_key, content_checksum,
                artifact_bucket, artifact_storage_key, artifact_media_type,
                artifact_checksum, state, adapter_status
           from public.knowledge_generation_documents
          where generation_id = $1`,
        [generation.generation_id],
      );
      for (const document of documents) {
        await this.lightrag
          .deleteDocument({
            workspaceKey: generation.workspace_key,
            documentKey: document.document_key,
            idempotencyKey: stableUuid(
              `cleanup:${generation.workspace_key}:${document.document_key}`,
            ),
            correlationId: generation.generation_id,
          })
          .catch((error: unknown) => {
            if (error instanceof LightRagError && error.status === 404) return;
            throw error;
          });
      }
      await this.dataSource.query(
        `select public.complete_knowledge_generation_cleanup($1::uuid, $2::text)`,
        [generation.generation_id, this.workerId],
      );
    } catch (error) {
      this.logger.warn(
        `Generation cleanup ${generation.generation_id} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await this.dataSource
        .query(`select public.fail_knowledge_generation_cleanup($1::uuid, $2::text)`, [
          generation.generation_id,
          this.workerId,
        ])
        .catch(() => undefined);
    }
    return true;
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

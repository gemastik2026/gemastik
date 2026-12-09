import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { StorageService } from "../storage/storage.service";
import { extractText } from "./text-extraction";
import { fetchPublicDocument } from "./public-url";

type ClaimedJob = {
  id: string;
  knowledge_space_id: string;
  source_id: string;
  revision_id: string | null;
  draft_id: string | null;
  operation: "parse_document" | "index_revision" | "delete_document";
  mapping_id: string | null;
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

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function chunkText(text: string, size: number, overlap: number): string[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
  if (!normalized) return [];
  const chunks: string[] = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(start + size, normalized.length);
    if (end < normalized.length) {
      const boundary = normalized.lastIndexOf("\n", end);
      if (boundary > start + Math.floor(size / 2)) end = boundary;
    }
    const chunk = normalized.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= normalized.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

@Injectable()
export class KnowledgeWorkerService {
  private readonly logger = new Logger(KnowledgeWorkerService.name);
  private readonly config: AppConfig;
  private readonly workerId: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.workerId =
      this.config.WORKER_ID ?? `knowledge-${process.pid}-${Date.now()}`;
  }

  async tick(): Promise<boolean> {
    const rows = await this.dataSource.query<ClaimedJob[]>(
      `select id, knowledge_space_id, source_id, revision_id, draft_id,
              operation::text as operation, mapping_id
         from public.claim_knowledge_job($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const job = rows[0];
    if (!job) return false;

    try {
      switch (job.operation) {
        case "index_revision":
          await this.indexRevision(job);
          break;
        case "parse_document":
          await this.parseDocument(job);
          break;
        case "delete_document":
          await this.deleteDocument(job);
          break;
      }
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)
          ? error.message
          : "KNOWLEDGE_PROCESSING_FAILED";
      const retryable =
        error instanceof Error && "retryable" in error
          ? Boolean((error as { retryable?: boolean }).retryable)
          : true;
      this.logger.warn(`Knowledge job ${job.id} failed: ${code}`);
      await this.dataSource.query(
        `select public.fail_knowledge_job($1, $2, $3::jsonb, $4)`,
        [
          job.id,
          this.workerId,
          JSON.stringify({
            code,
            message:
              error instanceof Error
                ? error.message.replace(/[\r\n]+/g, " ").slice(0, 500)
                : "Pemrosesan sumber pengetahuan gagal.",
          }),
          retryable,
        ],
      );
    }
    return true;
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
    return space.owner_scope === "platform"
      ? "platform"
      : (space.institution_id ?? "platform");
  }

  private async loadBytes(
    job: ClaimedJob,
    source: SourceRow,
  ): Promise<{ bytes: Uint8Array; mime: string }> {
    if (source.kind === "text") {
      if (!source.content_text) throw new Error("KNOWLEDGE_SOURCE_EMPTY");
      return {
        bytes: new TextEncoder().encode(source.content_text),
        mime: source.mime_type ?? "text/plain",
      };
    }
    if (source.kind === "file") {
      if (!source.storage_path) throw new Error("KNOWLEDGE_SOURCE_EMPTY");
      const bytes = await this.storage.getObjectBytes(
        this.storage.buckets.knowledge,
        source.storage_path,
      );
      return {
        bytes,
        mime: source.mime_type ?? "application/octet-stream",
      };
    }
    if (source.kind === "url" || source.kind === "web") {
      if (!source.source_url) throw new Error("KNOWLEDGE_SOURCE_EMPTY");
      const document = await fetchPublicDocument(source.source_url);
      return { bytes: document.bytes, mime: document.contentType };
    }
    throw new Error("KNOWLEDGE_SOURCE_KIND_UNSUPPORTED");
  }

  private async embed(inputs: string[]): Promise<number[][]> {
    const output: number[][] = [];
    const batchSize = 16;
    for (let offset = 0; offset < inputs.length; offset += batchSize) {
      const batch = inputs.slice(offset, offset + batchSize);
      let response: Response;
      try {
        response = await fetch(`${this.config.OLLAMA_BASE_URL}/api/embed`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: this.config.OLLAMA_EMBEDDING_MODEL,
            input: batch,
          }),
        });
      } catch {
        throw Object.assign(new Error("EMBEDDING_UNAVAILABLE"), {
          retryable: true,
        });
      }
      if (!response.ok) {
        throw Object.assign(new Error("EMBEDDING_UNAVAILABLE"), {
          retryable: true,
        });
      }
      const payload = (await response.json()) as { embeddings?: number[][] };
      if (!Array.isArray(payload.embeddings)) {
        throw Object.assign(new Error("EMBEDDING_INVALID"), {
          retryable: true,
        });
      }
      output.push(...payload.embeddings);
    }
    return output;
  }

  private async indexRevision(job: ClaimedJob): Promise<void> {
    if (!job.revision_id) throw new Error("KNOWLEDGE_REVISION_MISSING");
    const source = await this.loadSource(job);
    const { bytes, mime } = await this.loadBytes(job, source);
    const text = extractText(bytes, mime);
    if (text === null) {
      throw Object.assign(new Error("PARSER_UNAVAILABLE"), { retryable: false });
    }
    const chunks = chunkText(
      text,
      this.config.KNOWLEDGE_CHUNK_SIZE,
      this.config.KNOWLEDGE_CHUNK_OVERLAP,
    );
    if (chunks.length === 0) throw new Error("KNOWLEDGE_SOURCE_EMPTY");

    const deduped: Array<{ content: string; checksum: string }> = [];
    const seen = new Set<string>();
    for (const content of chunks) {
      const checksum = sha256(content);
      if (seen.has(checksum)) continue;
      seen.add(checksum);
      deduped.push({ content, checksum });
    }

    const embeddings = await this.embed(deduped.map((item) => item.content));

    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `delete from public.knowledge_chunks
          where revision_id = $1 and knowledge_space_id = $2`,
        [job.revision_id, job.knowledge_space_id],
      );
      for (let index = 0; index < deduped.length; index += 1) {
        const item = deduped[index];
        const embedding = embeddings[index];
        if (!Array.isArray(embedding) || embedding.length === 0) {
          throw Object.assign(new Error("EMBEDDING_INVALID"), {
            retryable: true,
          });
        }
        await manager.query(
          `insert into public.knowledge_chunks
             (source_id, revision_id, knowledge_space_id, chunk_index, content,
              location, checksum, embedding)
           values ($1, $2, $3, $4, $5, '{}'::jsonb, $6, $7::extensions.vector)
           on conflict (revision_id, checksum) do nothing`,
          [
            job.source_id,
            job.revision_id,
            job.knowledge_space_id,
            index,
            item.content,
            item.checksum,
            `[${embedding.join(",")}]`,
          ],
        );
      }
      await manager.query(
        `select public.complete_knowledge_job($1, $2)`,
        [job.id, this.workerId],
      );
    });
  }

  private async parseDocument(job: ClaimedJob): Promise<void> {
    if (!job.draft_id) throw new Error("KNOWLEDGE_DRAFT_MISSING");
    const drafts = await this.dataSource.query<DraftRow[]>(
      `select id, revision_id, original_checksum, review_status::text as review_status
         from public.knowledge_parse_drafts
        where id = $1 and knowledge_space_id = $2`,
      [job.draft_id, job.knowledge_space_id],
    );
    const draft = drafts[0];
    if (!draft) throw new Error("KNOWLEDGE_DRAFT_NOT_FOUND");
    if (draft.review_status !== "parsing") {
      throw Object.assign(new Error("KNOWLEDGE_DRAFT_NOT_PARSING"), {
        retryable: false,
      });
    }

    const source = await this.loadSource(job);
    const space = await this.loadSpace(job);
    const { bytes, mime } = await this.loadBytes(job, source);
    if (draft.original_checksum && sha256(bytes) !== draft.original_checksum) {
      throw Object.assign(new Error("INPUT_CHECKSUM_MISMATCH"), {
        retryable: false,
      });
    }
    const text = extractText(bytes, mime);
    if (text === null) {
      throw Object.assign(new Error("PARSER_UNAVAILABLE"), { retryable: false });
    }

    const markdown = new TextEncoder().encode(text);
    const path = `${this.ownerPrefix(space)}/${source.id}/${draft.id}/parser-markdown.md`;
    await this.storage.putObject({
      bucket: this.storage.buckets.knowledge,
      key: path,
      body: Buffer.from(markdown),
      contentType: "text/markdown",
    });

    await this.dataSource.query(
      `select public.complete_knowledge_parse(
         $1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text,
         $7::jsonb, $8::jsonb, $9::jsonb
       )`,
      [
        job.id,
        draft.id,
        "govagent-text-v1",
        "govagent-text-v1",
        path,
        "",
        JSON.stringify({ canonicalMediaType: "text/markdown" }),
        JSON.stringify({ characters: text.length, chunks: 0 }),
        JSON.stringify([]),
      ],
    );
  }

  private async deleteDocument(job: ClaimedJob): Promise<void> {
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
}

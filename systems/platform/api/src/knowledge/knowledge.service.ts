import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { z } from "zod";
import { AppError, isUniqueViolation } from "../common/errors";
import { isArray } from "../common/value";
import {
  effectivePage,
  isNumberedPageQuery,
  numberedPage,
  numberedPageOffset,
  parsePageWindow,
} from "../common/pagination";
import { resolveActiveInstitution } from "../common/resource-owner";
import { StorageService } from "../storage/storage.service";

export const MAX_KNOWLEDGE_FILES = 20;
export const MAX_KNOWLEDGE_FILE_BYTES = 100 * 1024 * 1024;
const MAX_KNOWLEDGE_BATCH_BYTES = 100 * 1024 * 1024;
const MAX_KNOWLEDGE_TEXT_CHARS = 2_000_000;

export type UploadedKnowledgeFile = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

export type KnowledgeUploadInput = {
  title?: string | undefined;
  text?: string | undefined;
  files: UploadedKnowledgeFile[];
};

type FileValidation =
  | {
      ok: true;
      name: string;
      title: string;
      mediaType: string;
      bytes: Buffer;
      size: number;
      checksum: string;
    }
  | { ok: false; name: string; error: string };

export type KnowledgeScope = {
  actorId: string;
  portal: "workspace" | "platform";
  institutionId: string | null;
  institutionSlug: string | null;
};

export type KnowledgeCollectionQuery = {
  owner?: string | undefined;
  search?: string | undefined;
  type?: string | undefined;
  status?: string | undefined;
  cursorValue?: string | undefined;
  cursorId?: string | undefined;
  cursorDirection?: string | undefined;
  limit?: string | undefined;
  mode?: string | undefined;
  page?: string | undefined;
  pageSize?: string | undefined;
};

const KNOWLEDGE_STATUSES = [
  "uploaded",
  "parsing",
  "awaiting_review",
  "rejected",
  "approved",
  "indexing",
  "ready",
  "parse_failed",
  "index_failed",
  "pending",
  "processing",
  "failed",
  "superseded",
] as const;

const SOURCE_KINDS = ["file", "text", "url", "web"] as const;

const ownerParameter = z.union([z.literal("all"), z.literal("platform"), z.uuid()]);

type OwnerFilter =
  { kind: "all" } | { kind: "platform" } | { kind: "institution"; institutionId: string };

type SqlFilter = { sql: string; params: unknown[] };

type KnowledgeSourceListRow = {
  id: string;
  title: string;
  kind: string;
  status: string;
  source_url?: string | null | undefined;
  mime_type?: string | null | undefined;
  byte_size?: string | number | null | undefined;
  is_active?: boolean | undefined;
  serving_state?: string | null | undefined;
  edit_version?: number | undefined;
  updated_at: Date;
  created_at?: Date | undefined;
  owner_scope?: string | undefined;
  institution_id?: string | null | undefined;
  institution_slug?: string | null | undefined;
  institution_name?: string | null | undefined;
  institution_status?: string | null | undefined;
};

type KnowledgeIntakeRow = {
  id: string;
  title: string;
  kind: string;
  status: string;
  updated_at: Date;
};

type KnowledgeDetailSourceRow = {
  id: string;
  title: string;
  kind: string;
  status: string;
  updated_at: Date;
  mime_type: string | null;
  byte_size: string | number | null;
  source_url: string | null;
  is_active: boolean;
  last_error: unknown;
  edit_version: number;
  latest_revision_id: string | null;
  active_revision_id: string | null;
  indexed_revision_id: string | null;
  publication_action: string | null;
  publication_failure_code: string | null;
  content_text: string | null;
  knowledge_space_id: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function stringParameter(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

const extensionMediaTypes: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  html: "text/html",
  htm: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const officeMediaTypes = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

function hasPrefix(bytes: Buffer, prefix: readonly number[]): boolean {
  return prefix.every((value, index) => bytes[index] === value);
}

function safeFilename(value: string): string {
  const cleaned = value
    .normalize("NFKC")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
  return cleaned || "dokumen";
}

function normalizeTitle(value: string): string | null {
  const title = value.trim().replace(/\s+/g, " ");
  return title.length >= 2 && title.length <= 200 ? title : null;
}

function titleFromFilename(value: string): string {
  const withoutExtension = value
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .trim();
  return normalizeTitle(withoutExtension) ?? normalizeTitle(value) ?? "Berkas tanpa judul";
}

function sanitizePastedText(value: string): string {
  let current = value;
  let previous: string;
  do {
    previous = current;
    current = current.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, "");
  } while (current !== previous);
  do {
    previous = current;
    current = current.replace(/<[^>]+>/g, " ");
  } while (current !== previous);
  return current.replace(/</g, " ").replace(/\s+/g, " ").trim();
}

function validateKnowledgeFile(file: UploadedKnowledgeFile): FileValidation {
  const name = file.originalname || "dokumen";
  if (file.size < 1 || file.buffer.length < 1) {
    return { ok: false, name, error: "File kosong tidak dapat diunggah." };
  }
  if (file.size > MAX_KNOWLEDGE_FILE_BYTES || file.buffer.length > MAX_KNOWLEDGE_FILE_BYTES) {
    return { ok: false, name, error: "Ukuran file maksimal 100 MiB." };
  }
  const extension = name.toLowerCase().split(".").pop() ?? "";
  const expectedMediaType = extensionMediaTypes[extension];
  if (!expectedMediaType) {
    return {
      ok: false,
      name,
      error: `Format .${extension || "?"} tidak didukung.`,
    };
  }
  if (
    file.mimetype &&
    file.mimetype !== "application/octet-stream" &&
    file.mimetype !== expectedMediaType
  ) {
    return {
      ok: false,
      name,
      error: "Tipe MIME tidak sesuai dengan ekstensi file.",
    };
  }

  const bytes = Buffer.from(file.buffer);
  if (
    expectedMediaType === "application/pdf" &&
    !hasPrefix(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])
  ) {
    return { ok: false, name, error: "File PDF tidak valid." };
  }
  if (
    expectedMediaType === "image/png" &&
    !hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  ) {
    return { ok: false, name, error: "File PNG tidak valid." };
  }
  if (expectedMediaType === "image/jpeg" && !hasPrefix(bytes, [0xff, 0xd8, 0xff])) {
    return { ok: false, name, error: "File JPEG tidak valid." };
  }
  if (
    expectedMediaType === "image/webp" &&
    (!hasPrefix(bytes, [0x52, 0x49, 0x46, 0x46]) ||
      !hasPrefix(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50]))
  ) {
    return { ok: false, name, error: "File WEBP tidak valid." };
  }
  if (
    officeMediaTypes.has(expectedMediaType) &&
    !hasPrefix(bytes, [0x50, 0x4b, 0x03, 0x04]) &&
    !hasPrefix(bytes, [0x50, 0x4b, 0x05, 0x06]) &&
    !hasPrefix(bytes, [0x50, 0x4b, 0x07, 0x08])
  ) {
    return { ok: false, name, error: "File Office tidak valid." };
  }
  if (expectedMediaType.startsWith("text/")) {
    try {
      if (bytes.includes(0)) throw new Error("binary");
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return { ok: false, name, error: "File teks harus UTF-8." };
    }
  }

  return {
    ok: true,
    name,
    title: titleFromFilename(name),
    mediaType: expectedMediaType,
    bytes,
    size: bytes.length,
    checksum: createHash("sha256").update(bytes).digest("hex"),
  };
}

function isKnowledgeStatus(value: string): value is (typeof KNOWLEDGE_STATUSES)[number] {
  return KNOWLEDGE_STATUSES.some((status) => status === value);
}

@Injectable()
export class KnowledgeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  private async spaceId(scope: KnowledgeScope): Promise<string> {
    if (scope.portal === "workspace" && !scope.institutionId) {
      throw new AppError(403, "WORKSPACE_REQUIRED");
    }
    if (scope.institutionId) {
      const existing = await this.dataSource.query<Array<{ id: string }>>(
        `select id from public.knowledge_spaces
          where owner_scope = 'institution' and institution_id = $1`,
        [scope.institutionId],
      );
      if (existing[0]) return existing[0].id;
      try {
        const inserted = await this.dataSource.query<Array<{ id: string }>>(
          `insert into public.knowledge_spaces (owner_scope, institution_id)
           values ('institution', $1)
           returning id`,
          [scope.institutionId],
        );
        if (inserted[0]) return inserted[0].id;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
      const loaded = await this.dataSource.query<Array<{ id: string }>>(
        `select id from public.knowledge_spaces
          where owner_scope = 'institution' and institution_id = $1`,
        [scope.institutionId],
      );
      if (loaded[0]) return loaded[0].id;
      throw new AppError(500, "KNOWLEDGE_SPACE_CREATE_FAILED");
    }
    const platform = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_spaces
        where owner_scope = 'platform' limit 1`,
    );
    if (platform[0]) return platform[0].id;
    const created = await this.dataSource.query<Array<{ id: string }>>(
      `insert into public.knowledge_spaces (owner_scope, institution_id)
       values ('platform', null)
       returning id`,
    );
    if (created[0]) return created[0].id;
    throw new AppError(500, "KNOWLEDGE_SPACE_CREATE_FAILED");
  }

  private async readTextPreview(bucket: string, key: string | null, prefix?: string) {
    if (!key || (prefix && !key.startsWith(`${prefix}/`))) return null;
    try {
      const bytes = await this.storage.getObjectBytes(bucket, key);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return text.trim().length > 0 ? text : null;
    } catch {
      return null;
    }
  }

  private previewMediaType(value: string | null): "text/markdown" | "text/plain" {
    return value?.includes("markdown") ? "text/markdown" : "text/plain";
  }

  private ownerFilter(scope: KnowledgeScope, owner?: string): OwnerFilter {
    if (scope.portal === "workspace") {
      if (!scope.institutionId) throw new AppError(403, "WORKSPACE_REQUIRED");
      return { kind: "institution", institutionId: scope.institutionId };
    }
    const normalized = owner?.trim();
    if (!normalized) return { kind: "all" };
    const parsed = ownerParameter.safeParse(normalized);
    if (!parsed.success || parsed.data === "all") return { kind: "all" };
    if (parsed.data === "platform") return { kind: "platform" };
    return { kind: "institution", institutionId: parsed.data };
  }

  resolveInstitution(institutionId?: string) {
    return resolveActiveInstitution(this.dataSource, institutionId);
  }

  async upload(scope: KnowledgeScope, input: KnowledgeUploadInput) {
    const files = Array.isArray(input.files) ? input.files : [];
    const hasFiles = files.length > 0;
    const hasText = typeof input.text === "string" && input.text.trim().length > 0;
    if (hasFiles && hasText) throw new AppError(400, "KNOWLEDGE_UPLOAD_AMBIGUOUS");
    if (hasFiles) return this.uploadFiles(scope, { ...input, files });
    if (hasText) return this.uploadText(scope, input);
    throw new AppError(400, "KNOWLEDGE_UPLOAD_EMPTY");
  }

  private storagePrefix(scope: KnowledgeScope) {
    return scope.institutionId ?? "platform";
  }

  private async removeObjects(keys: string[]) {
    await Promise.all(
      keys.map((key) =>
        this.storage.deleteObject(this.storage.buckets.knowledge, key).catch(() => undefined),
      ),
    );
  }

  private async uploadFiles(scope: KnowledgeScope, input: KnowledgeUploadInput) {
    const files = Array.isArray(input.files) ? input.files : [];
    if (files.length > MAX_KNOWLEDGE_FILES) {
      throw new AppError(400, "KNOWLEDGE_BATCH_FILE_COUNT_INVALID");
    }
    const selectedBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (selectedBytes > MAX_KNOWLEDGE_BATCH_BYTES) {
      throw new AppError(400, "KNOWLEDGE_BATCH_BYTES_INVALID");
    }

    const results: Array<{
      name: string;
      sourceId?: string | undefined;
      error?: string | undefined;
    }> = [];
    const valid: Array<Extract<FileValidation, { ok: true }>> = [];
    for (const file of files) {
      const inspection = validateKnowledgeFile(file);
      if (inspection.ok) valid.push(inspection);
      else results.push({ name: inspection.name, error: inspection.error });
    }
    if (valid.length === 0) return { batchId: "", files: results };

    const requestedTitle = normalizeTitle(input.title ?? "");
    const uploaded: Array<{
      inspection: Extract<FileValidation, { ok: true }>;
      sourceId: string;
      storagePath: string;
    }> = [];
    for (const inspection of valid) {
      const sourceId = randomUUID();
      const storagePath = `${this.storagePrefix(scope)}/${sourceId}/original/${randomUUID()}-${safeFilename(inspection.name)}`;
      try {
        await this.storage.putObject({
          bucket: this.storage.buckets.knowledge,
          key: storagePath,
          body: inspection.bytes,
          contentType: inspection.mediaType,
        });
        uploaded.push({ inspection, sourceId, storagePath });
      } catch {
        results.push({
          name: inspection.name,
          error: "File tidak dapat diunggah.",
        });
      }
    }
    if (uploaded.length === 0) return { batchId: "", files: results };

    const owner =
      scope.portal === "workspace" || scope.institutionId
        ? {
            institutionId: scope.institutionId,
            institutionSlug: scope.institutionSlug,
            portal: scope.portal,
          }
        : { institutionId: null, institutionSlug: null, portal: scope.portal };

    if (files.length === 1 && uploaded.length === 1) {
      const item = uploaded[0];
      if (!item) throw new Error("Missing item");
      try {
        await this.dataSource.transaction(async (manager) => {
          await manager.query(
            `select * from public.create_knowledge_file_draft(
               $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::uuid,
               $7::text, $8::text, $9::bigint, $10::text, $11::text, $12::text
             )`,
            [
              scope.actorId,
              owner.portal,
              owner.institutionId,
              owner.institutionSlug,
              null,
              scope.actorId,
              requestedTitle ?? item.inspection.title,
              item.inspection.mediaType,
              item.inspection.size,
              item.inspection.checksum,
              item.storagePath,
              "file",
            ],
          );
        });
      } catch (error) {
        await this.removeObjects([item.storagePath]);
        throw this.uploadError(error);
      }
      results.push({ name: item.inspection.name, sourceId: item.sourceId });
      return { batchId: "", files: results };
    }

    const totalBytes = uploaded.reduce((sum, item) => sum + item.inspection.size, 0);
    try {
      const batchId = await this.dataSource.transaction(async (manager) => {
        const rows = await manager.query<Array<{ batch_id: string }>>(
          `select public.create_knowledge_upload_batch(
             $1::uuid, $2::text, $3::uuid, $4::text, $5::integer, $6::bigint
           ) as batch_id`,
          [
            scope.actorId,
            owner.portal,
            owner.institutionId,
            owner.institutionSlug,
            uploaded.length,
            totalBytes,
          ],
        );
        const id = rows[0]?.batch_id;
        if (!id) throw new Error("KNOWLEDGE_BATCH_NOT_CREATED");
        for (const item of uploaded) {
          await manager.query(
            `select * from public.create_knowledge_file_draft(
               $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::uuid,
               $7::text, $8::text, $9::bigint, $10::text, $11::text, $12::text
             )`,
            [
              scope.actorId,
              owner.portal,
              owner.institutionId,
              owner.institutionSlug,
              id,
              scope.actorId,
              item.inspection.title,
              item.inspection.mediaType,
              item.inspection.size,
              item.inspection.checksum,
              item.storagePath,
              "file",
            ],
          );
        }
        return id;
      });
      for (const item of uploaded) {
        results.push({ name: item.inspection.name, sourceId: item.sourceId });
      }
      return { batchId, files: results };
    } catch (error) {
      await this.removeObjects(uploaded.map((item) => item.storagePath));
      throw this.uploadError(error);
    }
  }

  private async uploadText(scope: KnowledgeScope, input: KnowledgeUploadInput) {
    const title = normalizeTitle(input.title ?? "");
    if (!title) throw new AppError(400, "KNOWLEDGE_TITLE_INVALID");
    if ((input.text?.length ?? 0) > MAX_KNOWLEDGE_TEXT_CHARS) {
      throw new AppError(400, "KNOWLEDGE_TEXT_TOO_LARGE");
    }
    const markdown = sanitizePastedText(input.text ?? "");
    if (!markdown) throw new AppError(400, "KNOWLEDGE_SOURCE_EMPTY");

    const sourceId = randomUUID();
    const revisionId = randomUUID();
    const bytes = Buffer.from(markdown.replace(/\r\n?/g, "\n"), "utf8");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const storagePath = `${this.storagePrefix(scope)}/${sourceId}/revisions/${revisionId}/${checksum}.md`;

    try {
      await this.storage.putObject({
        bucket: this.storage.buckets.knowledge,
        key: storagePath,
        body: bytes,
        contentType: "text/markdown",
      });
    } catch {
      throw new AppError(503, "KNOWLEDGE_STORAGE_UNAVAILABLE");
    }

    try {
      const rows = await this.dataSource.transaction(async (manager) =>
        manager.query<Array<{ source_id: string; revision_id: string; job_id: string }>>(
          `select * from public.create_knowledge_text_source_with_snapshot(
             $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::uuid,
             $7::text, $8::text, $9::text, $10::text, $11::text
           )`,
          [
            scope.actorId,
            scope.portal,
            scope.institutionId,
            scope.institutionSlug,
            sourceId,
            revisionId,
            title,
            markdown,
            this.storage.buckets.knowledge,
            storagePath,
            checksum,
          ],
        ),
      );
      const row = rows.at(0);
      if (!row) throw new Error("KNOWLEDGE_SOURCE_NOT_CREATED");
      return {
        sourceId: row.source_id,
        revisionId: row.revision_id,
        jobId: row.job_id,
        kind: "text" as const,
      };
    } catch (error) {
      await this.removeObjects([storagePath]);
      throw this.uploadError(error);
    }
  }

  private uploadError(error: unknown): AppError {
    if (error instanceof AppError) return error;
    const message = error instanceof Error ? error.message : "";
    const known: Record<string, string> = {
      BATCH_FILE_COUNT_INVALID: "KNOWLEDGE_BATCH_FILE_COUNT_INVALID",
      BATCH_BYTES_INVALID: "KNOWLEDGE_BATCH_BYTES_INVALID",
      OWNER_STORAGE_PATH_INVALID: "KNOWLEDGE_STORAGE_PATH_INVALID",
      KNOWLEDGE_SOURCE_PAYLOAD_INVALID: "KNOWLEDGE_SOURCE_INVALID",
      KNOWLEDGE_FILE_DRAFT_PAYLOAD_INVALID: "KNOWLEDGE_FILE_INVALID",
      MANAGEMENT_OWNER_UNAUTHORIZED: "KNOWLEDGE_OWNER_UNAUTHORIZED",
      PLATFORM_KNOWLEDGE_SPACE_NOT_FOUND: "KNOWLEDGE_SPACE_NOT_FOUND",
    };
    for (const [needle, code] of Object.entries(known)) {
      if (message.includes(needle)) {
        return new AppError(code === "KNOWLEDGE_OWNER_UNAUTHORIZED" ? 403 : 400, code);
      }
    }
    return new AppError(500, "KNOWLEDGE_UPLOAD_FAILED");
  }

  async batchDetail(scope: KnowledgeScope, batchId: string) {
    const spaceId = scope.portal === "workspace" ? await this.spaceId(scope) : null;
    const params: unknown[] = [batchId];
    const spaceClause = spaceId ? `and b.knowledge_space_id = $2` : "";
    if (spaceId) params.push(spaceId);
    const batches = await this.dataSource.query<
      Array<{
        id: string;
        file_count: number;
        total_bytes: string | number;
        knowledge_space_id: string;
        aggregate_status: string;
      }>
    >(
      `select b.id, b.file_count, b.total_bytes, b.knowledge_space_id,
              case
                when count(d.id) filter (where d.review_status in ('parsing', 'awaiting_review')) > 0 then 'processing'
                when count(d.id) filter (where d.review_status = 'parse_failed') > 0 then 'failed'
                else 'completed'
              end as aggregate_status
         from public.knowledge_upload_batches b
         left join public.knowledge_parse_drafts d
           on d.batch_id = b.id and d.knowledge_space_id = b.knowledge_space_id
        where b.id = $1 ${spaceClause}
        group by b.id, b.file_count, b.total_bytes, b.knowledge_space_id`,
      params,
    );
    const batch = batches.at(0);
    if (!batch) throw new AppError(404, "KNOWLEDGE_BATCH_NOT_FOUND");

    const files = await this.dataSource.query<
      Array<{
        source_id: string;
        title: string;
        source_status: string;
        review_status: string | null;
        progress: number | null;
        error_code: string | null;
        error_message: string | null;
      }>
    >(
      `select d.source_id, s.title, s.status::text as source_status,
              d.review_status::text as review_status, j.progress,
              d.error_code, d.error_message
         from public.knowledge_parse_drafts d
         join public.knowledge_sources s
           on s.id = d.source_id and s.knowledge_space_id = d.knowledge_space_id
         left join lateral (
           select job.progress
             from public.knowledge_jobs job
            where job.draft_id = d.id and job.knowledge_space_id = d.knowledge_space_id
            order by job.created_at desc, job.id desc
            limit 1
         ) j on true
        where d.batch_id = $1 and d.knowledge_space_id = $2
        order by s.created_at, s.id`,
      [batchId, batch.knowledge_space_id],
    );

    return {
      batchId: batch.id,
      aggregateStatus: batch.aggregate_status,
      fileCount: batch.file_count,
      totalBytes: Number(batch.total_bytes),
      files: files.map((file) => ({
        sourceId: file.source_id,
        title: file.title,
        sourceStatus: file.source_status,
        reviewStatus: file.review_status,
        progress: file.progress,
        error: file.error_code ? `${file.error_code}: ${file.error_message ?? ""}`.trim() : null,
      })),
    };
  }

  async detail(scope: KnowledgeScope, sourceId: string) {
    if (!z.uuid().safeParse(sourceId).success) {
      throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
    }
    const spaceId = scope.portal === "workspace" ? await this.spaceId(scope) : null;
    const params: unknown[] = [sourceId];
    const spaceClause = spaceId ? `and s.knowledge_space_id = $2` : "";
    if (spaceId) params.push(spaceId);
    const sources = await this.dataSource.query<KnowledgeDetailSourceRow[]>(
      `select s.id, s.title, s.kind::text as kind, s.status::text as status,
              s.updated_at, s.mime_type, s.byte_size, s.source_url, s.is_active,
              s.last_error, s.edit_version, s.latest_revision_id,
              s.active_revision_id, s.indexed_revision_id,
              s.publication_action::text as publication_action,
              s.publication_failure_code, s.content_text, s.knowledge_space_id,
              ks.owner_scope::text as owner_scope, ks.institution_id
         from public.knowledge_sources s
         join public.knowledge_spaces ks on ks.id = s.knowledge_space_id
        where s.id = $1 and s.is_active ${spaceClause}`,
      params,
    );
    const source = sources.at(0);
    if (!source) throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");

    const [drafts, indexedDocuments, indexedRevisions, webResults, publicationJobs] =
      await Promise.all([
        this.dataSource.query<
          Array<{
            id: string;
            review_status: string;
            version: number;
            parser_markdown_path: string | null;
            edited_markdown_path: string | null;
            final_markdown_path: string | null;
            final_markdown_checksum: string | null;
            error_code: string | null;
            error_message: string | null;
          }>
        >(
          `select id, review_status::text as review_status, version,
                  parser_markdown_path, edited_markdown_path, final_markdown_path,
                  final_markdown_checksum, error_code, error_message
             from public.knowledge_parse_drafts
            where source_id = $1 and knowledge_space_id = $2
            order by created_at desc, id desc
            limit 1`,
          [sourceId, source.knowledge_space_id],
        ),
        source.indexed_revision_id
          ? this.dataSource.query<
              Array<{
                artifact_bucket: string | null;
                artifact_storage_key: string | null;
                artifact_media_type: string | null;
                artifact_checksum: string | null;
                created_at: Date;
              }>
            >(
              `select artifact_bucket, artifact_storage_key, artifact_media_type,
                      artifact_checksum, created_at
                 from public.knowledge_indexed_documents
                where source_id = $1 and knowledge_space_id = $2 and revision_id = $3
                limit 1`,
              [sourceId, source.knowledge_space_id, source.indexed_revision_id],
            )
          : Promise.resolve([]),
        source.indexed_revision_id
          ? this.dataSource.query<Array<{ content_checksum: string | null; created_at: Date }>>(
              `select content_checksum, created_at
                 from public.knowledge_source_revisions
                where id = $1 and source_id = $2 and knowledge_space_id = $3
                limit 1`,
              [source.indexed_revision_id, sourceId, source.knowledge_space_id],
            )
          : Promise.resolve([]),
        this.dataSource.query<
          Array<{
            id: string;
            job_id: string | null;
            canonical_url: string | null;
            final_url: string | null;
            markdown_excerpt: string | null;
            media_type: string | null;
          }>
        >(
          `select id, job_id, canonical_url, final_url, markdown_excerpt, media_type
             from public.web_scrape_item_revisions
            where knowledge_source_id = $1 and knowledge_space_id = $2
            order by created_at desc, id desc
            limit 1`,
          [sourceId, source.knowledge_space_id],
        ),
        this.dataSource.query<
          Array<{
            status: string;
            failure_code: string | null;
            failure_summary: string | null;
          }>
        >(
          `select status::text as status, failure_code, failure_summary
             from public.knowledge_publication_jobs
            where source_id = $1 and knowledge_space_id = $2
            order by created_at desc, id desc
            limit 1`,
          [sourceId, source.knowledge_space_id],
        ),
      ]);

    const draft = drafts.at(0) ?? null;
    const indexedDocument = indexedDocuments.at(0) ?? null;
    const indexedRevision = indexedRevisions.at(0) ?? null;
    const webResult = webResults.at(0) ?? null;
    const publicationJob = publicationJobs.at(0) ?? null;
    const ownerPrefix = source.owner_scope === "platform" ? "platform" : source.institution_id;

    let previewText = "";
    let previewMediaType: "text/markdown" | "text/plain" = "text/plain";

    const artifactBucket =
      indexedDocument?.artifact_bucket === "knowledge-files" ||
      indexedDocument?.artifact_bucket === "web-scrape-files"
        ? indexedDocument.artifact_bucket
        : null;
    if (
      artifactBucket &&
      ["text/markdown", "text/plain"].includes(indexedDocument?.artifact_media_type ?? "")
    ) {
      const artifactText = await this.readTextPreview(
        artifactBucket,
        indexedDocument?.artifact_storage_key ?? null,
        ownerPrefix ?? undefined,
      );
      if (artifactText) {
        previewText = artifactText;
        previewMediaType = this.previewMediaType(indexedDocument?.artifact_media_type ?? null);
      }
    }

    if (!previewText && draft && ownerPrefix) {
      const draftPath =
        draft.final_markdown_path ?? draft.edited_markdown_path ?? draft.parser_markdown_path;
      const draftText = await this.readTextPreview(
        this.storage.buckets.knowledge,
        draftPath,
        `${ownerPrefix}/${sourceId}`,
      );
      if (draftText) {
        previewText = draftText;
        previewMediaType = "text/markdown";
      }
    }

    if (!previewText && source.content_text?.trim()) {
      previewText = source.content_text;
    }

    if (!previewText && webResult?.markdown_excerpt?.trim()) {
      previewText = webResult.markdown_excerpt;
      previewMediaType = this.previewMediaType(webResult.media_type);
    }

    if (!previewText && source.indexed_revision_id) {
      const chunks = await this.dataSource.query<Array<{ content: string }>>(
        `select content
           from public.knowledge_chunks
          where source_id = $1 and knowledge_space_id = $2 and revision_id = $3
          order by chunk_index
          limit 10`,
        [sourceId, source.knowledge_space_id, source.indexed_revision_id],
      );
      if (chunks.length > 0) {
        previewText = chunks.map((chunk) => chunk.content).join("\n\n");
      }
    }

    if (previewMediaType === "text/plain" && previewText.length > 1_000) {
      previewText = previewText.slice(0, 1_000);
    }

    const failure =
      source.last_error && typeof source.last_error === "object" && !isArray(source.last_error)
        ? (source.last_error as { code?: unknown; message?: unknown })
        : {};
    const publicationJobFailed = publicationJob?.status === "failed";
    const publicationFailureCode =
      source.publication_failure_code ??
      (publicationJobFailed ? publicationJob.failure_code : null);
    const publicationFailureSummary = publicationJobFailed
      ? (publicationJob.failure_summary ?? "")
      : "";
    const reviewAvailable =
      draft !== null &&
      ["parsing", "awaiting_review", "rejected", "approved", "parse_failed"].includes(
        draft.review_status,
      );
    const activeRevisionId = source.active_revision_id ?? null;
    const indexedRevisionId = source.indexed_revision_id ?? null;
    const availableAction = activeRevisionId
      ? "unpublish"
      : indexedRevisionId && indexedDocument
        ? "publish"
        : null;

    return {
      id: source.id,
      title: source.title,
      kind: source.kind,
      status: source.status,
      updatedAt: source.updated_at,
      mimeType: source.mime_type,
      byteSize: source.byte_size === null ? null : Number(source.byte_size),
      sourceUrl: source.source_url,
      isActive: source.is_active,
      errorCode: typeof failure.code === "string" ? failure.code : null,
      errorMessage: typeof failure.message === "string" ? failure.message : null,
      editVersion: source.edit_version,
      latestRevisionId: source.latest_revision_id ?? null,
      indexedRevisionId,
      activeRevisionId,
      publicationState: activeRevisionId ? "published" : "unpublished",
      pendingAction: publicationJobFailed ? null : (source.publication_action ?? null),
      indexedAt: indexedRevision?.created_at ?? indexedDocument?.created_at ?? null,
      checksum:
        indexedRevision?.content_checksum ??
        indexedDocument?.artifact_checksum ??
        draft?.final_markdown_checksum ??
        null,
      indexedDocumentAvailable: indexedDocument !== null,
      sourceJobId: webResult?.job_id ?? null,
      sourceResultId: webResult?.id ?? null,
      canonicalUrl: webResult?.canonical_url ?? null,
      finalUrl: webResult?.final_url ?? null,
      preview: {
        mediaType: previewMediaType,
        text: previewText,
      },
      availableAction,
      publicationFailure: publicationFailureCode
        ? { code: publicationFailureCode, summary: publicationFailureSummary }
        : null,
      reviewAvailable,
      reviewStatus: draft?.review_status ?? null,
      reviewError: draft?.error_code
        ? { code: draft.error_code, message: draft.error_message ?? "" }
        : null,
    };
  }

  async parsePreview(scope: KnowledgeScope, sourceId: string) {
    const spaceId = scope.portal === "workspace" ? await this.spaceId(scope) : null;
    const params: unknown[] = [sourceId];
    const spaceClause = spaceId ? `and d.knowledge_space_id = $2` : "";
    if (spaceId) params.push(spaceId);
    const drafts = await this.dataSource.query<
      Array<{
        id: string;
        source_id: string;
        review_status: string;
        version: number;
        parser_version: string | null;
        pipeline_version: string | null;
        parser_markdown_path: string | null;
        edited_markdown_path: string | null;
        parse_statistics: Record<string, unknown>;
        warnings: unknown;
        error_code: string | null;
        error_message: string | null;
        approved_at: Date | null;
        final_markdown_checksum: string | null;
        title: string;
        source_status: string;
        mime_type: string | null;
        indexed_revision_id: string | null;
        active_revision_id: string | null;
        owner_scope: "platform" | "institution";
        institution_id: string | null;
        source_checksum: string | null;
      }>
    >(
      `select d.id, d.source_id, d.review_status::text as review_status, d.version,
              d.parser_version, d.pipeline_version, d.parser_markdown_path,
              d.edited_markdown_path, d.parse_statistics, d.warnings,
              d.error_code, d.error_message, d.approved_at,
              d.final_markdown_checksum, s.title, s.status::text as source_status,
              s.mime_type, s.indexed_revision_id, s.active_revision_id,
              ks.owner_scope::text as owner_scope, ks.institution_id,
              (
                select r.content_checksum
                  from public.knowledge_source_revisions r
                 where r.source_id = s.id and r.knowledge_space_id = s.knowledge_space_id
                 order by r.revision_number desc
                 limit 1
              ) as source_checksum
         from public.knowledge_parse_drafts d
         join public.knowledge_sources s
           on s.id = d.source_id and s.knowledge_space_id = d.knowledge_space_id
         join public.knowledge_spaces ks on ks.id = d.knowledge_space_id
        where d.source_id = $1 ${spaceClause}
        order by d.created_at desc, d.id desc
        limit 1`,
      params,
    );
    const draft = drafts.at(0);
    if (!draft) throw new AppError(404, "KNOWLEDGE_DRAFT_NOT_FOUND");

    let markdown: string | null = null;
    const markdownPath = draft.edited_markdown_path ?? draft.parser_markdown_path;
    const prefix = draft.owner_scope === "platform" ? "platform" : draft.institution_id;
    if (markdownPath && prefix && markdownPath.startsWith(`${prefix}/${sourceId}/`)) {
      try {
        const bytes = await this.storage.getObjectBytes(
          this.storage.buckets.knowledge,
          markdownPath,
        );
        markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        markdown = null;
      }
    }

    return {
      sourceId: draft.source_id,
      draftId: draft.id,
      title: draft.title,
      mediaType: draft.mime_type ?? "application/octet-stream",
      reviewStatus: draft.review_status,
      sourceStatus: draft.source_status,
      version: draft.version,
      markdown,
      parserVersion: draft.parser_version,
      pipelineVersion: draft.pipeline_version,
      statistics: draft.parse_statistics,
      warnings: isArray(draft.warnings)
        ? draft.warnings.filter((value): value is string => typeof value === "string")
        : [],
      error: draft.error_code
        ? { code: draft.error_code, message: draft.error_message ?? "" }
        : null,
      approvedAt: draft.approved_at,
      finalChecksum: draft.final_markdown_checksum,
      sourceChecksum: draft.source_checksum,
      indexedRevisionId: draft.indexed_revision_id,
      activeRevisionId: draft.active_revision_id,
    };
  }

  private reviewArgs(scope: KnowledgeScope): unknown[] {
    return [scope.actorId, scope.portal, scope.institutionId, scope.institutionSlug];
  }

  private reviewError(error: unknown, fallback: string): AppError {
    const message = error instanceof Error ? error.message : "";
    for (const code of [
      "DRAFT_NOT_FOUND",
      "DRAFT_NOT_REVIEWABLE",
      "DRAFT_VERSION_CONFLICT",
      "KNOWLEDGE_DRAFT_STORAGE_PATH_INVALID",
      "KNOWLEDGE_PARSE_JOB_NOT_FOUND",
      "KNOWLEDGE_SOURCE_NOT_FOUND",
      "REVISION_ID_CONFLICT",
    ]) {
      if (message.includes(code)) {
        return new AppError(code === "KNOWLEDGE_SOURCE_NOT_FOUND" ? 404 : 409, code);
      }
    }
    if (/^VERSION_CONFLICT:\d+$/.test(message)) {
      return new AppError(409, "DRAFT_VERSION_CONFLICT");
    }
    return new AppError(500, fallback);
  }

  async saveDraft(
    scope: KnowledgeScope,
    input: {
      sourceId: string;
      draftId: string;
      markdown: string;
      expectedVersion: number;
    },
  ) {
    const spaceId = await this.spaceId(scope);
    const drafts = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_parse_drafts
        where id = $1 and source_id = $2 and knowledge_space_id = $3`,
      [input.draftId, input.sourceId, spaceId],
    );
    if (!drafts[0]) throw new AppError(404, "KNOWLEDGE_DRAFT_NOT_FOUND");
    const normalized = input.markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const bytes = new TextEncoder().encode(normalized);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const path = `${this.storagePrefix(scope)}/${input.sourceId}/edited-v${String(
      input.expectedVersion + 1,
    )}-${checksum}.md`;
    await this.storage.putObject({
      bucket: this.storage.buckets.knowledge,
      key: path,
      body: Buffer.from(bytes),
      contentType: "text/markdown",
    });
    try {
      const rows = await this.dataSource.query<Array<{ version: number }>>(
        `select public.save_knowledge_draft(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::text, $7::int
         ) as version`,
        [...this.reviewArgs(scope), input.draftId, path, input.expectedVersion],
      );
      return { newVersion: rows[0]?.version ?? input.expectedVersion + 1 };
    } catch (error) {
      await this.storage.deleteObject(this.storage.buckets.knowledge, path).catch(() => undefined);
      throw this.reviewError(error, "DRAFT_SAVE_FAILED");
    }
  }

  async resetDraft(
    scope: KnowledgeScope,
    input: { sourceId: string; draftId: string },
  ): Promise<void> {
    const spaceId = await this.spaceId(scope);
    const drafts = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_parse_drafts
        where id = $1 and source_id = $2 and knowledge_space_id = $3`,
      [input.draftId, input.sourceId, spaceId],
    );
    if (!drafts[0]) throw new AppError(404, "KNOWLEDGE_DRAFT_NOT_FOUND");
    try {
      await this.dataSource.query(
        `select public.reset_knowledge_draft(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid
         )`,
        [...this.reviewArgs(scope), input.draftId],
      );
    } catch (error) {
      throw this.reviewError(error, "DRAFT_RESET_FAILED");
    }
  }

  async rejectDraft(
    scope: KnowledgeScope,
    input: { sourceId: string; draftId: string },
  ): Promise<void> {
    const spaceId = await this.spaceId(scope);
    const drafts = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_parse_drafts
        where id = $1 and source_id = $2 and knowledge_space_id = $3`,
      [input.draftId, input.sourceId, spaceId],
    );
    if (!drafts[0]) throw new AppError(404, "KNOWLEDGE_DRAFT_NOT_FOUND");
    try {
      await this.dataSource.query(
        `select public.reject_knowledge_draft(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::text, $7::text
         )`,
        [...this.reviewArgs(scope), input.draftId, "REJECTED_BY_ADMIN", "Draft ditolak."],
      );
    } catch (error) {
      throw this.reviewError(error, "DRAFT_REJECT_FAILED");
    }
  }

  async approveDraft(
    scope: KnowledgeScope,
    input: {
      sourceId: string;
      draftId: string;
      expectedVersion: number;
      markdown: string;
    },
  ) {
    const spaceId = await this.spaceId(scope);
    const drafts = await this.dataSource.query<
      Array<{ revision_id: string | null; version: number; title: string }>
    >(
      `select d.revision_id, d.version, s.title
         from public.knowledge_parse_drafts d
         join public.knowledge_sources s
           on s.id = d.source_id and s.knowledge_space_id = d.knowledge_space_id
        where d.id = $1 and d.source_id = $2 and d.knowledge_space_id = $3`,
      [input.draftId, input.sourceId, spaceId],
    );
    const draft = drafts.at(0);
    if (!draft) throw new AppError(404, "KNOWLEDGE_DRAFT_NOT_FOUND");
    if (draft.version !== input.expectedVersion) {
      throw new AppError(409, "DRAFT_VERSION_CONFLICT");
    }
    const normalized = input.markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const bytes = new TextEncoder().encode(normalized);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const revisionId = draft.revision_id ?? randomUUID();
    const path = `${this.storagePrefix(scope)}/${input.sourceId}/revisions/${revisionId}/${checksum}.md`;
    await this.storage.putObject({
      bucket: this.storage.buckets.knowledge,
      key: path,
      body: Buffer.from(bytes),
      contentType: "text/markdown",
    });
    try {
      const rows = await this.dataSource.query<
        Array<{
          revision_id: string;
          edit_version: number;
          job_id: string;
          status: string;
        }>
      >(
        `select * from public.approve_knowledge_parse_draft(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::uuid, $7::int,
           $8::uuid, $9::text, $10::text, $11::text, $12::text
         )`,
        [
          ...this.reviewArgs(scope),
          input.sourceId,
          input.draftId,
          input.expectedVersion,
          revisionId,
          draft.title,
          this.storage.buckets.knowledge,
          path,
          checksum,
        ],
      );
      const row = rows.at(0);
      if (!row) throw new Error("DRAFT_APPROVE_NO_RESULT");
      return {
        revisionId: row.revision_id,
        editVersion: row.edit_version,
        jobId: row.job_id,
        status: "indexing" as const,
        checksum,
      };
    } catch (error) {
      throw this.reviewError(error, "DRAFT_APPROVE_FAILED");
    }
  }

  async reparseSource(scope: KnowledgeScope, input: { sourceId: string; contentChecksum: string }) {
    const rows = await this.dataSource.query<Array<{ draft_id: string; job_id: string }>>(
      `select * from public.reparse_knowledge_source(
         $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6::text
       )`,
      [...this.reviewArgs(scope), input.sourceId, input.contentChecksum],
    );
    if (!rows[0]) throw new AppError(500, "REPARSE_FAILED");
    return { draftId: rows[0].draft_id, jobId: rows[0].job_id };
  }

  async retryParse(scope: KnowledgeScope, input: { sourceId: string }) {
    const rows = await this.dataSource.query<Array<{ job_id: string }>>(
      `select public.retry_knowledge_parse(
         $1::uuid, $2::text, $3::uuid, $4::text, $5::uuid
       ) as job_id`,
      [...this.reviewArgs(scope), input.sourceId],
    );
    if (!rows[0]) throw new AppError(500, "RETRY_PARSE_FAILED");
    return { jobId: rows[0].job_id };
  }
  private collectionFilter(
    owner: OwnerFilter,
    query: Pick<KnowledgeCollectionQuery, "search" | "type" | "status">,
    options: { includeStatus: boolean },
  ): SqlFilter {
    const clauses = ["src.is_active"];
    const params: unknown[] = [];
    const push = (value: unknown) => {
      params.push(value);
      return `$${String(params.length)}`;
    };

    if (owner.kind === "platform") {
      clauses.push("ks.owner_scope = 'platform'");
    } else if (owner.kind === "institution") {
      clauses.push("ks.owner_scope = 'institution'");
      clauses.push(`ks.institution_id = ${push(owner.institutionId)}::uuid`);
    }

    if (query.search) {
      clauses.push(`src.title ilike ${push(`%${escapeLike(query.search)}%`)}`);
    }
    if (query.type && (SOURCE_KINDS as readonly string[]).includes(query.type)) {
      clauses.push(`src.kind::text = ${push(query.type)}`);
    }
    if (
      options.includeStatus &&
      query.status &&
      (KNOWLEDGE_STATUSES as readonly string[]).includes(query.status)
    ) {
      clauses.push(`src.status::text = ${push(query.status)}`);
    }

    return { sql: clauses.join(" and "), params };
  }

  private collectionCursor(query: KnowledgeCollectionQuery) {
    const value = stringParameter(query.cursorValue);
    const id = stringParameter(query.cursorId);
    const direction = stringParameter(query.cursorDirection);
    if (direction !== "next" && direction !== "previous") return null;
    if (!value || !z.iso.datetime({ offset: true }).safeParse(value).success) {
      return null;
    }
    if (!id || !z.uuid().safeParse(id).success) return null;
    return { value, id, direction };
  }

  private collectionLimit(query: KnowledgeCollectionQuery) {
    const requested = Number.parseInt(query.limit ?? "", 10);
    if (!Number.isFinite(requested)) return 25;
    return Math.min(Math.max(requested, 1), 200);
  }

  async collection(scope: KnowledgeScope, query: KnowledgeCollectionQuery) {
    const owner = this.ownerFilter(scope, stringParameter(query.owner));
    const normalizedQuery = {
      search: stringParameter(query.search),
      type: stringParameter(query.type),
      status: stringParameter(query.status),
    };
    const filter = this.collectionFilter(owner, normalizedQuery, {
      includeStatus: true,
    });

    if (isNumberedPageQuery(query)) {
      const window = parsePageWindow(query);
      const totalRows = await this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
           from public.knowledge_sources src
           join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
          where ${filter.sql}`,
        filter.params,
      );
      const totalRow = totalRows.at(0);
      const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
      const page = effectivePage(window.page, totalItems, window.pageSize);
      const items = await this.dataSource.query<KnowledgeSourceListRow[]>(
        `select src.id, src.title, src.kind::text as kind, src.status::text as status,
                src.updated_at, ks.owner_scope::text as owner_scope,
                ks.institution_id, inst.slug::text as institution_slug,
                inst.name as institution_name, inst.status::text as institution_status
           from public.knowledge_sources src
           join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
           left join public.institutions inst on inst.id = ks.institution_id
          where ${filter.sql}
          order by src.updated_at desc, src.id desc
          limit $${String(filter.params.length + 1)} offset $${String(filter.params.length + 2)}`,
        [...filter.params, window.pageSize, numberedPageOffset(page, window.pageSize)],
      );
      return {
        ...numberedPage({
          items,
          page,
          pageSize: window.pageSize,
          totalItems,
        }),
        totalCount: totalItems,
      };
    }

    const cursor = this.collectionCursor(query);
    const limit = this.collectionLimit(query);
    const cursorSql = cursor
      ? ` and (src.updated_at, src.id) ${cursor.direction === "previous" ? ">" : "<"} ($${String(filter.params.length + 1)}::timestamptz, $${String(filter.params.length + 2)}::uuid)`
      : "";
    const cursorParams = cursor ? [cursor.value, cursor.id] : [];
    const order = cursor?.direction === "previous" ? "asc" : "desc";
    const limitParameter = `$${String(filter.params.length + cursorParams.length + 1)}`;

    const [rows, totalRows] = await Promise.all([
      this.dataSource.query<KnowledgeSourceListRow[]>(
        `select src.id, src.title, src.kind::text as kind, src.status::text as status,
                src.updated_at, ks.owner_scope::text as owner_scope,
                ks.institution_id, inst.slug::text as institution_slug,
                inst.name as institution_name, inst.status::text as institution_status
           from public.knowledge_sources src
           join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
           left join public.institutions inst on inst.id = ks.institution_id
          where ${filter.sql}${cursorSql}
          order by src.updated_at ${order}, src.id ${order}
          limit ${limitParameter}`,
        [...filter.params, ...cursorParams, limit],
      ),
      this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
           from public.knowledge_sources src
           join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
          where ${filter.sql}`,
        filter.params,
      ),
    ]);

    return {
      items: rows,
      totalCount: Number.parseInt(totalRows[0]?.count ?? "0", 10),
    };
  }

  async statusCounts(scope: KnowledgeScope, query: KnowledgeCollectionQuery) {
    const owner = this.ownerFilter(scope, stringParameter(query.owner));
    const filter = this.collectionFilter(owner, {}, { includeStatus: false });
    const rows = await this.dataSource.query<Array<{ status: string; count: string }>>(
      `select src.status::text as status, count(*)::text as count
         from public.knowledge_sources src
         join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
        where ${filter.sql}
        group by src.status`,
      filter.params,
    );
    const counts: Record<(typeof KNOWLEDGE_STATUSES)[number], number> = {
      awaiting_review: 0,
      ready: 0,
      uploaded: 0,
      parsing: 0,
      indexing: 0,
      pending: 0,
      processing: 0,
      parse_failed: 0,
      index_failed: 0,
      failed: 0,
      rejected: 0,
      approved: 0,
      superseded: 0,
    };
    for (const row of rows) {
      if (isKnowledgeStatus(row.status)) counts[row.status] = Number.parseInt(row.count, 10);
    }
    return counts;
  }

  async intakeQueue(scope: KnowledgeScope, query: KnowledgeCollectionQuery = {}) {
    const filter = this.collectionFilter(
      this.ownerFilter(scope, stringParameter(query.owner)),
      {},
      { includeStatus: false },
    );
    const baseWhere = `${filter.sql}
          and src.indexed_revision_id is null
          and src.kind::text in ('file', 'text', 'url')`;
    if (isNumberedPageQuery(query)) {
      const window = parsePageWindow(query);
      const totalRows = await this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
           from public.knowledge_sources src
           join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
          where ${baseWhere}`,
        filter.params,
      );
      const totalRow = totalRows.at(0);
      const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
      const page = effectivePage(window.page, totalItems, window.pageSize);
      const items = await this.dataSource.query<KnowledgeIntakeRow[]>(
        `select src.id, src.title, src.kind::text as kind,
                src.status::text as status, src.updated_at
           from public.knowledge_sources src
           join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
          where ${baseWhere}
          order by src.updated_at desc, src.id desc
          limit $${String(filter.params.length + 1)} offset $${String(filter.params.length + 2)}`,
        [...filter.params, window.pageSize, numberedPageOffset(page, window.pageSize)],
      );
      return numberedPage({
        items,
        page,
        pageSize: window.pageSize,
        totalItems,
      });
    }
    const items = await this.dataSource.query<KnowledgeIntakeRow[]>(
      `select src.id, src.title, src.kind::text as kind,
              src.status::text as status, src.updated_at
         from public.knowledge_sources src
         join public.knowledge_spaces ks on ks.id = src.knowledge_space_id
        where ${baseWhere}
        order by src.updated_at desc, src.id desc
        limit 25`,
      filter.params,
    );
    return {
      items,
      page: 1,
      pageSize: 25,
      totalItems: items.length,
      totalPages: items.length > 0 ? 1 : 0,
    };
  }

  async listSources(scope: KnowledgeScope): Promise<KnowledgeSourceListRow[]> {
    const spaceId = await this.spaceId(scope);
    return this.dataSource.query<KnowledgeSourceListRow[]>(
      `select id, kind::text as kind, title, source_url, mime_type, byte_size,
              status::text as status, is_active, serving_state::text as serving_state,
              edit_version, created_at, updated_at
         from public.knowledge_sources
        where knowledge_space_id = $1
        order by updated_at desc
        limit 200`,
      [spaceId],
    );
  }

  async original(scope: KnowledgeScope, sourceId: string) {
    if (!z.uuid().safeParse(sourceId).success) {
      throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
    }
    const params: unknown[] = [sourceId];
    const spaceClause =
      scope.portal === "workspace"
        ? `and knowledge_space_id = (select id from public.knowledge_spaces
             where owner_scope = 'institution' and institution_id = $2)`
        : "";
    if (scope.portal === "workspace") params.push(scope.institutionId);
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        title: string;
        mime_type: string | null;
        storage_path: string | null;
      }>
    >(
      `select id, title, mime_type, storage_path
         from public.knowledge_sources
        where id = $1 and is_active ${spaceClause}`,
      params,
    );
    const source = rows.at(0);
    if (!source?.storage_path) throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
    const bytes = await this.storage.getObjectBytes(
      this.storage.buckets.knowledge,
      source.storage_path,
    );
    return {
      bytes,
      mimeType: source.mime_type ?? "application/octet-stream",
      filename: source.title.replace(/["\\\r\n]/g, "_"),
    };
  }

  async publish(input: { scope: KnowledgeScope; sourceId: string; idempotencyKey: string }) {
    return this.changePublication("publish", input);
  }

  async unpublish(input: { scope: KnowledgeScope; sourceId: string; idempotencyKey: string }) {
    return this.changePublication("unpublish", input);
  }

  private async changePublication(
    action: "publish" | "unpublish",
    input: {
      scope: KnowledgeScope;
      sourceId: string;
      idempotencyKey: string;
    },
  ): Promise<Record<string, unknown>> {
    const { scope } = input;
    const params: unknown[] = [input.sourceId];
    const spaceClause =
      scope.portal === "workspace"
        ? `and knowledge_space_id = (select id from public.knowledge_spaces
             where owner_scope = 'institution' and institution_id = $2)`
        : "";
    if (scope.portal === "workspace") params.push(scope.institutionId);
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_sources
        where id = $1 and is_active ${spaceClause}`,
      params,
    );
    if (!rows[0]) throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
    const [source] = await this.dataSource.query<Array<{ edit_version: number }>>(
      `select edit_version from public.knowledge_sources where id = $1`,
      [input.sourceId],
    );
    const fn =
      action === "publish"
        ? "public.request_knowledge_publication"
        : "public.request_knowledge_unpublication";
    try {
      const result = await this.dataSource.query<Array<{ result: Record<string, unknown> | null }>>(
        `select ${fn}($1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6, $7::uuid) as result`,
        [
          scope.actorId,
          scope.portal,
          scope.institutionId,
          scope.institutionSlug,
          input.sourceId,
          requiredValue(source).edit_version,
          input.idempotencyKey,
        ],
      );
      return result.at(0)?.result ?? { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("IDEMPOTENCY_CONFLICT")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT");
      }
      if (message.includes("ALREADY_SERVING")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_ALREADY_SERVING");
      }
      if (message.includes("IN_PROGRESS")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_IN_PROGRESS");
      }
      if (message.includes("NOT_FOUND")) {
        throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
      }
      throw error;
    }
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

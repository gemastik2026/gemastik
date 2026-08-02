import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import {
  knowledgeMarkdownBytes,
  MAX_KNOWLEDGE_MARKDOWN_BYTES,
  normalizeKnowledgeMarkdown,
  sourceIdSchema,
} from "./schema";

export const KNOWLEDGE_SNAPSHOT_BUCKET = "knowledge-files";

function snapshotError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

export type KnowledgeSnapshot = {
  revisionId: string;
  bucket: typeof KNOWLEDGE_SNAPSHOT_BUCKET;
  path: string;
  checksum: string;
  bytes: Uint8Array;
};

export function knowledgeRevisionSnapshotPath(input: {
  institutionId: string;
  sourceId: string;
  revisionId: string;
  checksum: string;
}): string {
  const institutionId = sourceIdSchema.parse(input.institutionId);
  const sourceId = sourceIdSchema.parse(input.sourceId);
  const revisionId = sourceIdSchema.parse(input.revisionId);
  if (!/^[0-9a-f]{64}$/.test(input.checksum)) throw snapshotError("SNAPSHOT_CHECKSUM_INVALID");
  return [institutionId, sourceId, "revisions", revisionId, input.checksum + ".md"].join("/");
}

export function createKnowledgeSnapshot(input: {
  institutionId: string;
  sourceId: string;
  revisionId: string;
  markdown: string;
}): KnowledgeSnapshot {
  const bytes = knowledgeMarkdownBytes(input.markdown);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  return {
    revisionId: input.revisionId,
    bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
    path: knowledgeRevisionSnapshotPath({ ...input, checksum }),
    checksum,
    bytes,
  };
}

export type DownloadVerifiedSnapshotInput = {
  bucket: string;
  path: string;
  expectedChecksum: string;
  institutionId?: string;
  sourceId?: string;
};

export async function downloadVerifiedKnowledgeSnapshot(
  input: DownloadVerifiedSnapshotInput,
): Promise<string> {
  if (input.bucket !== KNOWLEDGE_SNAPSHOT_BUCKET) {
    throw snapshotError("SNAPSHOT_BUCKET_INVALID");
  }
  if (input.institutionId) {
    const institutionId = sourceIdSchema.parse(input.institutionId);
    if (!input.path.startsWith(`${institutionId}/`)) {
      throw snapshotError("SNAPSHOT_PATH_INVALID");
    }
  }
  if (input.sourceId) {
    const sourceId = sourceIdSchema.parse(input.sourceId);
    const institutionId = input.institutionId ? sourceIdSchema.parse(input.institutionId) : "";
    if (!input.path.startsWith(`${institutionId}/${sourceId}/`)) {
      throw snapshotError("SNAPSHOT_PATH_INVALID");
    }
  }
  if (!/^[0-9a-f]{64}$/.test(input.expectedChecksum)) {
    throw snapshotError("SNAPSHOT_CHECKSUM_INVALID");
  }

  const supabase = createAdminSupabase();
  const { data, error } = await supabase.storage.from(input.bucket).download(input.path);
  if (error || !data) throw snapshotError("SNAPSHOT_DOWNLOAD_FAILED");

  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.byteLength > 20 * 1024 * 1024) {
    throw snapshotError("SNAPSHOT_TOO_LARGE");
  }
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== input.expectedChecksum) {
    throw snapshotError("SNAPSHOT_CHECKSUM_MISMATCH");
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw snapshotError("SNAPSHOT_UTF8_INVALID");
  }
  return normalizeKnowledgeMarkdown(text);
}

export type LegacySourceRow = {
  id: string;
  institutionId: string;
  kind: "file" | "text" | "url" | "web";
  title: string;
  content_text: string | null;
};

export type LegacyApprovedDraftRow = {
  institutionId: string;
  revisionId: string | null;
  finalMarkdownPath: string | null;
  version: number;
  createdAt: string;
};

export type LegacyWebPromotionRow = {
  institutionId: string;
  promotedRevisionId: string | null;
  normalizedStorageKey: string | null;
  createdAt: string;
};

export type LegacyRevisionRow = {
  institutionId: string;
  id: string;
  revisionNumber: number;
  titleSnapshot: string | null;
  storageBucket: string | null;
  storagePath: string | null;
  createdAt: string;
};

export type LegacyResolverPorts = {
  listApprovedDrafts(input: { institutionId: string; sourceId: string }): Promise<LegacyApprovedDraftRow[]>;
  listPromotedWebRevisions(input: { institutionId: string; sourceId: string }): Promise<LegacyWebPromotionRow[]>;
  listRevisions(input: { institutionId: string; sourceId: string }): Promise<LegacyRevisionRow[]>;
};

export type UnavailableSnapshotReason =
  | "NO_APPROVED_FILE_RESULT"
  | "EMPTY_TEXT"
  | "NO_PROMOTED_WEB_RESULT"
  | "NO_STORED_URL_RESULT";

export type LegacySnapshotResolution =
  | {
      state: "stored";
      sourceBucket: "knowledge-files" | "web-scrape-files" | null;
      sourcePath: string | null;
      markdown: string | null;
      revisionId: string;
      title: string;
    }
  | {
      state: "content_unavailable";
      reason: UnavailableSnapshotReason;
    };

function unavailableReasonFor(kind: LegacySourceRow["kind"]): UnavailableSnapshotReason {
  switch (kind) {
    case "file":
      return "NO_APPROVED_FILE_RESULT";
    case "text":
      return "EMPTY_TEXT";
    case "web":
      return "NO_PROMOTED_WEB_RESULT";
    case "url":
      return "NO_STORED_URL_RESULT";
  }
}

function byHighestThenLatest<T>(rows: T[], numberKey: (row: T) => number, timeKey: (row: T) => string): T | undefined {
  return [...rows].sort((a, b) => (numberKey(b) - numberKey(a)) || timeKey(b).localeCompare(timeKey(a)))[0];
}

function highestRevisionId(rows: LegacyRevisionRow[], institutionId: string): string | null {
  return byHighestThenLatest(
    rows.filter((row) => row.institutionId === institutionId),
    (row) => row.revisionNumber,
    (row) => row.createdAt,
  )?.id ?? null;
}

function freshRevisionId(): string {
  return crypto.randomUUID();
}

export function createLegacyResolverPorts(supabase: SupabaseClient<Database>): LegacyResolverPorts {
  return {
    async listApprovedDrafts({ institutionId, sourceId }) {
      const { data, error } = await supabase
        .from("knowledge_parse_drafts")
        .select("institution_id, revision_id, final_markdown_path, version, created_at")
        .eq("institution_id", institutionId)
        .eq("source_id", sourceId)
        .eq("review_status", "approved");
      if (error) throw error;
      return (data ?? []).map((draft) => ({
        institutionId: draft.institution_id,
        revisionId: draft.revision_id,
        finalMarkdownPath: draft.final_markdown_path,
        version: draft.version,
        createdAt: draft.created_at,
      }));
    },
    async listPromotedWebRevisions({ institutionId, sourceId }) {
      const { data: items, error: itemsError } = await supabase
        .from("web_scrape_items")
        .select("id")
        .eq("institution_id", institutionId)
        .eq("knowledge_source_id", sourceId);
      if (itemsError) throw itemsError;
      const itemIds = (items ?? []).map((item) => item.id);
      if (itemIds.length === 0) return [];
      const { data, error } = await supabase
        .from("web_scrape_item_revisions")
        .select("institution_id, promoted_revision_id, normalized_storage_key, created_at")
        .eq("institution_id", institutionId)
        .in("item_id", itemIds)
        .eq("state", "kept");
      if (error) throw error;
      return (data ?? []).map((revision) => ({
        institutionId: revision.institution_id,
        promotedRevisionId: revision.promoted_revision_id,
        normalizedStorageKey: revision.normalized_storage_key,
        createdAt: revision.created_at,
      }));
    },
    async listRevisions({ institutionId, sourceId }) {
      const { data, error } = await supabase
        .from("knowledge_source_revisions")
        .select("id, institution_id, revision_number, title_snapshot, content_storage_bucket, content_storage_path, created_at")
        .eq("institution_id", institutionId)
        .eq("source_id", sourceId);
      if (error) throw error;
      return (data ?? []).map((revision) => ({
        institutionId: revision.institution_id,
        id: revision.id,
        revisionNumber: revision.revision_number,
        titleSnapshot: revision.title_snapshot,
        storageBucket: revision.content_storage_bucket,
        storagePath: revision.content_storage_path,
        createdAt: revision.created_at,
      }));
    },
  };
}

export async function resolveLegacyKnowledgeSnapshot(
  input: { institutionId: string; sourceId: string; source: LegacySourceRow },
  ports: LegacyResolverPorts = createLegacyResolverPorts(createAdminSupabase()),
): Promise<LegacySnapshotResolution> {
  const { institutionId, sourceId, source } = input;
  if (source.institutionId !== institutionId) {
    return { state: "content_unavailable", reason: unavailableReasonFor(source.kind) };
  }

  switch (source.kind) {
    case "file": {
      const drafts = await ports.listApprovedDrafts({ institutionId, sourceId });
      const pick = byHighestThenLatest(
        drafts.filter((draft) => draft.institutionId === institutionId && draft.finalMarkdownPath !== null),
        (draft) => draft.version,
        (draft) => draft.createdAt,
      );
      if (!pick) return { state: "content_unavailable", reason: "NO_APPROVED_FILE_RESULT" };
      return {
        state: "stored",
        sourceBucket: "knowledge-files",
        sourcePath: pick.finalMarkdownPath,
        markdown: null,
        revisionId: pick.revisionId ?? freshRevisionId(),
        title: source.title,
      };
    }
    case "text": {
      if (source.content_text === null || source.content_text.trim().length === 0) {
        return { state: "content_unavailable", reason: "EMPTY_TEXT" };
      }
      const revisions = await ports.listRevisions({ institutionId, sourceId });
      return {
        state: "stored",
        sourceBucket: null,
        sourcePath: null,
        markdown: normalizeKnowledgeMarkdown(source.content_text),
        revisionId: highestRevisionId(revisions, institutionId) ?? freshRevisionId(),
        title: source.title,
      };
    }
    case "web": {
      const webRows = await ports.listPromotedWebRevisions({ institutionId, sourceId });
      const pick = byHighestThenLatest(
        webRows.filter((row) => row.institutionId === institutionId && row.normalizedStorageKey !== null),
        () => 0,
        (row) => row.createdAt,
      );
      if (!pick) return { state: "content_unavailable", reason: "NO_PROMOTED_WEB_RESULT" };
      const revisions = await ports.listRevisions({ institutionId, sourceId });
      return {
        state: "stored",
        sourceBucket: "web-scrape-files",
        sourcePath: pick.normalizedStorageKey,
        markdown: null,
        revisionId: pick.promotedRevisionId ?? highestRevisionId(revisions, institutionId) ?? freshRevisionId(),
        title: source.title,
      };
    }
    case "url": {
      const revisions = await ports.listRevisions({ institutionId, sourceId });
      const complete = byHighestThenLatest(
        revisions.filter(
          (revision) =>
            revision.institutionId === institutionId &&
            revision.titleSnapshot !== null &&
            revision.storageBucket !== null &&
            revision.storagePath !== null,
        ),
        (revision) => revision.revisionNumber,
        (revision) => revision.createdAt,
      );
      if (!complete) return { state: "content_unavailable", reason: "NO_STORED_URL_RESULT" };
      return {
        state: "stored",
        sourceBucket: "knowledge-files",
        sourcePath: complete.storagePath,
        markdown: null,
        revisionId: complete.id,
        title: complete.titleSnapshot as string,
      };
    }
  }
}

export type BackfillMode = "inventory" | "apply" | "verify";

export type BackfillOptions = {
  mode: BackfillMode;
  institutionId?: string;
  batchSize: number;
  afterSourceId?: string;
};

export type BackfillSummary = {
  total: number;
  stored: number;
  contentUnavailable: number;
  createdObjects: number;
  conflicts: number;
  failed: number;
};

export type KnowledgeSnapshotBackfillPorts = {
  listSources(input: {
    institutionId?: string;
    after?: { institutionId: string; sourceId: string } | null;
    batchSize: number;
  }): Promise<LegacySourceRow[]>;
  resolve(input: {
    institutionId: string;
    sourceId: string;
    source: LegacySourceRow;
  }): Promise<LegacySnapshotResolution>;
  download(input: { bucket: string; path: string }): Promise<Uint8Array | null>;
  upload(input: {
    bucket: string;
    path: string;
    bytes: Uint8Array;
    contentType: "text/markdown";
    upsert: false;
  }): Promise<void>;
  backfill(input: {
    institutionId: string;
    sourceId: string;
    revisionId: string;
    title: string;
    bucket: string;
    path: string;
    checksum: string;
  }): Promise<boolean>;
  finalize(input: { institutionId: string; sourceId: string }): Promise<void>;
  record(input: {
    institutionId: string;
    sourceId: string;
    revisionId: string | null;
    code: string;
  }): Promise<void> | void;
};

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function codeOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "BACKFILL_FAILED";
}

function canonicalSnapshotBytes(
  download: KnowledgeSnapshotBackfillPorts["download"],
  resolution: Extract<LegacySnapshotResolution, { state: "stored" }>,
): Promise<Uint8Array> {
  return Promise.resolve().then(async () => {
    let raw: Uint8Array;
    if (resolution.markdown !== null) {
      raw = new TextEncoder().encode(normalizeKnowledgeMarkdown(resolution.markdown));
    } else if (resolution.sourceBucket === null || resolution.sourcePath === null) {
      throw snapshotError("SNAPSHOT_SOURCE_MISSING");
    } else {
      const blob = await download({ bucket: resolution.sourceBucket, path: resolution.sourcePath });
      if (!blob) throw snapshotError("SNAPSHOT_DOWNLOAD_FAILED");
      raw = blob;
    }
    if (raw.byteLength > MAX_KNOWLEDGE_MARKDOWN_BYTES) throw snapshotError("SNAPSHOT_TOO_LARGE");
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      throw snapshotError("SNAPSHOT_UTF8_INVALID");
    }
    const normalized = normalizeKnowledgeMarkdown(text);
    if (normalized.trim().length === 0) throw snapshotError("SNAPSHOT_EMPTY_CONTENT");
    return new TextEncoder().encode(normalized);
  });
}

function readFlag(argv: string[], name: string): string | undefined {
  const prefix = `${name}=`;
  const found = argv.find((argument) => argument.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

export function parseBackfillOptions(argv: string[]): BackfillOptions {
  const mode = argv[0] as BackfillMode;
  if (!["inventory", "apply", "verify"].includes(mode)) {
    throw new Error("Usage: backfill:knowledge-snapshots <inventory|apply|verify>");
  }
  return {
    mode,
    institutionId: readFlag(argv, "--institution-id"),
    batchSize: Number(readFlag(argv, "--batch-size") ?? "100"),
    afterSourceId: readFlag(argv, "--after-source-id"),
  };
}

export function createKnowledgeSnapshotBackfillPorts(
  supabase?: SupabaseClient<Database>,
): KnowledgeSnapshotBackfillPorts {
  const client = supabase ?? createAdminSupabase();
  const resolverPorts = createLegacyResolverPorts(client);
  return {
    async listSources({ institutionId, after, batchSize }) {
      let query = client
        .from("knowledge_sources")
        .select("id, institution_id, kind, title, content_text")
        .order("institution_id", { ascending: true })
        .order("id", { ascending: true })
        .limit(batchSize);
      if (institutionId) query = query.eq("institution_id", institutionId);
      if (after) {
        if (after.institutionId && !institutionId) {
          query = query.or(
            `institution_id.gt.${after.institutionId},and(institution_id.eq.${after.institutionId},id.gt.${after.sourceId})`,
          );
        } else {
          query = query.gt("id", after.sourceId);
        }
      }
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []).map((source) => ({
        id: source.id,
        institutionId: source.institution_id,
        kind: source.kind,
        title: source.title,
        content_text: source.content_text,
      }));
    },
    async resolve(input) {
      return resolveLegacyKnowledgeSnapshot(input, resolverPorts);
    },
    async download({ bucket, path }) {
      const { data, error } = await client.storage.from(bucket).download(path);
      if (error || !data) return null;
      return new Uint8Array(await data.arrayBuffer());
    },
    async upload({ bucket, path, bytes, contentType, upsert }) {
      const { error } = await client.storage.from(bucket).upload(path, bytes, { contentType, upsert });
      if (!error) return;
      if (typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "23505") {
        throw snapshotError("SNAPSHOT_OBJECT_EXISTS");
      }
      throw snapshotError("SNAPSHOT_UPLOAD_FAILED");
    },
    async backfill(input) {
      const { data, error } = await client.rpc("backfill_knowledge_revision_snapshot", {
        target_institution_id: input.institutionId,
        source_id: input.sourceId,
        revision_id: input.revisionId,
        title_snapshot: input.title,
        content_storage_bucket: input.bucket,
        content_storage_path: input.path,
        content_checksum: input.checksum,
      });
      if (error) {
        const message = typeof error === "object" && error !== null && "message" in error
          ? String((error as { message?: unknown }).message)
          : "";
        if (message.includes("SNAPSHOT_CHECKSUM_CONFLICT")) throw snapshotError("SNAPSHOT_CHECKSUM_CONFLICT");
        throw snapshotError("BACKFILL_RPC_FAILED");
      }
      return data === true;
    },
    async finalize({ institutionId, sourceId }) {
      const { error } = await client.rpc("finalize_knowledge_snapshot_backfill", {
        target_institution_id: institutionId,
        source_id: sourceId,
      });
      if (error) throw snapshotError("FINALIZE_RPC_FAILED");
    },
    record(input) {
      process.stdout.write(JSON.stringify(input) + "\n");
    },
  };
}

export async function runKnowledgeSnapshotBackfill(
  options: BackfillOptions,
  ports: KnowledgeSnapshotBackfillPorts,
): Promise<BackfillSummary> {
  const summary: BackfillSummary = {
    total: 0,
    stored: 0,
    contentUnavailable: 0,
    createdObjects: 0,
    conflicts: 0,
    failed: 0,
  };

  async function safeRecord(
    source: LegacySourceRow,
    revisionId: string | null,
    code: string,
  ): Promise<void> {
    try {
      await ports.record({
        institutionId: source.institutionId,
        sourceId: source.id,
        revisionId,
        code,
      });
    } catch {
      // A record sink must never break the backfill run.
    }
  }

  async function ensureDestinationObject(
    source: LegacySourceRow,
    revisionId: string,
    path: string,
    bytes: Uint8Array,
  ): Promise<boolean> {
    const existing = await ports.download({ bucket: KNOWLEDGE_SNAPSHOT_BUCKET, path });
    if (existing) {
      if (bytesEqual(existing, bytes)) return false;
      throw snapshotError("SNAPSHOT_OBJECT_CONFLICT");
    }
    try {
      await ports.upload({
        bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
        path,
        bytes,
        contentType: "text/markdown",
        upsert: false,
      });
      return true;
    } catch (error) {
      if (codeOf(error) === "SNAPSHOT_OBJECT_EXISTS") {
        const raced = await ports.download({ bucket: KNOWLEDGE_SNAPSHOT_BUCKET, path });
        if (raced && bytesEqual(raced, bytes)) return false;
        throw snapshotError("SNAPSHOT_OBJECT_CONFLICT");
      }
      throw error;
    }
  }

  async function verifyDestination(
    source: LegacySourceRow,
    path: string,
    bytes: Uint8Array,
  ): Promise<void> {
    if (!path.startsWith(`${source.institutionId}/`)) throw snapshotError("SNAPSHOT_PATH_INVALID");
    const stored = await ports.download({ bucket: KNOWLEDGE_SNAPSHOT_BUCKET, path });
    if (!stored) throw snapshotError("SNAPSHOT_OBJECT_MISSING");
    if (!bytesEqual(stored, bytes)) throw snapshotError("SNAPSHOT_CHECKSUM_MISMATCH");
  }

  async function processSource(source: LegacySourceRow): Promise<void> {
    let revisionId: string | null = null;
    try {
      const resolution = await ports.resolve({
        institutionId: source.institutionId,
        sourceId: source.id,
        source,
      });
      if (resolution.state === "content_unavailable") {
        summary.contentUnavailable += 1;
        await safeRecord(source, null, resolution.reason);
        return;
      }
      summary.stored += 1;
      if (options.mode === "inventory") return;

      revisionId = resolution.revisionId;
      const bytes = await canonicalSnapshotBytes(ports.download, resolution);
      const checksum = sha256(bytes);
      const path = knowledgeRevisionSnapshotPath({
        institutionId: source.institutionId,
        sourceId: source.id,
        revisionId: resolution.revisionId,
        checksum,
      });

      if (options.mode === "verify") {
        await verifyDestination(source, path, bytes);
        await safeRecord(source, resolution.revisionId, "OK");
        return;
      }

      const created = await ensureDestinationObject(source, resolution.revisionId, path, bytes);
      const applied = await ports.backfill({
        institutionId: source.institutionId,
        sourceId: source.id,
        revisionId: resolution.revisionId,
        title: resolution.title,
        bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
        path,
        checksum,
      });
      await ports.finalize({ institutionId: source.institutionId, sourceId: source.id });
      if (created) summary.createdObjects += 1;
      if (!applied) await safeRecord(source, resolution.revisionId, "REUSED");
    } catch (error) {
      const code = codeOf(error);
      if (
        code === "SNAPSHOT_CHECKSUM_CONFLICT"
        || code === "SNAPSHOT_OBJECT_CONFLICT"
        || code === "SNAPSHOT_CHECKSUM_MISMATCH"
        || code === "SNAPSHOT_OBJECT_MISSING"
        || code === "SNAPSHOT_PATH_INVALID"
      ) {
        summary.conflicts += 1;
      } else {
        summary.failed += 1;
      }
      await safeRecord(source, revisionId, code);
    }
  }

  let cursor: { institutionId: string; sourceId: string } | undefined;
  if (options.afterSourceId) {
    cursor = { institutionId: options.institutionId ?? "", sourceId: options.afterSourceId };
  }
  while (true) {
    const page = await ports.listSources({
      institutionId: options.institutionId,
      after: cursor,
      batchSize: options.batchSize,
    });
    if (page.length === 0) break;
    for (const source of page) {
      summary.total += 1;
      await processSource(source);
    }
    if (page.length < options.batchSize) break;
    cursor = { institutionId: page[page.length - 1].institutionId, sourceId: page[page.length - 1].id };
  }

  return summary;
}

import "server-only";
import { assertKnowledgeAdminAccess } from "./access";
import { sourceIdSchema } from "./schema";
import { downloadVerifiedKnowledgeSnapshot, KNOWLEDGE_SNAPSHOT_BUCKET } from "./snapshots";
import type {
  KnowledgeJobStatus,
  KnowledgeJobSummary,
  KnowledgeProcessingSnapshot,
  KnowledgeProcessingStatus,
  KnowledgeRevisionSummary,
  KnowledgeSourceDetail,
} from "./types";

type RevisionRow = {
  id: string;
  revision_number: number;
  status: string;
  created_at: string;
  superseded_at: string | null;
  content_storage_bucket: string | null;
  content_storage_path: string | null;
  content_checksum: string | null;
};

type JobRow = {
  id: string;
  status: string;
  progress: number;
  error: unknown;
  created_at: string;
};

function toRevisionSummary(row: RevisionRow): KnowledgeRevisionSummary {
  return {
    id: row.id,
    revisionNumber: row.revision_number,
    status: row.status as KnowledgeProcessingStatus,
    createdAt: row.created_at,
    supersededAt: row.superseded_at,
  };
}

function safeJobError(value: unknown): { code: string; message: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const error = value as { code?: unknown };
  return typeof error.code === "string"
    ? { code: error.code.slice(0, 80), message: "Pemrosesan Knowledge gagal." }
    : null;
}

function toJobSummary(row: JobRow): KnowledgeJobSummary {
  return {
    id: row.id,
    status: row.status as KnowledgeJobStatus,
    progress: row.progress,
    error: safeJobError(row.error),
  };
}

type LoadedStatus = {
  id: string;
  title: string;
  kind: KnowledgeSourceDetail["kind"];
  status: KnowledgeProcessingStatus;
  updatedAt: string;
  mimeType: string | null;
  byteSize: number | null;
  sourceUrl: string | null;
  isActive: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  editVersion: number;
  latestRevisionId: string | null;
  activeRevisionId: string | null;
  latestRevision: KnowledgeRevisionSummary | null;
  activeRevision: KnowledgeRevisionSummary | null;
  latestJob: KnowledgeJobSummary | null;
  reviewAvailable: boolean;
};

const revisionSelect =
  "id,revision_number,status,created_at,superseded_at,content_storage_bucket,content_storage_path,content_checksum";

async function loadStatus(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
}): Promise<{ loaded: LoadedStatus; latestRevisionRow: RevisionRow | null }> {
  const institutionId = sourceIdSchema.parse(input.institutionId);
  const sourceId = sourceIdSchema.parse(input.sourceId);
  const { supabase } = await assertKnowledgeAdminAccess({
    actorId: input.actorId,
    institutionId,
    sourceId,
  });

  const { data: sourceRow, error: sourceError } = await supabase
    .from("knowledge_sources")
    .select(
      "id,title,kind,status,updated_at,mime_type,byte_size,source_url,is_active,last_error,edit_version,latest_revision_id,active_revision_id",
    )
    .eq("id", sourceId)
    .eq("institution_id", institutionId)
    .maybeSingle();
  if (sourceError || !sourceRow) {
    throw new Error("Sumber tidak ditemukan di instansi ini.");
  }

  const latestPromise = sourceRow.latest_revision_id
    ? supabase
        .from("knowledge_source_revisions")
        .select(revisionSelect)
        .eq("institution_id", institutionId)
        .eq("source_id", sourceId)
        .eq("id", sourceRow.latest_revision_id)
        .maybeSingle()
    : Promise.resolve({ data: null, error: null });
  const activePromise = sourceRow.active_revision_id
    ? supabase
        .from("knowledge_source_revisions")
        .select(revisionSelect)
        .eq("institution_id", institutionId)
        .eq("source_id", sourceId)
        .eq("id", sourceRow.active_revision_id)
        .maybeSingle()
    : Promise.resolve({ data: null, error: null });
  const latestJobPromise = sourceRow.latest_revision_id
    ? supabase
        .from("knowledge_jobs")
        .select("id,status,progress,error,created_at")
        .eq("institution_id", institutionId)
        .eq("source_id", sourceId)
        .eq("revision_id", sourceRow.latest_revision_id)
        .eq("operation", "index_revision")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    : Promise.resolve({ data: null, error: null });
  const reviewPromise = supabase
    .from("knowledge_parse_drafts")
    .select("id,review_status")
    .eq("institution_id", institutionId)
    .eq("source_id", sourceId)
    .in("review_status", ["parsing", "awaiting_review", "rejected", "approved", "parse_failed"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const [latestResult, activeResult, latestJobResult, reviewResult] = await Promise.all([
    latestPromise,
    activePromise,
    latestJobPromise,
    reviewPromise,
  ]);
  if (latestResult.error || activeResult.error || latestJobResult.error || reviewResult.error) {
    throw new Error("Status sumber tidak dapat dimuat.");
  }

  const failure =
    sourceRow.last_error && typeof sourceRow.last_error === "object" && !Array.isArray(sourceRow.last_error)
      ? (sourceRow.last_error as { code?: unknown; message?: unknown })
      : {};

  return {
    latestRevisionRow: (latestResult.data as RevisionRow | null) ?? null,
    loaded: {
      id: sourceRow.id,
      title: sourceRow.title,
      kind: sourceRow.kind as KnowledgeSourceDetail["kind"],
      status: sourceRow.status as KnowledgeProcessingStatus,
      updatedAt: sourceRow.updated_at,
      mimeType: sourceRow.mime_type,
      byteSize: sourceRow.byte_size,
      sourceUrl: sourceRow.source_url,
      isActive: sourceRow.is_active,
      errorCode: typeof failure.code === "string" ? failure.code : null,
      errorMessage: typeof failure.message === "string" ? failure.message : null,
      editVersion: sourceRow.edit_version,
      latestRevisionId: sourceRow.latest_revision_id,
      activeRevisionId: sourceRow.active_revision_id,
      latestRevision: (latestResult.data as RevisionRow | null)
        ? toRevisionSummary(latestResult.data as RevisionRow)
        : null,
      activeRevision: (activeResult.data as RevisionRow | null)
        ? toRevisionSummary(activeResult.data as RevisionRow)
        : null,
      latestJob: (latestJobResult.data as JobRow | null)
        ? toJobSummary(latestJobResult.data as JobRow)
        : null,
      reviewAvailable: Boolean(reviewResult.data),
    },
  };
}

export async function getKnowledgeSourceDetail(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
}): Promise<KnowledgeSourceDetail> {
  const institutionId = sourceIdSchema.parse(input.institutionId);
  const sourceId = sourceIdSchema.parse(input.sourceId);
  const { loaded, latestRevisionRow } = await loadStatus(input);

  let contentState: "available" | "content_unavailable" = "content_unavailable";
  let markdown: string | null = null;
  if (
    latestRevisionRow &&
    latestRevisionRow.content_storage_path &&
    latestRevisionRow.content_checksum
  ) {
    try {
      markdown = await downloadVerifiedKnowledgeSnapshot({
        bucket: latestRevisionRow.content_storage_bucket ?? KNOWLEDGE_SNAPSHOT_BUCKET,
        path: latestRevisionRow.content_storage_path,
        expectedChecksum: latestRevisionRow.content_checksum,
        institutionId,
        sourceId,
      });
      contentState = "available";
    } catch {
      contentState = "content_unavailable";
      markdown = null;
    }
  }

  if (contentState === "available" && markdown !== null) {
    return { ...loaded, contentState: "available", markdown };
  }
  return { ...loaded, contentState: "content_unavailable", markdown: null };
}

export async function getKnowledgeProcessingSnapshot(input: {
  actorId: string;
  institutionId: string;
  sourceId: string;
}): Promise<KnowledgeProcessingSnapshot> {
  const { loaded } = await loadStatus(input);
  return {
    sourceStatus: loaded.status,
    updatedAt: loaded.updatedAt,
    editVersion: loaded.editVersion,
    latestRevisionId: loaded.latestRevisionId,
    activeRevisionId: loaded.activeRevisionId,
    latestRevision: loaded.latestRevision,
    activeRevision: loaded.activeRevision,
    latestJob: loaded.latestJob,
  };
}

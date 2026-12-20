export type KnowledgeSourceKind = "file" | "text" | "url" | "web";

export type KnowledgeRouteDescriptor = {
  portal: "platform" | "workspace";
  basePath: string;
  apiBasePath: string;
  contextInstitutionSlug: string | null;
};

export type KnowledgePublicationState = "unpublished" | "published";
export type KnowledgePublicationAction = "publish" | "unpublish";
export type KnowledgeProcessingStatus =
  | "uploaded"
  | "parsing"
  | "awaiting_review"
  | "rejected"
  | "approved"
  | "indexing"
  | "ready"
  | "parse_failed"
  | "index_failed"
  | "pending"
  | "processing"
  | "failed"
  | "superseded";

export type KnowledgeSourceListItem = {
  id: string;
  title: string;
  kind: KnowledgeSourceKind;
  status: KnowledgeProcessingStatus;
  updatedAt: string;
};

export type KnowledgeJobStatus =
  "pending" | "processing" | "ready" | "completed" | "failed" | "superseded";

export type KnowledgeContentState = "available" | "content_unavailable";

export type KnowledgeRevisionSummary = {
  id: string;
  revisionNumber: number;
  status: KnowledgeProcessingStatus;
  createdAt: string;
  supersededAt: string | null;
};

export type KnowledgeJobSummary = {
  id: string;
  status: KnowledgeJobStatus;
  progress: number;
  error: { code: string; message: string } | null;
};

export type KnowledgeProcessingSnapshot = {
  sourceStatus: KnowledgeProcessingStatus;
  updatedAt: string;
  editVersion: number;
  latestRevisionId: string | null;
  activeRevisionId: string | null;
  latestRevision: KnowledgeRevisionSummary | null;
  activeRevision: KnowledgeRevisionSummary | null;
  latestJob: KnowledgeJobSummary | null;
};

type KnowledgeSourceDetailBase = KnowledgeSourceListItem & {
  mimeType: string | null;
  byteSize: number | null;
  sourceUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  isActive: boolean;
  editVersion: number;
  latestRevisionId: string | null;
  activeRevisionId: string | null;
  latestRevision: KnowledgeRevisionSummary | null;
  activeRevision: KnowledgeRevisionSummary | null;
  latestJob: KnowledgeJobSummary | null;
  reviewAvailable: boolean;
};

export type KnowledgeSourceDetail = KnowledgeSourceDetailBase &
  (
    | { contentState: "available"; markdown: string; scrapingConfigName?: string | undefined }
    | {
        contentState: "content_unavailable";
        markdown: null;
        scrapingConfigName?: string | undefined;
      }
  );

export type KnowledgeSaveSuccess = {
  revisionId: string;
  editVersion: number;
  jobId: string;
  status: "indexing";
};

export type KnowledgeSaveResult =
  | KnowledgeSaveSuccess
  | {
      error: {
        code: "VERSION_CONFLICT" | "VALIDATION" | "STORAGE" | "UNAVAILABLE";
        message: string;
        currentEditVersion?: number | undefined;
      };
    };

export type KnowledgeItemListItem = {
  id: string;
  title: string;
  kind: KnowledgeSourceKind;
  publicationState: KnowledgePublicationState;
  pendingAction: KnowledgePublicationAction | null;
  indexedRevisionId: string;
  activeRevisionId: string | null;
  updatedAt: string;
};

export type KnowledgeItemDetailView = Omit<KnowledgeItemListItem, "indexedRevisionId"> & {
  title: string;
  status: KnowledgeProcessingStatus;
  mimeType: string | null;
  byteSize: number | null;
  sourceUrl: string | null;
  isActive: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  editVersion: number;
  latestRevisionId: string | null;
  indexedRevisionId: string | null;
  checksum: string | null;
  indexedAt: string | null;
  sourceJob: { id: string; href: string } | null;
  sourceResultId: string | null;
  canonicalUrl: string | null;
  finalUrl: string | null;
  preview: { mediaType: "text/markdown" | "text/plain"; text: string };
  availableAction: KnowledgePublicationAction | null;
  publicationFailure: { code: string; summary: string } | null;
  reviewAvailable: boolean;
  reviewStatus: KnowledgeReviewStatus | null;
  reviewError: { code: string; message: string } | null;
};

export type KnowledgeIntakeListItem = {
  id: string;
  title: string;
  kind: "file" | "text" | "url";
  processingState: string;
  detailHref: string;
  reviewHref: string | null;
  updatedAt: string;
};

export type KnowledgeBatchResult = {
  batchId: string;
  files: Array<{ name: string; sourceId?: string | undefined; error?: string | undefined }>;
};

export type KnowledgeBatchDetail = {
  batchId: string;
  aggregateStatus: string;
  fileCount: number;
  totalBytes: number;
  files: Array<{
    sourceId: string;
    title: string;
    sourceStatus: string;
    reviewStatus: string | null;
    progress: number | null;
    error: string | null;
  }>;
};

export type KnowledgeReviewStatus =
  "parsing" | "awaiting_review" | "rejected" | "approved" | "parse_failed";

export type KnowledgeReviewDetail = {
  sourceId: string;
  draftId: string;
  title: string;
  mediaType: string;
  reviewStatus: KnowledgeReviewStatus;
  sourceStatus: string;
  version: number;
  markdown: string | null;
  originalPreviewUrl: string;
  parserVersion: string | null;
  pipelineVersion: string | null;
  statistics: Record<string, number> | null;
  warnings: string[];
  error: { code: string; message: string } | null;
  approvedAt: string | null;
  finalChecksum: string | null;
  sourceChecksum: string | null;
  indexedRevisionId?: string | null | undefined;
  activeRevisionId?: string | null | undefined;
};

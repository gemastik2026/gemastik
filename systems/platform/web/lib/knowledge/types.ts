export type KnowledgeSourceKind = "file" | "text" | "url" | "web";
export type KnowledgePublicationState = "unpublished" | "published";
export type KnowledgePublicationAction = "publish" | "unpublish";
export type KnowledgeProcessingStatus =
  | "uploaded" | "parsing" | "awaiting_review" | "rejected" | "approved"
  | "indexing" | "ready" | "parse_failed" | "index_failed"
  | "pending" | "processing" | "failed";

export type KnowledgeSourceListItem = {
  id: string;
  title: string;
  kind: KnowledgeSourceKind;
  status: KnowledgeProcessingStatus;
  updatedAt: string;
};

export type KnowledgeSourceDetail = KnowledgeSourceListItem & {
  mimeType: string | null;
  byteSize: number | null;
  sourceUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  isActive: boolean;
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

export type KnowledgeItemDetailView = KnowledgeItemListItem & {
  checksum: string;
  indexedAt: string;
  sourceJob: { id: string; href: string } | null;
  sourceResultId: string | null;
  canonicalUrl: string | null;
  finalUrl: string | null;
  preview: { mediaType: "text/markdown" | "text/plain"; text: string };
  availableAction: KnowledgePublicationAction;
  publicationFailure: { code: string; summary: string } | null;
};

export type KnowledgeIntakeListItem = {
  id: string;
  title: string;
  kind: "file" | "text" | "url";
  processingState: string;
  reviewHref: string | null;
  updatedAt: string;
};

export type KnowledgeBatchResult = {
  batchId: string;
  files: Array<{ name: string; sourceId?: string; error?: string }>;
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

export type KnowledgeReviewStatus = "parsing" | "awaiting_review" | "rejected" | "approved" | "parse_failed";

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
  indexedRevisionId?: string | null;
  activeRevisionId?: string | null;
};

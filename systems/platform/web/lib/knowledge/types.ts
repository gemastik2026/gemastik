export type KnowledgeSourceKind = "file" | "text" | "url" | "web";
export type KnowledgeProcessingStatus = "pending" | "processing" | "ready" | "failed";

export type KnowledgeSourceListItem = {
  id: string;
  title: string;
  kind: KnowledgeSourceKind;
  status: KnowledgeProcessingStatus;
  revisionNumber: number;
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

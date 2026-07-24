export type ScrapeOperation = "scrape" | "batch_scrape" | "map" | "crawl";
export type ScrapeConfigState = "active" | "paused" | "disabled";
export type ScrapeRunTrigger = "manual" | "schedule" | "map_selection" | "rescrape";
export type ScrapeRunTerminalState =
  | "completed" | "completed_with_errors" | "failed" | "cancelled";
export type CandidateState =
  | "discovered" | "fetching" | "processing" | "ready_for_review"
  | "kept" | "discarded" | "failed" | "retrying" | "expired";
export type BulkAction = "keep" | "discard" | "reprocess" | "retry";
export type AssetType = "pdf" | "png" | "jpeg" | "webp" | "docx" | "xlsx" | "pptx";

export type ScrapeConfigInput = {
  name: string;
  targetAgentId: string;
  operation: ScrapeOperation;
  seedUrls: string[];
  allowedDomains: string[];
  includePaths: string[];
  excludePaths: string[];
  maxPages: number | null;
  maxDepth: number | null;
  maxItems: number | null;
  maxDocumentBytes: number;
  oldestContentDate: string | null;
  assetTypes: AssetType[];
  noiseSelectors: string[];
  candidateRetentionDays: number;
  scheduleCron: string | null;
  timezone: string;
  authenticationMode: "public";
};

export type CandidateArtifact = {
  originalStorageKey: string;
  normalizedStorageKey: string | null;
  derivativeStorageKey: string | null;
  mediaType: string;
  rawChecksum: string;
  normalizedChecksum: string;
  byteSize: number;
};

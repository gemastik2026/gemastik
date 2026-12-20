import type { ResourceOwnerSummary } from "@/lib/resources/management-context";

export type ScrapeJobOperation = "scrape" | "crawl" | "map";
export type ScrapeJobState =
  | "queued"
  | "scraping"
  | "needs_review"
  | "failed"
  | "cancelled"
  | "retrying"
  | "indexing"
  | "purging"
  | "completed";
export type ScrapeResultKind = "content" | "discovery";
export type ScrapeResultState =
  | "discovered"
  | "processing"
  | "needs_review"
  | "failed"
  | "retrying"
  | "indexing"
  | "indexed"
  | "rejected";
export type ScrapeJobAction =
  "cancel" | "review" | "fail" | "retry" | "delete" | "open_knowledge_items";
export type ScrapeJobCounts = {
  discovered: number;
  acquired: number;
  failed: number;
  needsReview: number;
  indexing: number;
  indexed: number;
  rejected: number;
};

export type ScrapeAttemptState =
  "queued" | "scraping" | "retrying" | "failed" | "cancelled" | "completed";
export type ResultArtifactKind =
  "preview" | "markdown" | "html" | "raw_html" | "screenshot" | "json";
export type SafeFailure = { code: string; summary: string };
export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
  page?: number | undefined;
  pageSize?: number | undefined;
  totalItems?: number | undefined;
  totalPages?: number | undefined;
};
export type KnowledgeItemLink = {
  sourceId: string;
  title: string;
  href: string;
  publicationState: "unpublished" | "published";
};
export type ScrapeJobAttemptSummary = {
  id: string;
  attempt: number;
  state: ScrapeAttemptState;
  counts: ScrapeJobCounts;
  failure: SafeFailure | null;
  startedAt: string | null;
  completedAt: string | null;
};
export type ScrapeResultSummary = {
  id: string;
  kind: ScrapeResultKind;
  state: ScrapeResultState;
  canonicalUrl: string;
  finalUrl: string | null;
  title: string | null;
  description: string | null;
  mediaType: string | null;
  byteSize: number | null;
  normalizedChecksum: string | null;
  availableArtifacts: ResultArtifactKind[];
  retryable: boolean;
  failure: SafeFailure | null;
  knowledgeItem: KnowledgeItemLink | null;
  createdAt: string;
  updatedAt: string;
};
export type ScrapeResultDetail = ScrapeResultSummary & {
  markdownExcerpt: string | null;
  links: string[];
  images: string[];
  attributes: Array<Record<string, string>>;
  metadata: Record<string, string | number | boolean | null>;
};
export type ScrapeJobSummary = {
  id: string;
  operation: ScrapeJobOperation;
  sourceUrl: string;
  state: ScrapeJobState;
  counts: ScrapeJobCounts;
  attemptCount: number;
  allowedActions: ScrapeJobAction[];
  failure: SafeFailure | null;
  optionsPurgedAt: string | null;
  owner: ResourceOwnerSummary;
  createdAt: string;
  updatedAt: string;
};
export type ScrapeJobDetailView = ScrapeJobSummary & {
  attempts: ScrapeJobAttemptSummary[];
  attemptsPage?: CursorPage<ScrapeJobAttemptSummary> | undefined;
  results: CursorPage<ScrapeResultSummary>;
  resultsPage?: CursorPage<ScrapeResultSummary> | undefined;
  discoveries?: CursorPage<ScrapeResultSummary> | undefined;
  discoveriesPage?: CursorPage<ScrapeResultSummary> | undefined;
  allDiscoveries?: ScrapeResultSummary[] | undefined;
  knowledgeLinks: KnowledgeItemLink[];
  knowledgeLinksPage?: CursorPage<KnowledgeItemLink> | undefined;
  reviewedAt: string | null;
  terminalAt: string | null;
};

export type ScrapeOperation = "scrape" | "batch_scrape" | "map" | "crawl";
export type ScrapeConfigState = "active" | "paused" | "disabled";
export type ScrapeRunTrigger = "manual" | "schedule" | "map_selection" | "rescrape";
export type BulkAction = "keep" | "discard" | "reprocess" | "retry";
export type CandidateState =
  | "discovered"
  | "fetching"
  | "processing"
  | "ready_for_review"
  | "kept"
  | "discarded"
  | "failed"
  | "retrying"
  | "expired";

export type CandidateArtifact = {
  originalStorageKey: string;
  normalizedStorageKey: string | null;
  derivativeStorageKey: string | null;
  mediaType: string;
  rawChecksum: string;
  normalizedChecksum: string;
  byteSize: number;
};

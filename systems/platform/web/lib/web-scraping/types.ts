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

import type { z } from "zod";
import type {
  scrapeConfigCreateSchema,
  scrapeConfigInputSchema,
} from "./schema";

export type ScrapeConfigInput = z.infer<typeof scrapeConfigInputSchema>;
export type ScrapeConfigCreateInput = z.infer<typeof scrapeConfigCreateSchema>;

export type CandidateArtifact = {
  originalStorageKey: string;
  normalizedStorageKey: string | null;
  derivativeStorageKey: string | null;
  mediaType: string;
  rawChecksum: string;
  normalizedChecksum: string;
  byteSize: number;
};

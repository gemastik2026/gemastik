import { z } from "zod";
import type { ResultArtifactKind, ScrapeJobOperation, ScrapeJobState } from "./job-types";

export const SCRAPE_JOB_POLICY = {
  waitMs: { min: 0, max: 10_000 },
  timeoutMs: { min: 1_000, max: 30_000 },
  selectors: { maxItems: 50, maxLength: 120 },
  attributes: { maxItems: 20 },
  paths: { maxItems: 100 },
  depth: { min: 0, max: 10 },
  crawlLimit: { min: 1, max: 1_000 },
  mapLimit: { min: 1, max: 5_000 },
  allowedSubdomains: { maxItems: 20 },
  reviewBatch: { maxItems: 100 },
} as const;

export const DEFAULT_SCRAPE_OPTIONS = {
  additionalFormats: [],
  onlyMainContent: true,
  includeSelectors: [],
  excludeSelectors: [],
  waitMs: 0,
  timeoutMs: 30_000,
  mobile: false,
  blockAds: true,
  // Retained only so old persisted job options remain readable. The worker
  // never forwards this legacy flag to Firecrawl; document assets go to MinerU.
  parsePdf: false,
  attributes: [],
} as const;

export const DEFAULT_CRAWL_OPTIONS = {
  includePaths: [],
  excludePaths: [],
  maxPathDepth: 2,
  maxDiscoveryDepth: 2,
  limit: 100,
  sitemap: "include",
  ignoreQueryParameters: false,
  allowedSubdomains: [],
  autoPublish: true,
  scrape: DEFAULT_SCRAPE_OPTIONS,
} as const;

export const DEFAULT_MAP_OPTIONS = {
  search: "",
  sitemap: "include",
  includeSubdomains: false,
  limit: 5_000,
  timeoutMs: 30_000,
} as const;

export const scrapeAdditionalFormatSchema = z.enum([
  "html",
  "rawHtml",
  "links",
  "images",
  "screenshot",
  "fullPageScreenshot",
  "attributes",
  "metadata",
]);

const publicHttpUrlSchema = z
  .url()
  .max(4_096)
  .superRefine((value, ctx) => {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) {
      ctx.addIssue({ code: "custom", message: "Only HTTP(S) URLs are allowed." });
    }
    if (url.username || url.password || url.port) {
      ctx.addIssue({ code: "custom", message: "Credentials and custom ports are not allowed." });
    }
  });
const selectorSchema = z.string().trim().min(1).max(120);
const pathPatternSchema = z.string().trim().min(1).max(500).regex(/^\//);
const hostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/,
  );
const sitemapModeSchema = z.enum(["include", "skip", "only"]);
const attributeSchema = z
  .object({
    selector: selectorSchema,
    attribute: z.string().trim().min(1).max(100),
  })
  .strict();

const scrapeOptionsSchema = z
  .object({
    additionalFormats: z.array(scrapeAdditionalFormatSchema).max(8),
    onlyMainContent: z.boolean(),
    includeSelectors: z.array(selectorSchema).max(SCRAPE_JOB_POLICY.selectors.maxItems),
    excludeSelectors: z.array(selectorSchema).max(SCRAPE_JOB_POLICY.selectors.maxItems),
    waitMs: z.number().int().min(SCRAPE_JOB_POLICY.waitMs.min).max(SCRAPE_JOB_POLICY.waitMs.max),
    timeoutMs: z
      .number()
      .int()
      .min(SCRAPE_JOB_POLICY.timeoutMs.min)
      .max(SCRAPE_JOB_POLICY.timeoutMs.max),
    mobile: z.boolean(),
    blockAds: z.boolean(),
    parsePdf: z.boolean(),
    attributes: z.array(attributeSchema).max(SCRAPE_JOB_POLICY.attributes.maxItems),
  })
  .strict()
  .superRefine((value, ctx) => {
    const formats = new Set(value.additionalFormats);
    if (formats.has("screenshot") && formats.has("fullPageScreenshot")) {
      ctx.addIssue({
        code: "custom",
        path: ["additionalFormats"],
        message: "Choose one screenshot mode.",
      });
    }
    if (value.attributes.length > 0 && !formats.has("attributes")) {
      ctx.addIssue({
        code: "custom",
        path: ["attributes"],
        message: "Enable the attributes format.",
      });
    }
  });

const crawlOptionsSchema = z
  .object({
    includePaths: z.array(pathPatternSchema).max(SCRAPE_JOB_POLICY.paths.maxItems),
    excludePaths: z.array(pathPatternSchema).max(SCRAPE_JOB_POLICY.paths.maxItems),
    maxPathDepth: z
      .number()
      .int()
      .min(SCRAPE_JOB_POLICY.depth.min)
      .max(SCRAPE_JOB_POLICY.depth.max),
    maxDiscoveryDepth: z
      .number()
      .int()
      .min(SCRAPE_JOB_POLICY.depth.min)
      .max(SCRAPE_JOB_POLICY.depth.max),
    limit: z
      .number()
      .int()
      .min(SCRAPE_JOB_POLICY.crawlLimit.min)
      .max(SCRAPE_JOB_POLICY.crawlLimit.max),
    sitemap: sitemapModeSchema,
    ignoreQueryParameters: z.boolean(),
    allowedSubdomains: z.array(hostnameSchema).max(SCRAPE_JOB_POLICY.allowedSubdomains.maxItems),
    autoPublish: z.boolean().default(true),
    scrape: scrapeOptionsSchema,
  })
  .strict();

const mapOptionsSchema = z
  .object({
    search: z.string().trim().max(200),
    sitemap: sitemapModeSchema,
    includeSubdomains: z.boolean(),
    limit: z.number().int().min(SCRAPE_JOB_POLICY.mapLimit.min).max(SCRAPE_JOB_POLICY.mapLimit.max),
    timeoutMs: z
      .number()
      .int()
      .min(SCRAPE_JOB_POLICY.timeoutMs.min)
      .max(SCRAPE_JOB_POLICY.timeoutMs.max),
  })
  .strict();

export const scrapeJobCreateSchema = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("scrape"),
      sourceUrl: publicHttpUrlSchema,
      options: scrapeOptionsSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal("crawl"),
      sourceUrl: publicHttpUrlSchema,
      options: crawlOptionsSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal("map"),
      sourceUrl: publicHttpUrlSchema,
      options: mapOptionsSchema,
    })
    .strict(),
]);

export type ScrapeJobRequest = z.infer<typeof scrapeJobCreateSchema>;
export type ScrapeJobRequestOptions = ScrapeJobRequest["options"];
export type ScrapeOptions = Extract<ScrapeJobRequest, { operation: "scrape" }>["options"];
export type CrawlOptions = Extract<ScrapeJobRequest, { operation: "crawl" }>["options"];
export type MapOptions = Extract<ScrapeJobRequest, { operation: "map" }>["options"];

export type ScrapeJobListQuery = {
  operation: ScrapeJobOperation | null;
  state: ScrapeJobState | null;
  search: string | null;
  cursor: string | null;
  page?: number;
  pageSize?: number;
  mode?: "cursor" | "numbered";
  limit: number;
};

export type ScrapeJobDetailQuery = {
  cursor: string | null;
  resultId: string | null;
  artifact: ResultArtifactKind | null;
  download: boolean;
  resultsPage?: number;
  discoveriesPage?: number;
  attemptsPage?: number;
  knowledgeLinksPage?: number;
};

const scrapeJobOperationSchema = z.enum(["scrape", "crawl", "map"]);
const scrapeJobStateSchema = z.enum([
  "queued",
  "scraping",
  "needs_review",
  "failed",
  "cancelled",
  "retrying",
  "indexing",
  "purging",
  "completed",
]);
const resultArtifactKindSchema = z.enum([
  "preview",
  "markdown",
  "html",
  "raw_html",
  "screenshot",
  "json",
]);
export const scrapeJobListQuerySchema = z
  .object({
    operation: scrapeJobOperationSchema.nullable().default(null),
    state: scrapeJobStateSchema.nullable().default(null),
    search: z.string().trim().max(200).nullable().default(null),
    cursor: z.string().max(512).nullable().default(null),
    page: z.coerce.number().int().min(1).optional(),
    pageSize: z.coerce.number().int().min(1).max(100).optional(),
    mode: z.enum(["cursor", "numbered"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
export const scrapeJobDetailQuerySchema = z
  .object({
    cursor: z.string().max(512).nullable().default(null),
    resultId: z.uuid().nullable().default(null),
    artifact: resultArtifactKindSchema.nullable().default(null),
    download: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.resultId === null) !== (value.artifact === null)) {
      ctx.addIssue({ code: "custom", message: "resultId and artifact are required together." });
    }
  });

export const reviewScrapeResultsSchema = z
  .object({
    decisions: z
      .array(
        z
          .object({
            resultId: z.uuid(),
            decision: z.enum(["approve", "reject"]),
            checksum: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(SCRAPE_JOB_POLICY.reviewBatch.maxItems),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (new Set(value.decisions.map(({ resultId }) => resultId)).size !== value.decisions.length) {
      ctx.addIssue({ code: "custom", path: ["decisions"], message: "Result IDs must be unique." });
    }
  });
export const mapSelectionSchema = z
  .object({
    resultIds: z.array(z.uuid()).min(1).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (new Set(value.resultIds).size !== value.resultIds.length) {
      ctx.addIssue({ code: "custom", path: ["resultIds"], message: "Result IDs must be unique." });
    }
  });
export const idempotencyKeySchema = z.uuid();

export function parseScrapeJobRequest(value: unknown): ScrapeJobRequest {
  return scrapeJobCreateSchema.parse(value);
}

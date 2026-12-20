import { z } from "zod";

export type FirecrawlScrapeInput = {
  url: string;
  formats: Array<
    "markdown" | "html" | "rawHtml" | "links" | "images" | "screenshot" | "attributes"
  >;
  screenshot: "none" | "viewport" | "fullPage";
  attributes: Array<{ selector: string; attribute: string }>;
  onlyMainContent: boolean;
  includeTags: string[];
  excludeTags: string[];
  waitFor: number;
  timeout: number;
  mobile: boolean;
  blockAds: boolean;
};

export type FirecrawlCrawlInput = {
  url: string;
  includePaths: string[];
  excludePaths: string[];
  maxPathDepth: number;
  maxDiscoveryDepth: number;
  limit: number;
  sitemap: "include" | "skip" | "only";
  ignoreQueryParameters: boolean;
  allowedSubdomains: string[];
  scrape: FirecrawlScrapeInput;
};

export type FirecrawlMapInput = {
  url: string;
  search: string;
  sitemap: "include" | "skip" | "only";
  includeSubdomains: boolean;
  limit: number;
  timeout: number;
};

export type FirecrawlDocument = {
  sourceUrl: string;
  finalUrl: string;
  title: string | null;
  publicationDate: string | null;
  markdown: string;
  html: string | null;
  rawHtml: string | null;
  links: string[];
  images: string[];
  screenshot: string | null;
  attributes: Array<Record<string, string>>;
  metadata: Record<string, unknown>;
};

export type FirecrawlDiscovery = {
  url: string;
  title: string | null;
  description: string | null;
};

export type FirecrawlJobPage = {
  status: "scraping" | "completed" | "failed" | "cancelled";
  documents: FirecrawlDocument[];
  failures: Array<{ url: string; code: string; retryable: boolean }>;
  nextCursor: string | null;
  total?: number | null | undefined;
  completed?: number | null | undefined;
};

const firecrawlMetadataSchema = z
  .object({
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    sourceURL: z.string().optional(),
    url: z.string().optional(),
    canonicalURL: z.string().nullable().optional(),
    statusCode: z.number().optional(),
    contentType: z.string().nullable().optional(),
    language: z.string().nullable().optional(),
    publishedTime: z.string().nullable().optional(),
    modifiedTime: z.string().nullable().optional(),
  })
  .loose();

const firecrawlScrapeDataSchema = z
  .object({
    markdown: z.string(),
    html: z.string().nullable().optional(),
    rawHtml: z.string().nullable().optional(),
    links: z.array(z.string()).optional(),
    images: z.array(z.string()).optional(),
    screenshot: z.string().nullable().optional(),
    attributes: z.array(z.record(z.string(), z.string())).optional(),
    metadata: firecrawlMetadataSchema,
  })
  .strict();

export const firecrawlScrapeResponseSchema = z
  .object({
    success: z.literal(true),
    data: firecrawlScrapeDataSchema,
    creditsUsed: z.number().optional(),
    expiresAt: z.string().nullable().optional(),
  })
  .strict();

export const firecrawlMapResponseSchema = z
  .object({
    success: z.literal(true),
    id: z.string().optional(),
    links: z.array(
      z.object({
        url: z.string(),
        title: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
      }),
    ),
    warning: z.string().optional(),
    creditsUsed: z.number().optional(),
    expiresAt: z.string().nullable().optional(),
  })
  .strict();

export const firecrawlJobStartResponseSchema = z
  .object({
    success: z.literal(true),
    id: z.string(),
    url: z.string(),
    creditsUsed: z.number().optional(),
    expiresAt: z.string().nullable().optional(),
  })
  .strict();

export const firecrawlJobPageResponseSchema = z
  .object({
    success: z.literal(true),
    data: z.array(firecrawlScrapeDataSchema),
    status: z.enum(["scraping", "completed", "failed", "cancelled"]),
    total: z.number().int().nonnegative().nullable().optional(),
    completed: z.number().int().nonnegative().nullable().optional(),
    next: z.string().nullable().optional(),
    createdAt: z.string().optional(),
    duration: z.number().nonnegative().optional(),
    failures: z
      .array(
        z.object({
          url: z.string(),
          code: z.string(),
          retryable: z.boolean(),
        }),
      )
      .optional(),
    creditsUsed: z.number().optional(),
    expiresAt: z.string().nullable().optional(),
  })
  .strict();

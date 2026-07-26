import { z } from "zod";

export const firecrawlScrapeResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    markdown: z.string(),
    html: z.string(),
    links: z.array(z.string()).optional(),
    metadata: z.object({
      title: z.string().nullable().optional(),
      sourceURL: z.string(),
      url: z.string(),
      statusCode: z.number(),
      language: z.string().optional(),
    }).passthrough(),
  }),
});

export const firecrawlMapResponseSchema = z.object({
  success: z.literal(true),
  links: z.array(z.object({
    url: z.string(),
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
  })),
});

export const firecrawlJobStartResponseSchema = z.object({
  success: z.literal(true),
  id: z.string(),
  url: z.string(),
});

export const firecrawlJobPageResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(z.object({
    markdown: z.string(),
    html: z.string(),
    metadata: z.object({
      title: z.string().nullable().optional(),
      sourceURL: z.string(),
      url: z.string(),
      statusCode: z.number(),
    }).passthrough(),
  })),
  status: z.enum(["scraping", "completed", "failed", "cancelled"]),
  total: z.number().int().nonnegative().optional(),
  completed: z.number().int().nonnegative().optional(),
  next: z.string().nullable(),
  failures: z.array(z.object({
    url: z.string(),
    code: z.string(),
    retryable: z.boolean(),
  })).optional(),
});

export type FirecrawlDocument = {
  sourceUrl: string;
  finalUrl: string;
  title: string | null;
  publicationDate: string | null;
  markdown: string;
  html: string;
  links: string[];
  metadata: Record<string, unknown>;
};

export type FirecrawlDiscovery = {
  url: string;
  title: string | null;
  description: string | null;
};

export type FirecrawlJobPage = {
  status: "scraping" | "completed" | "failed" | "cancelled";
  total: number | null;
  completed: number | null;
  documents: FirecrawlDocument[];
  failures: Array<{ url: string; code: string; retryable: boolean }>;
  nextCursor: string | null;
};

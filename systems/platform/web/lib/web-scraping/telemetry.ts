import { z } from "zod";

const eventSchema = z.object({
  event: z.string().regex(/^web_scrape\.[a-z_]+$/),
  correlationId: z.string().uuid(),
  durationMs: z.number().int().nonnegative().optional(),
  queueDepth: z.number().int().nonnegative().optional(),
  discovered: z.number().int().nonnegative().optional(),
  allowed: z.number().int().nonnegative().optional(),
  rejected: z.number().int().nonnegative().optional(),
  fetched: z.number().int().nonnegative().optional(),
  processed: z.number().int().nonnegative().optional(),
  unchanged: z.number().int().nonnegative().optional(),
  failed: z.number().int().nonnegative().optional(),
  bytes: z.number().int().nonnegative().optional(),
  retryCount: z.number().int().nonnegative().optional(),
  candidateAgeSeconds: z.number().int().nonnegative().optional(),
  dependency: z.enum(["firecrawl", "playwright", "office_converter", "mineru", "lightrag"]).optional(),
  status: z.enum(["healthy", "unhealthy", "completed", "completed_with_errors"]).optional(),
}).strict();

export function safeScrapeEvent(input: unknown) {
  const result = eventSchema.safeParse(input);
  if (!result.success) throw new Error("UNSAFE_TELEMETRY_FIELD");
  return result.data;
}

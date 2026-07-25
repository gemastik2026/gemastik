import { z } from "zod";

export const scrapeOperationSchema = z.enum(["scrape", "batch_scrape", "map", "crawl"]);
export const bulkActionSchema = z.enum(["keep", "discard", "reprocess", "retry"]);
const httpUrl = z.url().refine((value) => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:")
      && !url.username && !url.password;
  } catch {
    return false;
  }
}, "URL must be public HTTP(S) without credentials");
const domain = z.string().trim().toLowerCase()
  .regex(/^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const pathPattern = z.string().trim().regex(/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*$/);
const safeSelector = z.string().trim().max(120)
  .regex(/^(?:[a-z][a-z0-9-]*|[.#][a-zA-Z_][\w-]*)(?:\s+(?:[a-z][a-z0-9-]*|[.#][a-zA-Z_][\w-]*))*$/);

const scrapeConfigFields = {
  name: z.string().trim().min(2).max(200),
  operation: scrapeOperationSchema,
  seedUrls: z.array(httpUrl).min(1).max(100),
  allowedDomains: z.array(domain).min(1).max(100),
  includePaths: z.array(pathPattern).max(100),
  excludePaths: z.array(pathPattern).max(100),
  maxPages: z.number().int().min(1).max(1000).nullable(),
  maxDepth: z.number().int().min(1).max(10).nullable(),
  maxItems: z.number().int().min(1).max(5000).nullable(),
  maxDocumentBytes: z.number().int().min(1).max(104_857_600),
  oldestContentDate: z.iso.date().nullable(),
  assetTypes: z.array(z.enum(["pdf", "png", "jpeg", "webp", "docx", "xlsx", "pptx"])),
  noiseSelectors: z.array(safeSelector).max(50),
  candidateRetentionDays: z.number().int().min(1).max(365).default(30),
  scheduleCron: z.string().trim().min(9).max(100).nullable(),
  timezone: z.string().trim().min(1).max(100),
  authenticationMode: z.literal("public"),
};

type SharedScrapeConfig = z.infer<z.ZodObject<typeof scrapeConfigFields>>;

function validateOperation(
  value: SharedScrapeConfig,
  context: z.RefinementCtx,
) {
  if (
    (value.operation === "map" || value.operation === "crawl")
    && value.maxPages === null
    && value.maxDepth === null
    && value.maxItems === null
    && value.oldestContentDate === null
  ) {
    context.addIssue({
      code: "custom",
      path: ["maxPages"],
      message: "A collection bound is required.",
    });
  }
  if (value.operation !== "batch_scrape" && value.seedUrls.length !== 1) {
    context.addIssue({
      code: "custom",
      path: ["seedUrls"],
      message: "Only batch scrape accepts multiple explicit URLs.",
    });
  }
}

export const scrapeConfigInputSchema = z
  .object(scrapeConfigFields)
  .strict()
  .superRefine(validateOperation);

export const scrapeConfigCreateSchema = z
  .object({ ...scrapeConfigFields, targetAgentId: z.uuid() })
  .strict()
  .superRefine(validateOperation);

import { scrapeConfigInputSchema } from "./schema";
import type { ScrapeConfigInput, ScrapeOperation } from "./types";

export type WizardStep = 0 | 1 | 2 | 3;
export type ScrapeWizardErrors = Partial<
  Record<keyof ScrapeConfigInput, string[]>
>;

export const SCRAPE_OPERATION_UI: Record<
  ScrapeOperation,
  { label: string; description: string }
> = {
  scrape: {
    label: "Scrape",
    description: "Fetch one explicit public page and its selected assets.",
  },
  batch_scrape: {
    label: "Batch Scrape",
    description: "Fetch one or more explicit public URLs without discovery.",
  },
  map: {
    label: "Map",
    description: "Discover bounded URLs without downloading document assets.",
  },
  crawl: {
    label: "Crawl",
    description: "Discover and fetch bounded public content, optionally on a schedule.",
  },
};

const STEP_FIELDS: Record<WizardStep, ReadonlySet<keyof ScrapeConfigInput>> = {
  0: new Set(["name", "operation", "seedUrls"]),
  1: new Set([
    "allowedDomains",
    "includePaths",
    "excludePaths",
    "authenticationMode",
  ]),
  2: new Set([
    "maxPages",
    "maxDepth",
    "maxItems",
    "maxDocumentBytes",
    "oldestContentDate",
    "assetTypes",
    "noiseSelectors",
    "candidateRetentionDays",
    "scheduleCron",
    "timezone",
  ]),
  3: new Set([
    "name", "operation", "seedUrls", "allowedDomains", "includePaths",
    "excludePaths", "maxPages", "maxDepth", "maxItems",
    "maxDocumentBytes", "oldestContentDate", "assetTypes",
    "noiseSelectors", "candidateRetentionDays", "scheduleCron",
    "timezone", "authenticationMode",
  ]),
};

export function createDefaultScrapeConfig(): ScrapeConfigInput {
  return {
    name: "",
    operation: "scrape",
    seedUrls: [],
    allowedDomains: [],
    includePaths: [],
    excludePaths: [],
    maxPages: null,
    maxDepth: null,
    maxItems: null,
    maxDocumentBytes: 10_485_760,
    oldestContentDate: null,
    assetTypes: ["pdf"],
    noiseSelectors: [],
    candidateRetentionDays: 30,
    scheduleCron: null,
    timezone: "Asia/Jakarta",
    authenticationMode: "public",
  };
}

export function normalizeScrapeOperation(
  input: ScrapeConfigInput,
  operation: ScrapeOperation,
): ScrapeConfigInput {
  return {
    ...input,
    operation,
    seedUrls: operation === "batch_scrape"
      ? input.seedUrls
      : input.seedUrls.slice(0, 1),
    assetTypes: operation === "map" ? [] : input.assetTypes,
    scheduleCron: operation === "crawl" ? input.scheduleCron : null,
  };
}

export function validateScrapeWizardStep(
  input: ScrapeConfigInput,
  step: WizardStep,
): ScrapeWizardErrors {
  const parsed = scrapeConfigInputSchema.safeParse(input);
  if (parsed.success) return {};
  const allowed = STEP_FIELDS[step];
  const errors: ScrapeWizardErrors = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (typeof field !== "string" || !allowed.has(field as keyof ScrapeConfigInput)) {
      continue;
    }
    const key = field as keyof ScrapeConfigInput;
    errors[key] = [...(errors[key] ?? []), issue.message];
  }
  return errors;
}

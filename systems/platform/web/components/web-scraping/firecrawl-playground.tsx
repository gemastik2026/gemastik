"use client";

import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ScrapeJobDetailView } from "@/lib/web-scraping/job-types";
import { scrapeJobDetailViewSchema } from "@/lib/web-scraping/job-schemas";
import {
  DEFAULT_CRAWL_OPTIONS,
  DEFAULT_MAP_OPTIONS,
  DEFAULT_SCRAPE_OPTIONS,
  SCRAPE_JOB_POLICY,
} from "@/lib/web-scraping/job-schema";
import type { ScrapeJobRequest, ScrapeOptions } from "@/lib/web-scraping/job-schema";
import { CrawlRequestForm } from "./crawl-request-form";
import type { CrawlRequestDraft } from "./crawl-request-form";
import { MapRequestForm } from "./map-request-form";
import type { MapRequestDraft } from "./map-request-form";
import { PlaygroundResponse, readSafeApiError } from "./playground-response";
import type { PlaygroundResponseState, SafeApiError } from "./playground-response";
import { ScrapeRequestForm } from "./scrape-request-form";
import type { ScrapeRequestDraft } from "./scrape-request-form";
import { useScrapeJobPolling } from "./use-scrape-job-polling";
import {
  PlatformOwnerSelect,
  type PlatformOwnerOption,
} from "@/components/admin/platform-owner-select";
import type { PlatformOwnerRequest } from "@/lib/resources/owner-target";
import { t } from "@/lib/i18n";

export type { SafeApiError } from "./playground-response";

type Operation = "scrape" | "crawl" | "map";

type Drafts = {
  scrape: ScrapeRequestDraft;
  crawl: CrawlRequestDraft;
  map: MapRequestDraft;
};

function makeScrapeOptions(): ScrapeOptions {
  return {
    additionalFormats: [...DEFAULT_SCRAPE_OPTIONS.additionalFormats],
    onlyMainContent: DEFAULT_SCRAPE_OPTIONS.onlyMainContent,
    includeSelectors: [...DEFAULT_SCRAPE_OPTIONS.includeSelectors],
    excludeSelectors: [...DEFAULT_SCRAPE_OPTIONS.excludeSelectors],
    waitMs: DEFAULT_SCRAPE_OPTIONS.waitMs,
    timeoutMs: DEFAULT_SCRAPE_OPTIONS.timeoutMs,
    mobile: DEFAULT_SCRAPE_OPTIONS.mobile,
    blockAds: DEFAULT_SCRAPE_OPTIONS.blockAds,
    parsePdf: DEFAULT_SCRAPE_OPTIONS.parsePdf,
    attributes: [],
  };
}

function makeDrafts(): Drafts {
  return {
    scrape: {
      operation: "scrape",
      sourceUrl: "",
      options: makeScrapeOptions(),
    },
    crawl: {
      operation: "crawl",
      sourceUrl: "",
      options: {
        includePaths: [...DEFAULT_CRAWL_OPTIONS.includePaths],
        excludePaths: [...DEFAULT_CRAWL_OPTIONS.excludePaths],
        maxPathDepth: DEFAULT_CRAWL_OPTIONS.maxPathDepth,
        maxDiscoveryDepth: DEFAULT_CRAWL_OPTIONS.maxDiscoveryDepth,
        limit: DEFAULT_CRAWL_OPTIONS.limit,
        sitemap: DEFAULT_CRAWL_OPTIONS.sitemap,
        ignoreQueryParameters: DEFAULT_CRAWL_OPTIONS.ignoreQueryParameters,
        allowedSubdomains: [...DEFAULT_CRAWL_OPTIONS.allowedSubdomains],
        autoPublish: DEFAULT_CRAWL_OPTIONS.autoPublish,
        scrape: makeScrapeOptions(),
      },
    },
    map: {
      operation: "map",
      sourceUrl: "",
      options: {
        search: DEFAULT_MAP_OPTIONS.search,
        sitemap: DEFAULT_MAP_OPTIONS.sitemap,
        includeSubdomains: DEFAULT_MAP_OPTIONS.includeSubdomains,
        limit: DEFAULT_MAP_OPTIONS.limit,
        timeoutMs: DEFAULT_MAP_OPTIONS.timeoutMs,
      },
    },
  };
}

function validateUrl(value: string): string[] {
  const errors: string[] = [];
  if (!value.trim()) {
    errors.push("A public URL is required.");
    return errors;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    errors.push("Enter a valid URL.");
    return errors;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    errors.push("Only HTTP(S) URLs are allowed.");
  }
  if (url.username || url.password || url.port) {
    errors.push("Credentials and custom ports are not allowed.");
  }
  return errors;
}

function validateSelectors(selectors: readonly string[]): string[] {
  const errors: string[] = [];
  if (selectors.length > SCRAPE_JOB_POLICY.selectors.maxItems) {
    errors.push(`At most ${String(SCRAPE_JOB_POLICY.selectors.maxItems)} selectors are allowed.`);
  }
  if (selectors.some((selector) => selector.length > SCRAPE_JOB_POLICY.selectors.maxLength)) {
    errors.push(
      `Each selector is at most ${String(SCRAPE_JOB_POLICY.selectors.maxLength)} characters.`,
    );
  }
  return errors;
}

function validatePaths(paths: readonly string[]): string[] {
  const errors: string[] = [];
  if (paths.length > SCRAPE_JOB_POLICY.paths.maxItems) {
    errors.push(`At most ${String(SCRAPE_JOB_POLICY.paths.maxItems)} paths are allowed.`);
  }
  for (const path of paths) {
    if (!path.startsWith("/")) {
      errors.push("Each path must start with /.");
      break;
    }
    if (path.length > 500) {
      errors.push("Each path is at most 500 characters.");
      break;
    }
  }
  return errors;
}

function validateSubdomains(subdomains: readonly string[]): string[] {
  const errors: string[] = [];
  if (subdomains.length > SCRAPE_JOB_POLICY.allowedSubdomains.maxItems) {
    errors.push(
      `At most ${String(SCRAPE_JOB_POLICY.allowedSubdomains.maxItems)} subdomains are allowed.`,
    );
  }
  return errors;
}

function validateScrapeOptions(options: ScrapeOptions): Record<string, string[]> {
  const fieldErrors: Record<string, string[]> = {};
  const formatErrors: string[] = [];
  const attributeErrors: string[] = [];
  if (
    options.additionalFormats.includes("screenshot") &&
    options.additionalFormats.includes("fullPageScreenshot")
  ) {
    formatErrors.push("Choose one screenshot mode.");
  }
  if (options.attributes.length > 0 && !options.additionalFormats.includes("attributes")) {
    attributeErrors.push("Enable the attributes format.");
  }
  if (options.additionalFormats.length > 8) {
    formatErrors.push("Choose at most 8 additional formats.");
  }
  if (
    !Number.isInteger(options.waitMs) ||
    options.waitMs < SCRAPE_JOB_POLICY.waitMs.min ||
    options.waitMs > SCRAPE_JOB_POLICY.waitMs.max
  ) {
    fieldErrors["waitMs"] = [
      `Wait must be between ${String(SCRAPE_JOB_POLICY.waitMs.min)} and ${String(SCRAPE_JOB_POLICY.waitMs.max)} ms.`,
    ];
  }
  if (
    !Number.isInteger(options.timeoutMs) ||
    options.timeoutMs < SCRAPE_JOB_POLICY.timeoutMs.min ||
    options.timeoutMs > SCRAPE_JOB_POLICY.timeoutMs.max
  ) {
    fieldErrors["timeoutMs"] = [
      `Timeout must be between ${String(SCRAPE_JOB_POLICY.timeoutMs.min)} and ${String(SCRAPE_JOB_POLICY.timeoutMs.max)} ms.`,
    ];
  }
  const includeErrors = validateSelectors(options.includeSelectors);
  if (includeErrors.length > 0) fieldErrors["includeSelectors"] = includeErrors;
  const excludeErrors = validateSelectors(options.excludeSelectors);
  if (excludeErrors.length > 0) fieldErrors["excludeSelectors"] = excludeErrors;
  if (options.attributes.length > SCRAPE_JOB_POLICY.attributes.maxItems) {
    attributeErrors.push(
      `At most ${String(SCRAPE_JOB_POLICY.attributes.maxItems)} attributes are allowed.`,
    );
  }
  if (formatErrors.length > 0) fieldErrors["additionalFormats"] = formatErrors;
  if (attributeErrors.length > 0) fieldErrors["attributes"] = attributeErrors;
  return fieldErrors;
}

function withOptionsPrefix(fieldErrors: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(fieldErrors).map(([key, messages]) => [`options.${key}`, messages]),
  );
}

function validateRequest(draft: ScrapeJobRequest): Record<string, string[]> {
  const fieldErrors: Record<string, string[]> = {};
  const urlErrors = validateUrl(draft.sourceUrl);
  if (urlErrors.length > 0) fieldErrors["sourceUrl"] = urlErrors;

  if (draft.operation === "scrape") {
    return {
      ...fieldErrors,
      ...withOptionsPrefix(validateScrapeOptions(draft.options)),
    };
  }
  if (draft.operation === "crawl") {
    const options = draft.options;
    if (
      !Number.isInteger(options.maxPathDepth) ||
      options.maxPathDepth < SCRAPE_JOB_POLICY.depth.min ||
      options.maxPathDepth > SCRAPE_JOB_POLICY.depth.max
    ) {
      fieldErrors["options.maxPathDepth"] = [
        `Path depth must be between ${String(SCRAPE_JOB_POLICY.depth.min)} and ${String(SCRAPE_JOB_POLICY.depth.max)}.`,
      ];
    }
    if (
      !Number.isInteger(options.maxDiscoveryDepth) ||
      options.maxDiscoveryDepth < SCRAPE_JOB_POLICY.depth.min ||
      options.maxDiscoveryDepth > SCRAPE_JOB_POLICY.depth.max
    ) {
      fieldErrors["options.maxDiscoveryDepth"] = [
        `Discovery depth must be between ${String(SCRAPE_JOB_POLICY.depth.min)} and ${String(SCRAPE_JOB_POLICY.depth.max)}.`,
      ];
    }
    if (
      !Number.isInteger(options.limit) ||
      options.limit < SCRAPE_JOB_POLICY.crawlLimit.min ||
      options.limit > SCRAPE_JOB_POLICY.crawlLimit.max
    ) {
      fieldErrors["options.limit"] = [
        `Page limit must be between ${String(SCRAPE_JOB_POLICY.crawlLimit.min)} and ${String(SCRAPE_JOB_POLICY.crawlLimit.max)}.`,
      ];
    }
    const includeErrors = validatePaths(options.includePaths);
    if (includeErrors.length > 0) fieldErrors["options.includePaths"] = includeErrors;
    const excludeErrors = validatePaths(options.excludePaths);
    if (excludeErrors.length > 0) fieldErrors["options.excludePaths"] = excludeErrors;
    const subdomainErrors = validateSubdomains(options.allowedSubdomains);
    if (subdomainErrors.length > 0) fieldErrors["options.allowedSubdomains"] = subdomainErrors;
    const nested = validateScrapeOptions(options.scrape);
    for (const [key, messages] of Object.entries(nested)) {
      fieldErrors[`options.scrape.${key}`] = messages;
    }
    return fieldErrors;
  }
  const mapOptions = draft.options;
  if (
    !Number.isInteger(mapOptions.limit) ||
    mapOptions.limit < SCRAPE_JOB_POLICY.mapLimit.min ||
    mapOptions.limit > SCRAPE_JOB_POLICY.mapLimit.max
  ) {
    fieldErrors["options.limit"] = [
      `Page limit must be between ${String(SCRAPE_JOB_POLICY.mapLimit.min)} and ${String(SCRAPE_JOB_POLICY.mapLimit.max)}.`,
    ];
  }
  if (
    !Number.isInteger(mapOptions.timeoutMs) ||
    mapOptions.timeoutMs < SCRAPE_JOB_POLICY.timeoutMs.min ||
    mapOptions.timeoutMs > SCRAPE_JOB_POLICY.timeoutMs.max
  ) {
    fieldErrors["options.timeoutMs"] = [
      `Timeout must be between ${String(SCRAPE_JOB_POLICY.timeoutMs.min)} and ${String(SCRAPE_JOB_POLICY.timeoutMs.max)} ms.`,
    ];
  }
  if (mapOptions.search.length > 200) {
    fieldErrors["options.search"] = ["Search terms are at most 200 characters."];
  }
  return fieldErrors;
}

function OperationRequestPanel({
  operation,
  drafts,
  errors,
  disabled,
  onOperationChange,
  onScrapeChange,
  onCrawlChange,
  onMapChange,
  onSubmit,
}: {
  operation: Operation;
  drafts: Drafts;
  errors: Record<Operation, Record<string, string[]>>;
  disabled: boolean;
  onOperationChange: (operation: Operation) => void;
  onScrapeChange: (value: ScrapeRequestDraft) => void;
  onCrawlChange: (value: CrawlRequestDraft) => void;
  onMapChange: (value: MapRequestDraft) => void;
  onSubmit: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <Tabs
        value={operation}
        onValueChange={(value: string) => {
          if (value === "scrape" || value === "crawl" || value === "map") onOperationChange(value);
        }}
      >
        <TabsList>
          <TabsTrigger value="scrape">{t("ui.scrape.f5440146")}</TabsTrigger>
          <TabsTrigger value="crawl">{t("ui.crawl.04a99fa9")}</TabsTrigger>
          <TabsTrigger value="map">{t("ui.map.ab478f3e")}</TabsTrigger>
        </TabsList>
        <TabsContent value="scrape">
          <ScrapeRequestForm
            value={drafts.scrape}
            errors={errors.scrape}
            disabled={disabled}
            onChange={onScrapeChange}
          />
        </TabsContent>
        <TabsContent value="crawl">
          <CrawlRequestForm
            value={drafts.crawl}
            errors={errors.crawl}
            disabled={disabled}
            onChange={onCrawlChange}
          />
        </TabsContent>
        <TabsContent value="map">
          <MapRequestForm
            value={drafts.map}
            errors={errors.map}
            disabled={disabled}
            onChange={onMapChange}
          />
        </TabsContent>
      </Tabs>
      <div>
        <Button type="button" onClick={onSubmit} disabled={disabled}>
          {t("ui.start-job.5b2bbf53")}
        </Button>
      </div>
    </div>
  );
}

export function FirecrawlPlayground({
  institutionSlug,
  onJobCreated,
  apiBasePath,
  ownerOptions = [],
}: {
  institutionSlug: string;
  onJobCreated?: ((job: ScrapeJobDetailView) => void) | undefined;
  apiBasePath?: string | undefined;
  ownerOptions?: PlatformOwnerOption[] | undefined;
}) {
  const [operation, setOperation] = useState<Operation>("scrape");
  const [drafts, setDrafts] = useState<Drafts>(makeDrafts);
  const [errors, setErrors] = useState<Record<Operation, Record<string, string[]>>>({
    scrape: {},
    crawl: {},
    map: {},
  });
  const [phase, setPhase] = useState<"idle" | "submitting">("idle");
  const [submitError, setSubmitError] = useState<SafeApiError | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [initialJob, setInitialJob] = useState<ScrapeJobDetailView | null>(null);
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [owner, setOwner] = useState<PlatformOwnerRequest>({
    kind: "platform",
  });

  const polling = useScrapeJobPolling({
    institutionSlug,
    jobId,
    initial: initialJob,
    apiBasePath,
  });
  const job = polling.data;

  const responseState: PlaygroundResponseState =
    phase === "submitting"
      ? { kind: "submitting" }
      : submitError !== null
        ? { kind: "error", error: submitError }
        : job !== null
          ? { kind: "job", job, selectedResultId }
          : { kind: "idle" };

  const onScrapeChange = useCallback((value: ScrapeRequestDraft) => {
    setDrafts((prev) => ({ ...prev, scrape: value }));
  }, []);
  const onCrawlChange = useCallback((value: CrawlRequestDraft) => {
    setDrafts((prev) => ({ ...prev, crawl: value }));
  }, []);
  const onMapChange = useCallback((value: MapRequestDraft) => {
    setDrafts((prev) => ({ ...prev, map: value }));
  }, []);

  function resetOptionsFor(current: Operation) {
    setDrafts((prev) => {
      if (current === "scrape")
        return {
          ...prev,
          scrape: {
            ...requiredValue(prev.scrape),
            options: makeScrapeOptions(),
          },
        };
      if (current === "crawl") {
        return {
          ...prev,
          crawl: {
            ...requiredValue(prev.crawl),
            options: { ...requiredValue(makeDrafts().crawl.options) },
          },
        };
      }
      return {
        ...prev,
        map: {
          ...requiredValue(prev.map),
          options: { ...requiredValue(makeDrafts().map.options) },
        },
      };
    });
  }

  async function handleSubmit() {
    const draft = drafts[operation];
    const fieldErrors = validateRequest(draft);
    setErrors((prev) => ({ ...prev, [operation]: fieldErrors }));
    if (Object.keys(fieldErrors).length > 0) return;

    setPhase("submitting");
    setSubmitError(null);
    try {
      const response = await fetch(
        apiBasePath ?? `/api/workspaces/${encodeURIComponent(institutionSlug)}/scrape-jobs`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: window.location.origin,
            "Idempotency-Key": globalThis.crypto.randomUUID(),
          },
          body: JSON.stringify(ownerOptions.length ? { ...draft, owner } : draft),
        },
      );
      if (!response.ok) {
        const safeError = await readSafeApiError(response);
        setSubmitError(safeError);
        setErrors((prev) => ({ ...prev, [operation]: safeError.fieldErrors }));
        setPhase("idle");
        return;
      }
      const created = scrapeJobDetailViewSchema.parse(await response.json());
      setInitialJob(created);
      setJobId(created.id);
      setSelectedResultId(null);
      setErrors((prev) => ({ ...prev, [operation]: {} }));
      setPhase("idle");
      resetOptionsFor(operation);
      onJobCreated?.(created);
    } catch (caught) {
      setSubmitError({
        status: 0,
        code: "REQUEST_FAILED",
        message: caught instanceof Error ? caught.message : "Request failed.",
        fieldErrors: {},
      });
      setPhase("idle");
    }
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(20rem,24rem)_minmax(0,1fr)]">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>{t("ui.start-a-scrape-job.0e308ac3")}</CardTitle>
          <CardDescription>{t("ui.choose-scrape-crawl-or-map-for-a.37a628c4")}</CardDescription>
        </CardHeader>
        <CardContent>
          {ownerOptions.length ? (
            <PlatformOwnerSelect value={owner} options={ownerOptions} onChange={setOwner} />
          ) : null}
          <OperationRequestPanel
            operation={operation}
            drafts={drafts}
            errors={errors}
            disabled={phase === "submitting"}
            onOperationChange={setOperation}
            onScrapeChange={onScrapeChange}
            onCrawlChange={onCrawlChange}
            onMapChange={onMapChange}
            onSubmit={() => {
              void handleSubmit();
            }}
          />
        </CardContent>
      </Card>
      <PlaygroundResponse
        state={responseState}
        institutionSlug={institutionSlug}
        apiBasePath={apiBasePath}
      />
    </div>
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

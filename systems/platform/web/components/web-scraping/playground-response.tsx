"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { z } from "zod";
import type {
  ResultArtifactKind,
  ScrapeJobDetailView,
  ScrapeResultDetail,
  ScrapeResultSummary,
} from "@/lib/web-scraping/job-types";
import { scrapeResultDetailSchema } from "@/lib/web-scraping/job-schemas";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t } from "@/lib/i18n";

export type SafeApiError = {
  status: number;
  code: string;
  message: string;
  fieldErrors: Record<string, string[]>;
};

const SAFE_GENERIC_MESSAGE = "Permintaan ditolak.";

const safeApiErrorSchema = z
  .object({
    code: z.string().min(1).max(100),
    message: z.string().min(1).max(500),
    fieldErrors: z.record(z.string(), z.array(z.string().max(300)).max(20)).default({}),
  })
  .strict();

const clientErrorSchema = safeApiErrorSchema.extend({ status: z.number() });

const apiErrorEnvelopeSchema = z
  .object({
    error: z.string().min(1).max(100),
    errors: z
      .array(
        z.object({
          field: z.string().min(1).max(200),
          message: z.string().min(1).max(500),
        }),
      )
      .max(50)
      .optional(),
  })
  .strict();

export async function readSafeApiError(response: Response): Promise<SafeApiError> {
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    return {
      status: response.status,
      code: "REQUEST_FAILED",
      message: SAFE_GENERIC_MESSAGE,
      fieldErrors: {},
    };
  }
  const parsed = safeApiErrorSchema.safeParse(raw);
  if (parsed.success) {
    return { status: response.status, ...requiredValue(parsed.data) };
  }
  const envelope = apiErrorEnvelopeSchema.safeParse(raw);
  if (envelope.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const item of envelope.data.errors ?? []) {
      (fieldErrors[item.field] ??= []).push(item.message);
    }
    return {
      status: response.status,
      code: envelope.data.error,
      message: SAFE_GENERIC_MESSAGE,
      fieldErrors,
    };
  }
  return {
    status: response.status,
    code: "REQUEST_FAILED",
    message: SAFE_GENERIC_MESSAGE,
    fieldErrors: {},
  };
}

export function toSafeClientError(caught: unknown, fallback: string): SafeApiError {
  const parsed = clientErrorSchema.safeParse(caught);
  if (parsed.success) return parsed.data;
  return {
    status: 0,
    code: "REQUEST_FAILED",
    message: caught instanceof Error ? caught.message : fallback,
    fieldErrors: {},
  };
}

export async function throwSafeApiError(response: Response): Promise<never> {
  const error = await readSafeApiError(response);
  throw Object.assign(new Error(error.message), error);
}

export type PlaygroundResponseState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "job"; job: ScrapeJobDetailView; selectedResultId: string | null }
  | { kind: "error"; error: SafeApiError };

type ResponseTab =
  "preview" | "markdown" | "html" | "links" | "images" | "screenshot" | "metadata" | "json";

const TAB_LABELS: Record<ResponseTab, string> = {
  preview: "Preview",
  markdown: "Markdown",
  html: "HTML",
  links: "Links",
  images: "Images",
  screenshot: "Screenshot",
  metadata: "Metadata",
  json: "JSON",
};

function availableTabs(result: ScrapeResultSummary): ResponseTab[] {
  const artifacts = new Set(result.availableArtifacts);
  const tabs: ResponseTab[] = [];
  if (artifacts.has("preview")) tabs.push("preview");
  if (artifacts.has("markdown")) tabs.push("markdown");
  if (artifacts.has("html")) tabs.push("html");
  if (artifacts.has("json")) tabs.push("links", "images");
  if (artifacts.has("screenshot")) tabs.push("screenshot");
  if (artifacts.has("json")) tabs.push("metadata", "json");
  return tabs;
}

function artifactHref(
  apiBasePath: string,
  jobId: string,
  resultId: string,
  kind: ResultArtifactKind,
): string {
  return `${apiBasePath}/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(
    resultId,
  )}/${encodeURIComponent(kind)}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          void copyText(text).then(setCopied);
        }}
      >
        {t("ui.copy.af74f7c5")}
      </Button>
      {copied ? (
        <span role="status" className="text-sm text-muted-foreground">
          {t("ui.copied.8e3df45a")}
        </span>
      ) : null}
    </div>
  );
}

function useArtifactText(href: string) {
  const [state, setState] = useState<{
    href: string;
    content: string | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const isCancelled = () => cancelled;
    fetch(href)
      .then(async (response) => {
        if (isCancelled()) return;
        if (!response.ok) {
          setState({ href, content: null, failed: true });
          return;
        }
        const content = await response.text();
        if (isCancelled()) return;
        setState({ href, content, failed: false });
      })
      .catch(() => {
        if (!isCancelled()) setState({ href, content: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [href]);
  const current = state?.href === href ? state : null;
  return { content: current?.content ?? null, failed: current?.failed ?? false };
}

function useJsonDetail(href: string | null) {
  const [state, setState] = useState<{
    href: string;
    detail: ScrapeResultDetail | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (href === null) return;
    let cancelled = false;
    const isCancelled = () => cancelled;
    fetch(href)
      .then(async (response) => {
        if (isCancelled()) return;
        if (!response.ok) {
          setState({ href, detail: null, failed: true });
          return;
        }
        const detail = scrapeResultDetailSchema.parse(await response.json());
        if (isCancelled()) return;
        setState({ href, detail, failed: false });
      })
      .catch(() => {
        if (!isCancelled()) setState({ href, detail: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [href]);
  const current = href !== null && state?.href === href ? state : null;
  return { detail: current?.detail ?? null, failed: current?.failed ?? false };
}

function ArtifactText({ href }: { href: string }) {
  const { content, failed } = useArtifactText(href);
  if (failed) return <p role="alert">{t("ui.could-not-load-this-result-data.b7013f6c")}</p>;
  if (content === null)
    return (
      <p role="status" aria-label="Loading result">
        {t("ui.loading.33ce4174")}
      </p>
    );
  return (
    <pre className="max-h-96 overflow-auto rounded-lg border border-input bg-muted/40 p-3 text-sm whitespace-pre-wrap break-all">
      {content}
    </pre>
  );
}

function JsonPlaceholder({ failed }: { failed: boolean }) {
  if (failed) return <p role="alert">{t("ui.could-not-load-this-result-data.b7013f6c")}</p>;
  return (
    <p role="status" aria-label="Loading result">
      {t("ui.loading.33ce4174")}
    </p>
  );
}

function LinksList({ links }: { links: string[] }) {
  if (links.length === 0)
    return <p className="text-sm text-muted-foreground">{t("ui.no-links-found.0f246b8e")}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {links.map((url) => (
        <li key={url} className="min-w-0">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="block truncate text-sm text-primary underline underline-offset-4"
          >
            {url}
          </a>
        </li>
      ))}
    </ul>
  );
}

function ImagesList({ images }: { images: string[] }) {
  if (images.length === 0)
    return <p className="text-sm text-muted-foreground">{t("ui.no-images-found.20724e30")}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {images.map((url) => (
        <li key={url} className="flex gap-2 items-center">
          <span className="min-w-0 flex-1 truncate text-sm">{url}</span>
          <CopyButton text={url} />
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-sm font-medium whitespace-nowrap transition-all outline-none select-none hover:bg-muted hover:text-foreground"
          >
            {t("ui.open.cf9b7706")}
          </a>
        </li>
      ))}
    </ul>
  );
}

function MetadataList({ metadata }: { metadata: ScrapeResultDetail["metadata"] }) {
  const entries = Object.entries(metadata);
  if (entries.length === 0)
    return <p className="text-sm text-muted-foreground">{t("ui.no-metadata-found.d41e6e65")}</p>;
  return (
    <dl className="flex flex-col gap-1.5">
      {entries.map(([key, value]) => (
        <div key={key} className="flex gap-2 text-sm">
          <dt className="min-w-0 flex-1 truncate font-medium">{key}</dt>
          <dd className="min-w-0 flex-1 truncate text-muted-foreground">{String(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function ResultTabs({
  result,
  job,
  apiBasePath,
}: {
  result: ScrapeResultSummary;
  job: ScrapeJobDetailView;
  apiBasePath: string;
}) {
  const tabs = availableTabs(result);
  const [activeTab, setActiveTab] = useState<ResponseTab>(tabs[0] ?? "preview");

  const href = (kind: ResultArtifactKind) => artifactHref(apiBasePath, job.id, result.id, kind);
  const jsonTabActive = activeTab === "links" || activeTab === "images" || activeTab === "metadata";
  const { detail: jsonDetail, failed: jsonFailed } = useJsonDetail(
    jsonTabActive ? href("json") : null,
  );

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value: unknown) => {
        if (isResponseTab(value)) setActiveTab(value);
      }}
    >
      <TabsList>
        {tabs.map((tab) => (
          <TabsTrigger key={tab} value={tab}>
            {TAB_LABELS[tab]}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.includes("preview") ? (
        <TabsContent value="preview">
          <ArtifactText href={href("preview")} />
        </TabsContent>
      ) : null}
      {tabs.includes("markdown") ? (
        <TabsContent value="markdown">
          <ArtifactText href={href("markdown")} />
        </TabsContent>
      ) : null}
      {tabs.includes("html") ? (
        <TabsContent value="html">
          <ArtifactText href={href("html")} />
        </TabsContent>
      ) : null}
      {tabs.includes("links") ? (
        <TabsContent value="links">
          {jsonDetail ? (
            <LinksList links={jsonDetail.links} />
          ) : (
            <JsonPlaceholder failed={jsonFailed} />
          )}
        </TabsContent>
      ) : null}
      {tabs.includes("images") ? (
        <TabsContent value="images">
          {jsonDetail ? (
            <ImagesList images={jsonDetail.images} />
          ) : (
            <JsonPlaceholder failed={jsonFailed} />
          )}
        </TabsContent>
      ) : null}
      {tabs.includes("screenshot") ? (
        <TabsContent value="screenshot">
          <Image
            src={href("screenshot")}
            alt="Stored result screenshot"
            width={1280}
            height={720}
            unoptimized
            className="max-h-96 rounded-lg border border-input"
          />
        </TabsContent>
      ) : null}
      {tabs.includes("metadata") ? (
        <TabsContent value="metadata">
          {jsonDetail ? (
            <MetadataList metadata={jsonDetail.metadata} />
          ) : (
            <JsonPlaceholder failed={jsonFailed} />
          )}
        </TabsContent>
      ) : null}
      {tabs.includes("json") ? (
        <TabsContent value="json">
          <ArtifactText href={href("json")} />
        </TabsContent>
      ) : null}
    </Tabs>
  );
}

function CountsGrid({ job }: { job: ScrapeJobDetailView }) {
  const entries = [
    ["Discovered", job.counts.discovered],
    ["Acquired", job.counts.acquired],
    ["Failed", job.counts.failed],
    ["Needs review", job.counts.needsReview],
    ["Indexing", job.counts.indexing],
    ["Indexed", job.counts.indexed],
    ["Rejected", job.counts.rejected],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4">
      {entries.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-2 text-sm">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function JobView({
  job,
  selectedResultId,
  apiBasePath,
}: {
  job: ScrapeJobDetailView;
  selectedResultId: string | null;
  apiBasePath: string;
}) {
  const results = job.results.items;
  const selectionKey = `${job.id}:${selectedResultId ?? ""}`;
  const [selection, setSelection] = useState<{ key: string; id: string | null }>({
    key: selectionKey,
    id: selectedResultId ?? results.at(0)?.id ?? null,
  });
  const selectedId =
    selection.key === selectionKey ? selection.id : (selectedResultId ?? results.at(0)?.id ?? null);
  const selected = results.find((result) => result.id === selectedId) ?? results.at(0) ?? null;
  if (selection.key !== selectionKey) {
    setSelection({ key: selectionKey, id: selectedId });
  }

  const terminal = job.state === "completed" || job.state === "failed" || job.state === "cancelled";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{job.operation}</Badge>
        <Badge>{job.state}</Badge>
        {job.state === "completed" ? (
          <Badge variant="outline">{t("ui.purged.2fc37410")}</Badge>
        ) : null}
      </div>
      <p className="min-w-0 truncate text-sm text-muted-foreground">{job.sourceUrl}</p>
      <CountsGrid job={job} />
      {results.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{terminal ? "No results" : "Waiting for results"}</EmptyTitle>
            <EmptyDescription>
              {terminal
                ? "This job finished without acquiring any results."
                : `The job is ${job.state}. Results appear here as they are acquired.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-4">
          <div role="group" aria-label="Results" className="flex flex-col gap-2">
            {results.map((result) => {
              const label = result.title ?? result.canonicalUrl;
              return (
                <button
                  key={result.id}
                  type="button"
                  aria-pressed={result.id === selected?.id}
                  onClick={() => {
                    setSelection({ key: selectionKey, id: result.id });
                  }}
                  className="flex min-w-0 items-center gap-2 rounded-lg border border-input px-3 py-2 text-left text-sm transition-colors hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/5"
                >
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{result.state}</span>
                </button>
              );
            })}
          </div>
          {selected ? (
            <ResultTabs
              key={`${job.id}:${selected.id}`}
              result={selected}
              job={job}
              apiBasePath={apiBasePath}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

function ResponseCard({ children }: { children: React.ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("ui.response.6e617e4f")}</CardTitle>
        <CardDescription>{t("ui.live-output-from-the-scrape-craw.873e2930")}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export function PlaygroundResponse({
  state,
  institutionSlug,
  apiBasePath,
}: {
  state: PlaygroundResponseState;
  institutionSlug: string;
  apiBasePath?: string | undefined;
}) {
  const resolvedApiBasePath =
    apiBasePath ?? `/api/workspaces/${encodeURIComponent(institutionSlug)}/scrape-jobs`;
  if (state.kind === "idle") {
    return (
      <ResponseCard>
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t("ui.no-job-yet.4bfaf119")}</EmptyTitle>
            <EmptyDescription>{t("ui.submit-a-request-to-see-progress.1e8f5930")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </ResponseCard>
    );
  }
  if (state.kind === "submitting") {
    return (
      <ResponseCard>
        <div className="flex items-center gap-2 text-sm">
          <Spinner role="status" aria-label="Creating job" />
          <span>{t("ui.creating-job.938be09c")}</span>
        </div>
      </ResponseCard>
    );
  }
  if (state.kind === "error") {
    const { error } = state;
    return (
      <ResponseCard>
        <div
          role="alert"
          aria-label="Request error"
          className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-4"
        >
          <p className="text-sm font-medium text-destructive">{error.code}</p>
          <p className="text-sm">{error.message}</p>
          {Object.entries(error.fieldErrors).length > 0 ? (
            <div className="flex flex-col gap-1">
              {Object.entries(error.fieldErrors).map(([field, messages]) => (
                <FieldError
                  key={field}
                  errors={messages.map((message) => ({ message: `${field}: ${message}` }))}
                />
              ))}
            </div>
          ) : null}
        </div>
      </ResponseCard>
    );
  }
  return (
    <ResponseCard>
      <JobView
        job={state.job}
        selectedResultId={state.selectedResultId}
        apiBasePath={resolvedApiBasePath}
      />
    </ResponseCard>
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function isResponseTab(value: unknown): value is ResponseTab {
  return (
    value === "preview" ||
    value === "markdown" ||
    value === "html" ||
    value === "links" ||
    value === "images" ||
    value === "screenshot" ||
    value === "metadata" ||
    value === "json"
  );
}

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { paginationHref, type PageMeta } from "@/lib/management/pagination";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { MarkdownPreview } from "@/components/knowledge/markdown-preview";
import type {
  ScrapeJobDetailView,
  ScrapeResultState,
  ScrapeResultSummary,
} from "@/lib/web-scraping/job-types";
import { throwSafeApiError, type SafeApiError } from "./playground-response";

const REVIEW_LIMIT = 100;

function toSafeError(caught: unknown): SafeApiError {
  if (caught && typeof caught === "object" && "code" in caught && "message" in caught) {
    return caught as SafeApiError;
  }
  return {
    status: 0,
    code: "REQUEST_FAILED",
    message: caught instanceof Error ? caught.message : "Tindakan gagal.",
    fieldErrors: {},
  };
}

const RESULT_STATE_LABELS: Record<ScrapeResultState, string> = {
  discovered: "Discovered",
  processing: "Processing",
  needs_review: "Needs review",
  failed: "Failed",
  retrying: "Retrying",
  indexing: "Indexing",
  indexed: "Indexed",
  rejected: "Rejected",
};

function label(result: ScrapeResultSummary): string {
  return result.title ?? result.canonicalUrl;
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
        size="sm"
        onClick={() => {
          void copyText(text).then(setCopied);
        }}
      >
        Copy
      </Button>
      {copied ? (
        <span role="status" className="text-xs text-muted-foreground">
          Copied
        </span>
      ) : null}
    </div>
  );
}

function artifactHref(input: {
  portal: "workspace" | "platform";
  institutionSlug?: string;
  jobId: string;
  resultId: string;
  artifact: "preview";
}): string {
  const basePath =
    input.portal === "platform"
      ? `/api/platform/scrape-jobs/${encodeURIComponent(input.jobId)}`
      : `/api/workspaces/${encodeURIComponent(input.institutionSlug ?? "")}/scrape-jobs/${encodeURIComponent(input.jobId)}`;
  return `${basePath}/artifacts/${encodeURIComponent(input.resultId)}/${input.artifact}`;
}

function ResultPreview({ href }: { href: string }) {
  const [content, setContent] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(href)
      .then(async (response) => {
        if (cancelled) return;
        if (!response.ok) {
          setFailed(true);
          return;
        }
        setContent(await response.text());
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [href]);

  if (failed) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Pratinjau tidak dapat dimuat.
      </p>
    );
  }
  if (content === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Memuat pratinjau…
      </p>
    );
  }
  return (
    <div className="max-h-96 overflow-auto rounded-lg border border-input bg-background p-3">
      <MarkdownPreview markdown={content} className="text-sm" />
    </div>
  );
}

export function JobResultReview({
  portal = "workspace",
  institutionSlug,
  jobId,
  results,
  discoveries: discoveriesProp,
  allDiscoveries,
  resultsPage,
  discoveriesPage,
  paginationBase,
  onChanged,
  onReload,
}: {
  portal?: "workspace" | "platform";
  institutionSlug?: string;
  jobId: string;
  results: ScrapeResultSummary[];
  discoveries?: ScrapeResultSummary[];
  allDiscoveries?: ScrapeResultSummary[];
  resultsPage?: PageMeta;
  discoveriesPage?: PageMeta;
  paginationBase?: { pathname: string; current: Record<string, string | undefined> };
  onChanged?: (job: ScrapeJobDetailView) => void;
  onReload?: () => void;
}) {
  const contentResults = results.filter((result) => result.kind === "content");
  const discoveries = discoveriesProp ?? results.filter((result) => result.kind === "discovery");
  const exportDiscoveries = allDiscoveries ?? discoveries;
  const resultPageNumber = resultsPage?.page ?? 1;
  const discoveryPageNumber = discoveriesPage?.page ?? 1;

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [discoverySelected, setDiscoverySelected] = useState<string[]>([]);
  const [createdJobs, setCreatedJobs] = useState<
    Array<{ id: string; sourceUrl: string; href: string }>
  >([]);
  const [submitting, setSubmitting] = useState(false);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [error, setError] = useState<SafeApiError | null>(null);
  const pageKey = `${String(resultPageNumber)}:${String(discoveryPageNumber)}`;
  const [lastPageKey, setLastPageKey] = useState(pageKey);
  if (lastPageKey !== pageKey) {
    setLastPageKey(pageKey);
    setSelectedIds([]);
    setDiscoverySelected([]);
    setPreviewId(null);
  }

  const preview = contentResults.find((result) => result.id === previewId) ?? null;

  function toggleContent(resultId: string) {
    setSelectedIds((prev) => {
      if (prev.includes(resultId)) return prev.filter((id) => id !== resultId);
      if (prev.length >= REVIEW_LIMIT) {
        setError({
          status: 0,
          code: "REVIEW_LIMIT",
          message: `Pilih maksimal ${String(REVIEW_LIMIT)} hasil.`,
          fieldErrors: {},
        });
        return prev;
      }
      setError(null);
      return [...prev, resultId];
    });
  }

  function toggleDiscovery(resultId: string) {
    setDiscoverySelected((prev) => {
      if (prev.includes(resultId)) return prev.filter((id) => id !== resultId);
      if (prev.length >= REVIEW_LIMIT) return prev;
      return [...prev, resultId];
    });
  }

  async function submitDecision(decision: "approve" | "reject") {
    const decisions = selectedIds.map((resultId) => ({ resultId, decision }));
    setSubmitting(true);
    setError(null);
    setAnnouncement(null);
    try {
      const response = await fetch(
        portal === "platform"
          ? `/api/platform/scrape-jobs/${encodeURIComponent(jobId)}/review`
          : `/api/workspaces/${encodeURIComponent(institutionSlug ?? "")}/scrape-jobs/${encodeURIComponent(jobId)}/review`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: window.location.origin,
            "idempotency-key": globalThis.crypto.randomUUID(),
          },
          body: JSON.stringify({ decisions }),
        },
      );
      if (!response.ok) await throwSafeApiError(response);
      const updated = (await response.json()) as ScrapeJobDetailView | null;
      setSelectedIds([]);
      setAnnouncement(
        `${String(decisions.length)} hasil ${decision === "approve" ? "disetujui" : "ditolak"}.`,
      );
      if (updated && typeof updated === "object" && typeof updated.id === "string") {
        onChanged?.(updated);
      }
      onReload?.();
    } catch (caught) {
      setError(toSafeError(caught));
    } finally {
      setSubmitting(false);
    }
  }

  async function submitSelection() {
    setSubmitting(true);
    setError(null);
    setAnnouncement(null);
    try {
      const response = await fetch(
        portal === "platform"
          ? `/api/platform/scrape-jobs/${encodeURIComponent(jobId)}/selections`
          : `/api/workspaces/${encodeURIComponent(institutionSlug ?? "")}/scrape-jobs/${encodeURIComponent(jobId)}/selections`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: window.location.origin,
            "idempotency-key": globalThis.crypto.randomUUID(),
          },
          body: JSON.stringify({ resultIds: discoverySelected }),
        },
      );
      if (!response.ok) await throwSafeApiError(response);
      const result = (await response.json()) as {
        jobs: Array<{ id: string; sourceUrl: string; href: string }>;
      };
      setCreatedJobs(result.jobs);
      setDiscoverySelected([]);
      setAnnouncement(`${String(result.jobs.length)} pekerjaan dibuat.`);
      onReload?.();
    } catch (caught) {
      setError(toSafeError(caught));
    } finally {
      setSubmitting(false);
    }
  }

  function downloadJson() {
    const payload = exportDiscoveries.map(({ canonicalUrl, title, description }) => ({
      canonicalUrl,
      title,
      description,
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "discoveries.json";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  if (contentResults.length === 0 && discoveries.length === 0) {
    return (
      <Card id="job-result-review">
        <CardContent>
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Belum ada hasil</EmptyTitle>
              <EmptyDescription>
                Tidak ada hasil yang tersedia untuk pekerjaan ini.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {announcement ? <p role="status">{announcement}</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error.code}: {error.message}
        </p>
      ) : null}

      {contentResults.length > 0 ? (
        <Card id="job-result-review">
          <CardHeader>
            <CardTitle>Review results</CardTitle>
            <CardDescription>
              Pilih hasil untuk menyetujui atau menolak pengindeksannya.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <ul className="flex flex-col gap-2">
              {contentResults.map((result) => {
                const reviewable = result.state === "needs_review";
                const checked = selectedIds.includes(result.id);
                const previewing = preview?.id === result.id;
                return (
                  <li
                    key={result.id}
                    className="flex items-start gap-3 rounded-lg border border-input px-3 py-2"
                  >
                    {reviewable ? (
                      <Checkbox
                        aria-label={`Select result ${label(result)}`}
                        checked={checked}
                        disabled={submitting || (!checked && selectedIds.length >= REVIEW_LIMIT)}
                        onCheckedChange={() => {
                          toggleContent(result.id);
                        }}
                      />
                    ) : (
                      <span aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{label(result)}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {result.canonicalUrl}
                      </p>
                      {result.failure ? (
                        <p className="text-xs text-destructive">
                          <span>{result.failure.code}</span>: <span>{result.failure.summary}</span>
                        </p>
                      ) : null}
                    </div>
                    {result.knowledgeItem && result.state === "indexed" ? (
                      <Link
                        className="mt-0.5 shrink-0 text-sm text-primary underline underline-offset-4"
                        href={result.knowledgeItem.href}
                      >
                        {result.knowledgeItem.title}
                      </Link>
                    ) : null}
                    <Badge variant="outline">{RESULT_STATE_LABELS[result.state]}</Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-pressed={previewing}
                      aria-label={`Preview ${label(result)}`}
                      onClick={() => {
                        setPreviewId((current) => (current === result.id ? null : result.id));
                      }}
                    >
                      Preview
                    </Button>
                  </li>
                );
              })}
            </ul>
            {paginationBase && resultsPage && resultsPage.totalItems > resultsPage.pageSize ? (
              <NumberedPagination
                page={resultsPage.page}
                pageSize={resultsPage.pageSize}
                totalItems={resultsPage.totalItems}
                hrefForPage={(page) =>
                  paginationHref(
                    paginationBase.pathname,
                    paginationBase.current,
                    "resultsPage",
                    page,
                  )
                }
                label="Navigasi halaman hasil"
              />
            ) : null}
            {preview ? (
              <div
                aria-label="Preview"
                className="flex flex-col gap-2 rounded-lg border border-input bg-muted/40 p-3"
              >
                <p className="font-medium">{preview.title}</p>
                <p className="truncate text-sm text-muted-foreground">{preview.canonicalUrl}</p>
                <p className="text-sm">{preview.description}</p>
                <p className="text-sm">
                  Media type: <span>{preview.mediaType}</span>
                </p>
                <p className="text-sm">Size: {preview.byteSize ?? 0} bytes</p>
                <ResultPreview
                  key={preview.id}
                  href={artifactHref({
                    portal,
                    institutionSlug,
                    jobId,
                    resultId: preview.id,
                    artifact: "preview",
                  })}
                />
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                onClick={() => void submitDecision("approve")}
                disabled={submitting || selectedIds.length === 0}
              >
                Approve
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void submitDecision("reject")}
                disabled={submitting || selectedIds.length === 0}
              >
                Reject
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {discoveries.length > 0 ? (
        <Card aria-label="Map discoveries">
          <CardHeader>
            <CardTitle>Map discoveries</CardTitle>
            <CardDescription>
              Salin atau unduh penemuan, lalu pilih untuk membuat pekerjaan Scrape.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void copyText(exportDiscoveries.map((result) => result.canonicalUrl).join("\n"));
                }}
              >
                Copy All
              </Button>
              <Button type="button" variant="outline" onClick={downloadJson}>
                Download JSON
              </Button>
              <Button
                type="button"
                onClick={() => void submitSelection()}
                disabled={submitting || discoverySelected.length === 0}
              >
                Scrape selected
              </Button>
            </div>
            <ul className="flex flex-col gap-2">
              {discoveries.map((result) => {
                const checked = discoverySelected.includes(result.id);
                return (
                  <li
                    key={result.id}
                    className="flex items-start gap-3 rounded-lg border border-input px-3 py-2"
                  >
                    <Checkbox
                      aria-label={`Select discovery ${label(result)}`}
                      checked={checked}
                      disabled={
                        submitting || (!checked && discoverySelected.length >= REVIEW_LIMIT)
                      }
                      onCheckedChange={() => {
                        toggleDiscovery(result.id);
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{result.title}</p>
                      <p className="truncate text-sm text-muted-foreground">{result.description}</p>
                      <p className="truncate text-sm">{result.canonicalUrl}</p>
                    </div>
                    <CopyButton text={result.canonicalUrl} />
                    <a
                      href={result.canonicalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-0.5 shrink-0 text-sm text-primary underline underline-offset-4"
                    >
                      Open
                    </a>
                  </li>
                );
              })}
            </ul>
            {paginationBase &&
            discoveriesPage &&
            discoveriesPage.totalItems > discoveriesPage.pageSize ? (
              <NumberedPagination
                page={discoveriesPage.page}
                pageSize={discoveriesPage.pageSize}
                totalItems={discoveriesPage.totalItems}
                hrefForPage={(page) =>
                  paginationHref(
                    paginationBase.pathname,
                    paginationBase.current,
                    "discoveriesPage",
                    page,
                  )
                }
                label="Navigasi halaman penemuan"
              />
            ) : null}
            {createdJobs.length > 0 ? (
              <div aria-label="Created jobs" className="flex flex-col gap-1">
                <p className="text-sm font-medium">Pekerjaan yang dibuat</p>
                {createdJobs.map((job) => (
                  <Link
                    key={job.id}
                    href={job.href}
                    className="truncate text-sm text-primary underline underline-offset-4"
                  >
                    {job.sourceUrl}
                  </Link>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

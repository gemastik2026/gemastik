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
import { Textarea } from "@/components/ui/textarea";
import { MarkdownPreview } from "@/components/knowledge/markdown-preview";
import type {
  ScrapeJobDetailView,
  ScrapeResultState,
  ScrapeResultSummary,
} from "@/lib/web-scraping/job-types";
import { throwSafeApiError, toSafeClientError, type SafeApiError } from "./playground-response";
import { scrapeJobDetailViewSchema } from "@/lib/web-scraping/job-schemas";
import { z } from "zod";
import { t } from "@/lib/i18n";

const REVIEW_LIMIT = 100;

function toSafeError(caught: unknown): SafeApiError {
  return toSafeClientError(caught, "Tindakan gagal.");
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
        {t("ui.copy.af74f7c5")}
      </Button>
      {copied ? (
        <span role="status" className="text-xs text-muted-foreground">
          {t("ui.copied.8e3df45a")}
        </span>
      ) : null}
    </div>
  );
}

function scrapeBasePath(input: {
  portal: "workspace" | "platform";
  institutionSlug?: string | undefined;
  jobId: string;
}): string {
  return input.portal === "platform"
    ? `/api/platform/scrape-jobs/${encodeURIComponent(input.jobId)}`
    : `/api/workspaces/${encodeURIComponent(input.institutionSlug ?? "")}/scrape-jobs/${encodeURIComponent(input.jobId)}`;
}

function artifactHref(input: {
  portal: "workspace" | "platform";
  institutionSlug?: string | undefined;
  jobId: string;
  resultId: string;
  artifact: "preview";
}): string {
  return `${scrapeBasePath(input)}/artifacts/${encodeURIComponent(input.resultId)}/${input.artifact}`;
}

function markdownDraftHref(input: {
  portal: "workspace" | "platform";
  institutionSlug?: string | undefined;
  jobId: string;
  resultId: string;
}): string {
  return `${scrapeBasePath(input)}/results/${encodeURIComponent(input.resultId)}/markdown-draft`;
}

function ResultPreview({
  href,
  override,
  onContent,
}: {
  href: string;
  override: string | null;
  onContent: (content: string) => void;
}) {
  const [content, setContent] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (override !== null) return;
    let cancelled = false;
    fetch(href)
      .then(async (response) => {
        if (cancelled) return;
        if (!response.ok) {
          setFailed(true);
          return;
        }
        const text = await response.text();
        setContent(text);
        onContent(text);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [href, override, onContent]);

  const visible = override ?? content;
  if (failed && override === null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t("ui.pratinjau-tidak-dapat-dimuat.d34159e5")}
      </p>
    );
  }
  if (visible === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("ui.memuat-pratinjau.730d77fd")}
      </p>
    );
  }
  return (
    <div className="max-h-96 overflow-auto rounded-lg border border-input bg-background p-3">
      <MarkdownPreview markdown={visible} className="text-sm" />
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
  portal?: "workspace" | "platform" | undefined;
  institutionSlug?: string | undefined;
  jobId: string;
  results: ScrapeResultSummary[];
  discoveries?: ScrapeResultSummary[] | undefined;
  allDiscoveries?: ScrapeResultSummary[] | undefined;
  resultsPage?: PageMeta | undefined;
  discoveriesPage?: PageMeta | undefined;
  paginationBase?: { pathname: string; current: Record<string, string | undefined> };
  onChanged?: ((job: ScrapeJobDetailView) => void) | undefined;
  onReload?: (() => void) | undefined;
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
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const [previewOverride, setPreviewOverride] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftError, setDraftError] = useState<SafeApiError | null>(null);
  const [versionById, setVersionById] = useState<Record<string, string>>({});
  const pageKey = `${String(resultPageNumber)}:${String(discoveryPageNumber)}`;
  const [lastPageKey, setLastPageKey] = useState(pageKey);
  if (lastPageKey !== pageKey) {
    setLastPageKey(pageKey);
    setSelectedIds([]);
    setDiscoverySelected([]);
    setPreviewId(null);
    setPreviewContent(null);
    setPreviewOverride(null);
    setEditingId(null);
    setDraftText("");
    setDraftError(null);
  }

  const preview = contentResults.find((result) => result.id === previewId) ?? null;
  const visiblePreviewContent = previewOverride ?? previewContent;
  const checksumFor = (result: ScrapeResultSummary): string | null =>
    versionById[result.id] ?? result.normalizedChecksum;

  function selectPreview(resultId: string) {
    setEditingId(null);
    setDraftText("");
    setDraftError(null);
    setPreviewContent(null);
    setPreviewOverride(null);
    setPreviewId((current) => (current === resultId ? null : resultId));
  }

  function startEditing() {
    if (!preview || visiblePreviewContent === null) return;
    setEditingId(preview.id);
    setDraftText(visiblePreviewContent);
    setDraftError(null);
  }

  function cancelEditing() {
    setEditingId(null);
    setDraftText("");
    setDraftError(null);
  }

  async function saveDraft() {
    if (!preview) return;
    const expectedChecksum = checksumFor(preview);
    if (!expectedChecksum) {
      setDraftError({
        status: 0,
        code: "CHECKSUM_MISSING",
        message: "Versi Markdown tidak tersedia. Muat ulang halaman lalu coba lagi.",
        fieldErrors: {},
      });
      return;
    }
    setSavingDraft(true);
    setDraftError(null);
    try {
      const response = await fetch(
        markdownDraftHref({ portal, institutionSlug, jobId, resultId: preview.id }),
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            origin: window.location.origin,
          },
          body: JSON.stringify({ markdown: draftText, expectedChecksum }),
        },
      );
      if (!response.ok) await throwSafeApiError(response);
      const saved = savedDraftSchema.parse(await response.json());
      const savedContent = saved.markdown ?? draftText;
      if (typeof saved.checksum === "string") {
        const checksum = saved.checksum;
        setVersionById((current) => ({ ...current, [preview.id]: checksum }));
      }
      setPreviewContent(savedContent);
      setPreviewOverride(savedContent);
      setEditingId(null);
      setDraftError(null);
      setAnnouncement("Draf Markdown tersimpan.");
    } catch (caught) {
      const safe = toSafeError(caught);
      setDraftError(
        safe.code === "WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT"
          ? {
              ...safe,
              message:
                "Reviewer lain telah menyimpan versi baru. Muat ulang halaman untuk memakai versi terbaru.",
            }
          : safe,
      );
    } finally {
      setSavingDraft(false);
    }
  }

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
    const decisions = selectedIds.map((resultId) => {
      const result = contentResults.find((item) => item.id === resultId);
      const checksum = result ? checksumFor(result) : null;
      return {
        resultId,
        decision,
        ...(decision === "approve" && checksum ? { checksum } : {}),
      };
    });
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
      const updatedRaw: unknown = await response.json();
      const updated = updatedRaw === null ? null : scrapeJobDetailViewSchema.parse(updatedRaw);
      setSelectedIds([]);
      setEditingId(null);
      setDraftText("");
      setDraftError(null);
      setPreviewOverride(null);
      setPreviewContent(null);
      setAnnouncement(
        `${String(decisions.length)} hasil ${decision === "approve" ? "disetujui" : "ditolak"}.`,
      );
      if (updated && typeof updated === "object" && typeof updated.id === "string") {
        onChanged?.(updated);
      }
      onReload?.();
    } catch (caught) {
      const safe = toSafeError(caught);
      setError(
        safe.code === "WEB_SCRAPE_REVIEW_VERSION_CONFLICT"
          ? {
              ...safe,
              message:
                "Reviewer lain telah menyimpan versi baru. Muat ulang halaman lalu setujui versi terbaru.",
            }
          : safe,
      );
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
      const result = selectionResultSchema.parse(await response.json());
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
              <EmptyTitle>{t("ui.belum-ada-hasil.b900c246")}</EmptyTitle>
              <EmptyDescription>
                {t("ui.tidak-ada-hasil-yang-tersedia-un.837c8836")}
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
            <CardTitle>{t("ui.review-results.0a1f1c16")}</CardTitle>
            <CardDescription>{t("ui.pilih-hasil-untuk-menyetujui-ata.822513ee")}</CardDescription>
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
                        selectPreview(result.id);
                      }}
                    >
                      {t("ui.preview.f1fbb2b4")}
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
                  {t("ui.media-type.7fe21a63")}
                  <span>{preview.mediaType}</span>
                </p>
                <p className="text-sm">
                  {t("ui.size.3b9cf7a6")}
                  {preview.byteSize ?? 0} bytes
                </p>
                {editingId === preview.id ? (
                  <div className="flex flex-col gap-2">
                    <Textarea
                      aria-label="Markdown hasil scrape"
                      className="min-h-64 font-mono text-sm"
                      value={draftText}
                      onChange={(event) => {
                        setDraftText(event.target.value);
                      }}
                      disabled={savingDraft}
                    />
                    {draftError ? (
                      <p role="alert" className="text-sm text-destructive">
                        {draftError.code}: {draftError.message}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void saveDraft()}
                        disabled={savingDraft || draftText.trim().length === 0}
                      >
                        {t("ui.simpan-draf.5f474a35")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={cancelEditing}
                        disabled={savingDraft}
                      >
                        {t("ui.batal.1433539c")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <ResultPreview
                      key={preview.id}
                      href={artifactHref({
                        portal,
                        institutionSlug,
                        jobId,
                        resultId: preview.id,
                        artifact: "preview",
                      })}
                      override={previewOverride}
                      onContent={setPreviewContent}
                    />
                    {preview.state === "needs_review" ? (
                      <div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={startEditing}
                          disabled={visiblePreviewContent === null}
                        >
                          {t("ui.edit-markdown.2cda3d2a")}
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                onClick={() => void submitDecision("approve")}
                disabled={submitting || selectedIds.length === 0 || editingId !== null}
              >
                {t("ui.approve.7b2c7f14")}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void submitDecision("reject")}
                disabled={submitting || selectedIds.length === 0}
              >
                {t("ui.reject.2b03b592")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {discoveries.length > 0 ? (
        <Card aria-label="Map discoveries">
          <CardHeader>
            <CardTitle>{t("ui.map-discoveries.4290caec")}</CardTitle>
            <CardDescription>{t("ui.salin-atau-unduh-penemuan-lalu-p.54e97cbd")}</CardDescription>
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
                {t("ui.copy-all.24e66b06")}
              </Button>
              <Button type="button" variant="outline" onClick={downloadJson}>
                {t("ui.download-json.d296a30a")}
              </Button>
              <Button
                type="button"
                onClick={() => void submitSelection()}
                disabled={submitting || discoverySelected.length === 0}
              >
                {t("ui.scrape-selected.884ba6ac")}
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
                      {t("ui.open.cf9b7706")}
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
                <p className="text-sm font-medium">{t("ui.pekerjaan-yang-dibuat.e27704bf")}</p>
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

const savedDraftSchema = z.object({
  checksum: z.string().optional(),
  markdown: z.string().optional(),
});

const selectionResultSchema = z.object({
  jobs: z.array(z.object({ id: z.string(), sourceUrl: z.string(), href: z.string() })),
});

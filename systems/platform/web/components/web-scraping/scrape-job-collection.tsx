"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { PageState } from "@/components/admin/page-state";
import { ResourceOwnerFilter } from "@/components/admin/resource-owner-filter";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ACTIVE_JOB_STATES,
  POLL_DELAYS_MS,
  useVisibilityPolling,
} from "@/hooks/use-visibility-polling";
import { hrefWithQuery } from "@/lib/management/query";
import { paginationHref } from "@/lib/management/pagination";
import type {
  CursorPage,
  ScrapeJobCounts,
  ScrapeJobOperation,
  ScrapeJobState,
  ScrapeJobSummary,
} from "@/lib/web-scraping/job-types";
import { scrapeJobSummaryPageSchema } from "@/lib/web-scraping/job-schemas";
import { throwSafeApiError } from "./playground-response";
import type { KnowledgeRouteContext } from "@/components/knowledge/knowledge-route-context";
import { t } from "@/lib/i18n";

export type ScrapeJobCollectionQuery = {
  operation: string | null;
  state: string | null;
  search: string | null;
  cursor: string | null;
  page?: number | undefined;
  pageSize?: number | undefined;
};

const OPERATION_LABELS: Record<ScrapeJobOperation, string> = {
  scrape: "Scrape",
  crawl: "Crawl",
  map: "Map",
};

const STATE_LABELS: Record<ScrapeJobState, string> = {
  queued: "Queued",
  scraping: "Scraping",
  needs_review: "Needs review",
  failed: "Failed",
  cancelled: "Cancelled",
  retrying: "Retrying",
  indexing: "Indexing",
  purging: "Purging",
  completed: "Completed",
};

const STATE_ORDER: ScrapeJobState[] = [
  "queued",
  "scraping",
  "needs_review",
  "failed",
  "cancelled",
  "retrying",
  "indexing",
  "purging",
  "completed",
];

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});

function sourcePath(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.hostname}${path}`;
  } catch {
    return url;
  }
}

function countSummary(counts: ScrapeJobCounts): string {
  const parts: string[] = [];
  if (counts.discovered) parts.push(`${String(counts.discovered)} discovered`);
  if (counts.acquired) parts.push(`${String(counts.acquired)} acquired`);
  if (counts.failed) parts.push(`${String(counts.failed)} failed`);
  if (counts.needsReview) parts.push(`${String(counts.needsReview)} needs review`);
  if (counts.indexing) parts.push(`${String(counts.indexing)} indexing`);
  if (counts.indexed) parts.push(`${String(counts.indexed)} indexed`);
  if (counts.rejected) parts.push(`${String(counts.rejected)} rejected`);
  return parts.join(" · ");
}

export function ScrapeJobCollection({
  institutionSlug,
  routeContext,
  page,
  counts,
  query,
  ownerFilter,
  ownerOptions,
}: {
  institutionSlug?: string | undefined;
  routeContext?: KnowledgeRouteContext | undefined;
  page: CursorPage<ScrapeJobSummary>;
  counts: Record<ScrapeJobState, number>;
  query?: ScrapeJobCollectionQuery | null | undefined;
  ownerFilter?: string | undefined;
  ownerOptions?: Array<{ value: string; label: string }> | undefined;
}) {
  const pathname = usePathname();
  const queryRef = useRef(query ?? null);
  useEffect(() => {
    queryRef.current = query ?? null;
  }, [query]);

  const [viewState, setViewState] = useState<{
    page: CursorPage<ScrapeJobSummary>;
    view: CursorPage<ScrapeJobSummary> | null;
    pollingData: CursorPage<ScrapeJobSummary> | null;
  }>({ page, view: null, pollingData: null });
  const display = viewState.page === page && viewState.view !== null ? viewState.view : page;
  const active = display.items.some((item) => ACTIVE_JOB_STATES.has(item.state));
  const showOwner = ownerOptions !== undefined;

  const polling = useVisibilityPolling<CursorPage<ScrapeJobSummary>>({
    enabled: active,
    resetKey: page,
    fetcher: useCallback(
      async (signal) => {
        const current = queryRef.current;
        const params = new URLSearchParams();
        if (current?.operation) params.set("operation", current.operation);
        if (current?.state) params.set("state", current.state);
        if (current?.search) params.set("search", current.search);
        if (current?.cursor) params.set("cursor", current.cursor);
        if (current?.page !== undefined) {
          params.set("mode", "numbered");
          params.set("page", String(current.page));
        }
        if (current?.pageSize) params.set("pageSize", String(current.pageSize));
        if (ownerFilter) params.set("owner", ownerFilter);
        const serialized = params.toString();
        const response = await fetch(
          `${routeContext?.apiBasePath.replace(/\/knowledge$/, "") ?? `/api/workspaces/${encodeURIComponent(institutionSlug ?? "")}`}/scrape-jobs${serialized ? `?${serialized}` : ""}`,
          { signal, cache: "no-store" },
        );
        if (!response.ok) await throwSafeApiError(response);
        return scrapeJobSummaryPageSchema.parse(await response.json());
      },
      [institutionSlug, routeContext, ownerFilter],
    ),
    fingerprint: useCallback(
      (next: CursorPage<ScrapeJobSummary>) =>
        JSON.stringify(
          next.items.map((item) => `${item.id}:${item.state}:${item.updatedAt}`).join("|"),
        ),
      [],
    ),
    delaysMs: POLL_DELAYS_MS,
  });

  if (viewState.page !== page) {
    setViewState({ page, view: null, pollingData: polling.data });
  } else if (polling.data !== viewState.pollingData) {
    setViewState({
      page,
      view: polling.data ?? viewState.view,
      pollingData: polling.data,
    });
  }

  const current: Record<string, string | undefined> = {
    operation: query?.operation ?? undefined,
    state: query?.state ?? undefined,
    search: query?.search ?? undefined,
    ...(query?.page !== undefined ? { page: String(query.page) } : {}),
  };
  const showNumberedPagination = display.page !== undefined && display.totalItems !== undefined;

  const detailHref = (id: string) =>
    routeContext
      ? `${routeContext.basePath}/web-scraping/jobs/${id}`
      : `/workspace/${String(institutionSlug)}/knowledge/web-scraping/jobs/${id}`;

  const table = (
    <Table aria-label="Scrape jobs">
      <TableHeader>
        <TableRow>
          <TableHead>{t("ui.operation.430d3207")}</TableHead>
          <TableHead>{t("ui.source.6da13add")}</TableHead>
          {showOwner ? <TableHead>{t("ui.pemilik.be44a1e5")}</TableHead> : null}
          <TableHead>{t("ui.state.a7250206")}</TableHead>
          <TableHead>{t("ui.counts.35ecb603")}</TableHead>
          <TableHead>{t("ui.attempts.5a29585e")}</TableHead>
          <TableHead>{t("ui.created.accf40c8")}</TableHead>
          <TableHead>{t("ui.updated.f2f8570d")}</TableHead>
          <TableHead>
            <span className="sr-only">{t("ui.detail.7c9a7c06")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {display.items.map((item) => (
          <TableRow key={item.id}>
            <TableCell>{OPERATION_LABELS[item.operation]}</TableCell>
            <TableCell className="max-w-64 truncate" title={item.sourceUrl}>
              {sourcePath(item.sourceUrl)}
            </TableCell>
            {showOwner ? (
              <TableCell>
                <ResourceOwnerLabel owner={item.owner} />
              </TableCell>
            ) : null}
            <TableCell>
              <Badge variant="outline">{STATE_LABELS[item.state]}</Badge>
            </TableCell>
            <TableCell className="text-sm text-muted-foreground">
              {countSummary(item.counts)}
            </TableCell>
            <TableCell>{item.attemptCount}</TableCell>
            <TableCell>{dateTimeFormatter.format(new Date(item.createdAt))}</TableCell>
            <TableCell>{dateTimeFormatter.format(new Date(item.updatedAt))}</TableCell>
            <TableCell>
              <Link
                className={buttonVariants({ size: "sm", variant: "outline" })}
                href={detailHref(item.id)}
              >
                {t("ui.detail.7c9a7c06")}
              </Link>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  const cards = (
    <div className="flex flex-col gap-3">
      {display.items.map((item) => (
        <Card key={item.id}>
          <CardHeader>
            <CardTitle>
              <Link
                className="text-primary underline underline-offset-4"
                href={detailHref(item.id)}
              >
                {sourcePath(item.sourceUrl)}
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2 text-sm">
            <span>{t("ui.operation.430d3207")}</span>
            <span>{OPERATION_LABELS[item.operation]}</span>
            {showOwner ? (
              <>
                <span>{t("ui.pemilik.be44a1e5")}</span>
                <span>
                  <ResourceOwnerLabel owner={item.owner} />
                </span>
              </>
            ) : null}
            <span>{t("ui.state.a7250206")}</span>
            <span>{STATE_LABELS[item.state]}</span>
            <span>{t("ui.counts.35ecb603")}</span>
            <span>{countSummary(item.counts)}</span>
            <span>{t("ui.attempts.5a29585e")}</span>
            <span>{item.attemptCount}</span>
            <span>{t("ui.created.accf40c8")}</span>
            <span>{dateTimeFormatter.format(new Date(item.createdAt))}</span>
            <span>{t("ui.updated.f2f8570d")}</span>
            <span>{dateTimeFormatter.format(new Date(item.updatedAt))}</span>
          </CardContent>
        </Card>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <CollectionToolbar
        search={query?.search ?? ""}
        searchLabel="Cari pekerjaan"
        filters={
          <>
            {showOwner ? (
              <ResourceOwnerFilter owner={ownerFilter} ownerOptions={ownerOptions} />
            ) : null}
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              {t("ui.operation.430d3207")}
              <select
                name="operation"
                defaultValue={query?.operation ?? ""}
                className="flex h-9 w-44 rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors"
              >
                <option value="">{t("ui.all-operations.4dd3a4e6")}</option>
                <option value="scrape">{t("ui.scrape.f5440146")}</option>
                <option value="crawl">{t("ui.crawl.04a99fa9")}</option>
                <option value="map">{t("ui.map.ab478f3e")}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              {t("ui.state.a7250206")}
              <select
                name="state"
                defaultValue={query?.state ?? ""}
                className="flex h-9 w-44 rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors"
              >
                <option value="">{t("ui.all-states.1740d808")}</option>
                {STATE_ORDER.map((state) => (
                  <option key={state} value={state}>
                    {STATE_LABELS[state]}
                  </option>
                ))}
              </select>
            </label>
          </>
        }
      />
      <div role="group" aria-label="Counts by state" className="flex flex-wrap gap-2">
        {STATE_ORDER.filter((state) => counts[state] > 0).map((state) => (
          <Link
            key={state}
            href={hrefWithQuery(pathname, current, {
              state: state === query?.state ? null : state,
              cursor: null,
              page: null,
            })}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-input px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {STATE_LABELS[state]} {counts[state]}
          </Link>
        ))}
      </div>
      {display.items.length === 0 ? (
        <PageState
          kind="empty"
          title="Belum ada pekerjaan"
          description="Mulai pekerjaan Scrape, Crawl, atau Map di panel atas untuk melihatnya di sini."
        />
      ) : (
        <ResponsiveCollection label="Scrape jobs" table={table} cards={cards} />
      )}
      {showNumberedPagination ? (
        <NumberedPagination
          page={display.page ?? 1}
          pageSize={display.pageSize ?? query?.pageSize ?? 25}
          totalItems={display.totalItems ?? 0}
          hrefForPage={(target) => paginationHref(pathname, current, "page", target)}
        />
      ) : (
        <CursorPagination
          previousHref={null}
          nextHref={
            display.nextCursor
              ? hrefWithQuery(pathname, current, {
                  cursor: display.nextCursor,
                  page: null,
                })
              : null
          }
        />
      )}
    </div>
  );
}

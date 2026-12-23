"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { paginationHref, type PageMeta } from "@/lib/management/pagination";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertCircle } from "lucide-react";
import type {
  KnowledgeItemLink,
  SafeFailure,
  ScrapeJobAttemptSummary,
  ScrapeJobCounts,
  ScrapeJobDetailView,
  ScrapeJobState,
} from "@/lib/web-scraping/job-types";
import { ScrapeJobActions } from "./scrape-job-actions";
import { JobResultReview } from "./job-result-review";
import { t } from "@/lib/i18n";

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});

function pageMetaOf(
  page:
    | {
        page?: number | undefined;
        pageSize?: number | undefined;
        totalItems?: number | undefined;
        totalPages?: number | undefined;
      }
    | undefined,
): PageMeta | undefined {
  if (
    !page ||
    page.page === undefined ||
    page.pageSize === undefined ||
    page.totalItems === undefined
  ) {
    return undefined;
  }
  return {
    page: page.page,
    pageSize: page.pageSize,
    totalItems: page.totalItems,
    totalPages: page.totalPages ?? Math.max(1, Math.ceil(page.totalItems / page.pageSize)),
  };
}

function JobProgress({ state, counts }: { state: ScrapeJobState; counts: ScrapeJobCounts }) {
  const total =
    counts.discovered +
    counts.acquired +
    counts.failed +
    counts.needsReview +
    counts.indexing +
    counts.indexed +
    counts.rejected;
  const progress =
    total > 0 ? Math.round(((counts.indexed + counts.rejected + counts.failed) / total) * 100) : 0;
  const parts: string[] = [];
  if (counts.discovered) parts.push(`${String(counts.discovered)} discovered`);
  if (counts.acquired) parts.push(`${String(counts.acquired)} acquired`);
  if (counts.failed) parts.push(`${String(counts.failed)} failed`);
  if (counts.needsReview) parts.push(`${String(counts.needsReview)} needs review`);
  if (counts.indexing) parts.push(`${String(counts.indexing)} indexing`);
  if (counts.indexed) parts.push(`${String(counts.indexed)} indexed`);
  if (counts.rejected) parts.push(`${String(counts.rejected)} rejected`);
  return (
    <Card aria-label="Job progress">
      <CardHeader>
        <CardTitle>{t("ui.progress.1b90271d")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Badge>{state}</Badge>
        <Progress value={progress} />
        <p className="text-sm text-muted-foreground">
          {parts.length > 0 ? parts.join(" · ") : "0 hasil"}
        </p>
      </CardContent>
    </Card>
  );
}

function SafeFailureAlert({ failure }: { failure: SafeFailure }) {
  return (
    <Alert role="alert" variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{failure.code}</AlertTitle>
      <AlertDescription>{failure.summary}</AlertDescription>
    </Alert>
  );
}

function AttemptHistory({ attempts }: { attempts: ScrapeJobAttemptSummary[] }) {
  if (attempts.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.attempts.5a29585e")}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-2">
          {attempts.map((attempt) => (
            <li
              key={attempt.id}
              className="flex flex-wrap items-center gap-3 rounded-lg border border-input px-3 py-2 text-sm"
            >
              <span className="font-medium">
                {t("ui.attempt.b859b531")}
                {attempt.attempt}
              </span>
              <Badge variant="outline">{attempt.state}</Badge>
              {attempt.failure ? (
                <span className="text-xs text-destructive">{attempt.failure.code}</span>
              ) : null}
              <span className="ml-auto text-xs text-muted-foreground">
                {attempt.startedAt ? dateTimeFormatter.format(new Date(attempt.startedAt)) : "—"}
                {attempt.completedAt
                  ? ` → ${dateTimeFormatter.format(new Date(attempt.completedAt))}`
                  : ""}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function KnowledgeItemLinks({ links }: { links: KnowledgeItemLink[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.knowledge-items.38851c0d")}</CardTitle>
        <CardDescription>{t("ui.hasil-terindeks-tersedia-sebagai.9c66db53")}</CardDescription>
      </CardHeader>
      <CardContent>
        {links.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("ui.belum-ada-knowledge-items.e9faa007")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {links.map((link) => (
              <li key={link.sourceId} className="flex items-center gap-2 text-sm">
                <Link
                  className="min-w-0 flex-1 truncate text-primary underline underline-offset-4"
                  href={link.href}
                >
                  {link.title}
                </Link>
                <Badge variant="outline">
                  {link.publicationState === "published" ? "Published" : "Unpublished"}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function ScrapeJobDetail({
  portal = "workspace",
  institutionSlug,
  job,
  paginationBase,
}: {
  portal?: "workspace" | "platform" | undefined;
  institutionSlug?: string | undefined;
  job: ScrapeJobDetailView;
  paginationBase?: { pathname: string; current: Record<string, string | undefined> };
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [sourceJob, setSourceJob] = useState(job);
  const [current, setCurrent] = useState(job);
  if (sourceJob !== job) {
    setSourceJob(job);
    setCurrent(job);
  }
  const basePathname = paginationBase?.pathname ?? pathname;
  const currentQuery = paginationBase?.current ?? {};
  const attemptsPage = pageMetaOf(current.attemptsPage);
  const knowledgeLinksPage = pageMetaOf(current.knowledgeLinksPage);
  const resultsPage = pageMetaOf(current.resultsPage ?? current.results);
  const discoveriesPage = pageMetaOf(current.discoveriesPage ?? current.discoveries);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("ui.scrape-job.f0087081")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-1 text-sm">
          <p className="min-w-0 truncate">{current.sourceUrl}</p>
          <p>
            {t("ui.created.05e8fd69")}
            <span>{dateTimeFormatter.format(new Date(current.createdAt))}</span>
          </p>
          <p>
            {t("ui.updated.c95815a0")}
            <span>{dateTimeFormatter.format(new Date(current.updatedAt))}</span>
          </p>
          <p>{current.attemptCount} attempts</p>
          {current.optionsPurgedAt ? (
            <p>
              {t("ui.options-purged.0028bb5c")}{" "}
              <span>{dateTimeFormatter.format(new Date(current.optionsPurgedAt))}</span>
            </p>
          ) : null}
        </CardContent>
      </Card>
      <JobProgress state={current.state} counts={current.counts} />
      {current.failure ? <SafeFailureAlert failure={current.failure} /> : null}
      <ScrapeJobActions
        portal={portal}
        institutionSlug={institutionSlug}
        job={current}
        onChanged={setCurrent}
      />
      <AttemptHistory attempts={current.attempts} />
      {attemptsPage && attemptsPage.totalItems > attemptsPage.pageSize ? (
        <NumberedPagination
          page={attemptsPage.page}
          pageSize={attemptsPage.pageSize}
          totalItems={attemptsPage.totalItems}
          hrefForPage={(page) => paginationHref(basePathname, currentQuery, "attemptsPage", page)}
          label="Navigasi halaman percobaan"
        />
      ) : null}
      <JobResultReview
        portal={portal}
        institutionSlug={institutionSlug}
        jobId={current.id}
        results={current.results.items}
        discoveries={current.discoveries?.items}
        allDiscoveries={current.allDiscoveries}
        resultsPage={resultsPage}
        discoveriesPage={discoveriesPage}
        paginationBase={{ pathname: basePathname, current: currentQuery }}
        onChanged={setCurrent}
        onReload={() => {
          if (typeof router.refresh === "function") router.refresh();
        }}
      />
      <KnowledgeItemLinks links={current.knowledgeLinks} />
      {knowledgeLinksPage && knowledgeLinksPage.totalItems > knowledgeLinksPage.pageSize ? (
        <NumberedPagination
          page={knowledgeLinksPage.page}
          pageSize={knowledgeLinksPage.pageSize}
          totalItems={knowledgeLinksPage.totalItems}
          hrefForPage={(page) =>
            paginationHref(basePathname, currentQuery, "knowledgeLinksPage", page)
          }
          label="Navigasi halaman tautan Knowledge"
        />
      ) : null}
    </div>
  );
}

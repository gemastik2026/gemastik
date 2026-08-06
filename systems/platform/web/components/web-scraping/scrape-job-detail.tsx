"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });

function JobProgress({ state, counts }: { state: ScrapeJobState; counts: ScrapeJobCounts }) {
  const total = counts.discovered + counts.acquired + counts.failed
    + counts.needsReview + counts.indexing + counts.indexed + counts.rejected;
  const progress = total > 0 ? Math.round(((counts.indexed + counts.rejected + counts.failed) / total) * 100) : 0;
  const parts: string[] = [];
  if (counts.discovered) parts.push(`${counts.discovered} discovered`);
  if (counts.acquired) parts.push(`${counts.acquired} acquired`);
  if (counts.failed) parts.push(`${counts.failed} failed`);
  if (counts.needsReview) parts.push(`${counts.needsReview} needs review`);
  if (counts.indexing) parts.push(`${counts.indexing} indexing`);
  if (counts.indexed) parts.push(`${counts.indexed} indexed`);
  if (counts.rejected) parts.push(`${counts.rejected} rejected`);
  return (
    <Card aria-label="Job progress">
      <CardHeader>
        <CardTitle>Progress</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Badge>{state}</Badge>
        <Progress value={progress} />
        <p className="text-sm text-muted-foreground">{parts.length > 0 ? parts.join(" · ") : "0 hasil"}</p>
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
        <CardTitle>Attempts</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-2">
          {attempts.map((attempt) => (
            <li key={attempt.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-input px-3 py-2 text-sm">
              <span className="font-medium">Attempt {attempt.attempt}</span>
              <Badge variant="outline">{attempt.state}</Badge>
              {attempt.failure ? <span className="text-xs text-destructive">{attempt.failure.code}</span> : null}
              <span className="ml-auto text-xs text-muted-foreground">
                {attempt.startedAt ? dateTimeFormatter.format(new Date(attempt.startedAt)) : "—"}
                {attempt.completedAt ? ` → ${dateTimeFormatter.format(new Date(attempt.completedAt))}` : ""}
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
        <CardTitle>Knowledge Items</CardTitle>
        <CardDescription>Hasil terindeks tersedia sebagai Knowledge Items.</CardDescription>
      </CardHeader>
      <CardContent>
        {links.length === 0 ? (
          <p className="text-sm text-muted-foreground">Belum ada Knowledge Items.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {links.map((link) => (
              <li key={link.sourceId} className="flex items-center gap-2 text-sm">
                <Link className="min-w-0 flex-1 truncate text-primary underline underline-offset-4" href={link.href}>{link.title}</Link>
                <Badge variant="outline">{link.publicationState === "published" ? "Published" : "Unpublished"}</Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function ScrapeJobDetail({ portal = "workspace", institutionSlug, job }: {
  portal?: "workspace" | "platform";
  institutionSlug?: string;
  job: ScrapeJobDetailView;
}) {
  const [current, setCurrent] = useState(job);
  useEffect(() => {
    // The parent refresh replaces the server snapshot; reset the local action
    // view to that snapshot before the next user action.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCurrent(job);
  }, [job]);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Scrape job</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-1 text-sm">
          <p className="min-w-0 truncate">{current.sourceUrl}</p>
          <p>Created <span>{dateTimeFormatter.format(new Date(current.createdAt))}</span></p>
          <p>Updated <span>{dateTimeFormatter.format(new Date(current.updatedAt))}</span></p>
          <p>{current.attemptCount} attempts</p>
          {current.optionsPurgedAt ? <p>Options purged <span>{dateTimeFormatter.format(new Date(current.optionsPurgedAt))}</span></p> : null}
        </CardContent>
      </Card>
      <JobProgress state={current.state} counts={current.counts} />
      {current.failure ? <SafeFailureAlert failure={current.failure} /> : null}
      <ScrapeJobActions portal={portal} institutionSlug={institutionSlug} job={current} onChanged={setCurrent} />
      <AttemptHistory attempts={current.attempts} />
      <JobResultReview portal={portal} institutionSlug={institutionSlug} jobId={current.id} results={current.results.items} onChanged={setCurrent} />
      <KnowledgeItemLinks links={current.knowledgeLinks} />
    </div>
  );
}

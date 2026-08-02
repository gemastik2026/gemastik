"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScrapeJobDetailView } from "@/lib/web-scraping/job-types";
import {
  ACTIVE_JOB_STATES,
  POLL_DELAYS_MS,
  useVisibilityPolling,
  type VisibilityPollingResult,
} from "@/hooks/use-visibility-polling";
import { readSafeApiError } from "./playground-response";

function fingerprint(value: ScrapeJobDetailView): string {
  return JSON.stringify({
    state: value.state,
    counts: value.counts,
    updatedAt: value.updatedAt,
  });
}

export function useScrapeJobPolling(input: {
  institutionSlug: string;
  jobId: string | null;
  initial: ScrapeJobDetailView | null;
}): VisibilityPollingResult<ScrapeJobDetailView> {
  const { institutionSlug, jobId, initial } = input;
  const jobIdRef = useRef(jobId);
  jobIdRef.current = jobId;

  const [view, setView] = useState<ScrapeJobDetailView | null>(initial);
  const initialId = initial?.id ?? null;
  useEffect(() => {
    setView(initial);
  }, [initialId, jobId]);

  const enabled = jobId !== null && view !== null && ACTIVE_JOB_STATES.has(view.state);

  const polling = useVisibilityPolling<ScrapeJobDetailView>({
    enabled,
    fetcher: useCallback(async (signal) => {
      const currentJobId = jobIdRef.current;
      if (currentJobId === null) throw new Error("No job to poll.");
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(institutionSlug)}/scrape-jobs/${encodeURIComponent(currentJobId)}`,
        { signal, cache: "no-store" },
      );
      if (!response.ok) throw await readSafeApiError(response);
      return await response.json() as ScrapeJobDetailView;
    }, [institutionSlug]),
    fingerprint: useCallback(fingerprint, []),
    delaysMs: POLL_DELAYS_MS,
  });

  useEffect(() => {
    if (polling.data !== null && polling.data.id === jobId) {
      setView(polling.data);
    }
  }, [polling.data, jobId]);

  return { data: view, error: polling.error, refresh: polling.refresh };
}

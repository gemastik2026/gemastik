"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScrapeJobDetailView } from "@/lib/web-scraping/job-types";
import {
  ACTIVE_JOB_STATES,
  POLL_DELAYS_MS,
  useVisibilityPolling,
  type VisibilityPollingResult,
} from "@/hooks/use-visibility-polling";
import { throwSafeApiError } from "./playground-response";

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
  apiBasePath?: string;
}): VisibilityPollingResult<ScrapeJobDetailView> {
  const { institutionSlug, jobId, initial, apiBasePath } = input;
  const basePath =
    apiBasePath ?? `/api/workspaces/${encodeURIComponent(institutionSlug)}/scrape-jobs`;
  const jobIdRef = useRef(jobId);
  useEffect(() => {
    jobIdRef.current = jobId;
  }, [jobId]);

  const [view, setView] = useState<ScrapeJobDetailView | null>(initial);
  const initialId = initial?.id ?? null;
  useEffect(() => {
    // A route change replaces the server snapshot used as the polling base.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setView(initial);
    // The snapshot object is recreated by the server component on every render;
    // keying on its identity would clobber in-flight polling state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialId, jobId]);

  const enabled = jobId !== null && view !== null && ACTIVE_JOB_STATES.has(view.state);

  const polling = useVisibilityPolling<ScrapeJobDetailView>({
    enabled,
    fetcher: useCallback(
      async (signal) => {
        const currentJobId = jobIdRef.current;
        if (currentJobId === null) throw new Error("No job to poll.");
        const response = await fetch(`${basePath}/${encodeURIComponent(currentJobId)}`, {
          signal,
          cache: "no-store",
        });
        if (!response.ok) await throwSafeApiError(response);
        return (await response.json()) as ScrapeJobDetailView;
      },
      [basePath],
    ),
    fingerprint: useCallback((value) => fingerprint(value), []),
    delaysMs: POLL_DELAYS_MS,
  });

  useEffect(() => {
    if (polling.data !== null && polling.data.id === jobId) {
      // This state mirrors the async polling subscription result.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setView(polling.data);
    }
  }, [polling.data, jobId]);

  return { data: view, error: polling.error, refresh: polling.refresh };
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScrapeJobDetailView } from "@/lib/web-scraping/job-types";
import { scrapeJobDetailViewSchema } from "@/lib/web-scraping/job-schemas";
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
  apiBasePath?: string | undefined;
}): VisibilityPollingResult<ScrapeJobDetailView> {
  const { institutionSlug, jobId, initial, apiBasePath } = input;
  const basePath =
    apiBasePath ?? `/api/workspaces/${encodeURIComponent(institutionSlug)}/scrape-jobs`;
  const jobIdRef = useRef(jobId);
  useEffect(() => {
    jobIdRef.current = jobId;
  }, [jobId]);

  const initialId = initial?.id ?? null;
  const resetKey = `${jobId ?? ""}:${initialId ?? ""}`;
  const [viewState, setViewState] = useState<{
    key: string;
    view: ScrapeJobDetailView | null;
    pollingData: ScrapeJobDetailView | null;
  }>({ key: resetKey, view: initial, pollingData: null });
  const view = viewState.key === resetKey ? viewState.view : initial;

  const enabled = jobId !== null && view !== null && ACTIVE_JOB_STATES.has(view.state);

  const polling = useVisibilityPolling<ScrapeJobDetailView>({
    enabled,
    resetKey,
    fetcher: useCallback(
      async (signal) => {
        const currentJobId = jobIdRef.current;
        if (currentJobId === null) throw new Error("No job to poll.");
        const response = await fetch(`${basePath}/${encodeURIComponent(currentJobId)}`, {
          signal,
          cache: "no-store",
        });
        if (!response.ok) await throwSafeApiError(response);
        return scrapeJobDetailViewSchema.parse(await response.json());
      },
      [basePath],
    ),
    fingerprint: useCallback((value) => fingerprint(value), []),
    delaysMs: POLL_DELAYS_MS,
  });

  if (viewState.key !== resetKey) {
    setViewState({ key: resetKey, view: initial, pollingData: polling.data });
  } else if (polling.data !== viewState.pollingData) {
    setViewState({
      key: resetKey,
      view: polling.data !== null && polling.data.id === jobId ? polling.data : viewState.view,
      pollingData: polling.data,
    });
  }

  return {
    data: viewState.key === resetKey ? viewState.view : initial,
    error: polling.error,
    refresh: polling.refresh,
  };
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SafeApiError } from "@/components/web-scraping/playground-response";

export const POLL_DELAYS_MS = [1_000, 1_500, 2_500, 4_000, 8_000] as const;
export const ACTIVE_JOB_STATES = new Set(["queued", "scraping", "retrying", "indexing", "purging"]);

export type VisibilityPollingResult<T> = {
  data: T | null;
  error: SafeApiError | null;
  refresh: () => void;
};

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isSafeApiError(value: unknown): value is SafeApiError {
  return typeof value === "object" && value !== null && "code" in value && "message" in value;
}

function toSafeError(error: unknown): SafeApiError {
  if (isSafeApiError(error)) return error;
  return {
    status: 0,
    code: "REQUEST_FAILED",
    message: error instanceof Error ? error.message : "Request failed.",
    fieldErrors: {},
  };
}

export function useVisibilityPolling<T>(input: {
  enabled: boolean;
  fetcher: (signal: AbortSignal) => Promise<T>;
  fingerprint: (value: T) => string;
  delaysMs: readonly number[];
  resetKey?: unknown | undefined;
}): VisibilityPollingResult<T> {
  const { enabled, fetcher, fingerprint, delaysMs, resetKey } = input;
  const [dataState, setDataState] = useState<{ key: unknown; value: T } | null>(null);
  const [errorState, setErrorState] = useState<{
    key: unknown;
    value: SafeApiError;
  } | null>(null);
  const refreshRef = useRef<() => void>(() => {});

  const fetcherRef = useRef(fetcher);
  const fingerprintRef = useRef(fingerprint);
  const delaysRef = useRef(delaysMs);
  useEffect(() => {
    fetcherRef.current = fetcher;
    fingerprintRef.current = fingerprint;
    delaysRef.current = delaysMs;
  }, [delaysMs, fetcher, fingerprint]);

  useEffect(() => {
    if (!enabled) return;

    const key = resetKey;
    let cancelled = false;
    const isCancelled = () => cancelled;
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let delayIndex = 0;
    let lastFingerprint: string | null = null;
    let paused = typeof document !== "undefined" ? document.hidden : false;

    function schedule() {
      if (isCancelled()) return;
      const delays = delaysRef.current;
      const cappedIndex = Math.min(delayIndex, Math.max(delays.length - 1, 0));
      timer = setTimeout(() => {
        timer = null;
        void poll();
      }, delays[cappedIndex] ?? 1_000);
    }

    async function poll() {
      if (isCancelled() || paused) return;
      if (controller) controller.abort();
      const current = new AbortController();
      controller = current;
      try {
        const value = await fetcherRef.current(current.signal);
        if (isCancelled() || current.signal.aborted) return;
        const nextFingerprint = fingerprintRef.current(value);
        delayIndex =
          lastFingerprint !== null && nextFingerprint === lastFingerprint
            ? Math.min(delayIndex + 1, delaysRef.current.length - 1)
            : 0;
        lastFingerprint = nextFingerprint;
        setDataState({ key, value });
        setErrorState(null);
      } catch (caught) {
        if (isCancelled() || current.signal.aborted || isAbortError(caught)) return;
        setErrorState({ key, value: toSafeError(caught) });
      }
      if (isCancelled()) return;
      schedule();
    }

    function handleVisibilityChange() {
      paused = typeof document !== "undefined" && document.hidden;
      if (!paused) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        void poll();
      }
    }

    function refresh() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void poll();
    }
    refreshRef.current = refresh;

    document.addEventListener("visibilitychange", handleVisibilityChange);
    void poll();

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      if (controller) controller.abort();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled, resetKey]);

  const refresh = useCallback(() => {
    refreshRef.current();
  }, []);

  return {
    data: dataState !== null && dataState.key === resetKey ? dataState.value : null,
    error: errorState !== null && errorState.key === resetKey ? errorState.value : null,
    refresh,
  };
}

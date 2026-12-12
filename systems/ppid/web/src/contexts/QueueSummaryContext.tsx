/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { apiFetch, AUTH_UNAUTHORIZED_EVENT } from "@/lib/api";
import type { DashboardStats } from "@/types/api";

interface QueueSummaryContextValue {
  /** `null` means the summary is unavailable, so queue counters are hidden. */
  summary: DashboardStats | null;
  loading: boolean;
  error: string | null;
  /** Reload the summary after a decision or response succeeds. */
  refresh: () => void;
  /** Drop the cached summary when the session ends. */
  clear: () => void;
}

const QueueSummaryContext = createContext<QueueSummaryContextValue | null>(null);

export function QueueSummaryProvider({ children }: { children: React.ReactNode }) {
  const [summary, setSummary] = useState<DashboardStats | null>(null);
  const [loadedKey, setLoadedKey] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const loading = loadedKey !== refreshKey;

  useEffect(() => {
    const controller = new AbortController();
    const key = refreshKey;

    apiFetch<DashboardStats>("/api/admin/dashboard/summary", { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        setSummary(next);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        // A failed summary must never block navigation or the collection pages.
        setSummary(null);
        setError(caught instanceof Error ? caught.message : "Ringkasan antrean tidak tersedia.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedKey(key);
      });

    return () => {
      controller.abort();
    };
  }, [refreshKey]);

  useEffect(() => {
    const clearExpiredSession = () => {
      setSummary(null);
      setError(null);
    };
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, clearExpiredSession);
    return () => {
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, clearExpiredSession);
    };
  }, []);

  const refresh = useCallback(() => {
    setRefreshKey((value) => value + 1);
  }, []);

  const clear = useCallback(() => {
    setSummary(null);
    setError(null);
  }, []);

  const value = useMemo<QueueSummaryContextValue>(
    () => ({ summary, loading, error, refresh, clear }),
    [summary, loading, error, refresh, clear],
  );

  return <QueueSummaryContext.Provider value={value}>{children}</QueueSummaryContext.Provider>;
}

/**
 * Returns the shared queue summary when rendered inside the admin layout, or `null` when a page
 * is rendered on its own (for example in focused unit tests).
 */
export function useQueueSummaryOptional(): QueueSummaryContextValue | null {
  return useContext(QueueSummaryContext);
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch, AUTH_UNAUTHORIZED_EVENT } from "@/lib/api";
import { dashboardStatsSchema } from "@/lib/schemas";
import type { DashboardStats } from "@/types/api";
import {
  QueueSummaryContext,
  type QueueSummaryContextValue,
} from "@/contexts/queue-summary-context";

export function QueueSummaryProvider({ children }: { children: React.ReactNode }) {
  const [summary, setSummary] = useState<DashboardStats | null>(null);
  const [loadedKey, setLoadedKey] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const loading = loadedKey !== refreshKey;

  useEffect(() => {
    const controller = new AbortController();
    const key = refreshKey;

    apiFetch("/api/admin/dashboard/summary", { signal: controller.signal })
      .then((value) => {
        const next = dashboardStatsSchema.parse(value);
        if (controller.signal.aborted) return;
        setSummary(next);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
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

import { useEffect, useMemo, useState } from "react";

export function durationSeconds(
  start: string | null | undefined,
  end: string | null | undefined,
): number | null {
  if (!start || !end) return null;
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
  return Math.max(0, (endMs - startMs) / 1000);
}

export function formatDuration(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(totalSeconds)) {
    return "Tidak tercatat";
  }
  const safeSeconds = Math.max(0, totalSeconds);
  if (safeSeconds < 60) return "<1 menit";
  const roundedMinutes = Math.round(safeSeconds / 60);
  const days = Math.floor(roundedMinutes / (24 * 60));
  const hours = Math.floor((roundedMinutes % (24 * 60)) / 60);
  const minutes = roundedMinutes % 60;
  return [
    days > 0 ? `${String(days)} hari` : null,
    hours > 0 ? `${String(hours)} jam` : null,
    minutes > 0 ? `${String(minutes)} menit` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  return now;
}

export function useServerNow(serverNow: string | null | undefined): number {
  const now = useMinuteTick();
  const anchor = useMemo(() => {
    const parsed = serverNow ? new Date(serverNow).getTime() : Number.NaN;
    const localMs = Date.now();
    return {
      serverMs: Number.isNaN(parsed) ? localMs : parsed,
      localMs,
    };
  }, [serverNow]);
  return anchor.serverMs + Math.max(0, now - anchor.localMs);
}

import { useEffect, useState } from "react";

/**
 * Durasi kalender 24 jam dalam detik. Nilai mentah dipakai untuk perhitungan;
 * pembulatan hanya terjadi saat ditampilkan.
 */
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

/** Memicu render ulang setiap menit agar durasi berjalan tetap akurat. */
export function useMinuteTick(): number {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setTick((value) => value + 1);
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  return tick;
}

/**
 * Waktu "sekarang" yang berjangkar pada waktu server saat data dimuat, lalu
 * berjalan dengan jam perangkat. Tidak ada penulisan ke database.
 */
export function useServerNow(serverNow: string | null | undefined): number {
  useMinuteTick();
  const [anchor, setAnchor] = useState(() => ({
    serverMs: serverNow ? new Date(serverNow).getTime() : Date.now(),
    localMs: Date.now(),
  }));

  useEffect(() => {
    const parsed = serverNow ? new Date(serverNow).getTime() : Number.NaN;
    setAnchor({
      serverMs: Number.isNaN(parsed) ? Date.now() : parsed,
      localMs: Date.now(),
    });
  }, [serverNow]);

  return anchor.serverMs + (Date.now() - anchor.localMs);
}

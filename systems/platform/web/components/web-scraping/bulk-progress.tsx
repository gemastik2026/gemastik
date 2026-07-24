"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Progress } from "@/components/ui/progress";

export function BulkProgress({ operationId, total, succeeded, failed }: {
  operationId: string;
  total: number;
  succeeded: number;
  failed: number;
}) {
  const router = useRouter();
  const done = succeeded + failed;
  const isActive = done < total;

  useEffect(() => {
    if (!isActive) return;
    const id = window.setInterval(() => router.refresh(), 1_500);
    return () => window.clearInterval(id);
  }, [isActive, router]);

  return <div className="rounded-lg border p-4">
    <p className="text-sm font-medium">Bulk Operation: {operationId.slice(0, 8)}…</p>
    <Progress value={total > 0 ? (done / total) * 100 : 0} className="mt-2" />
    <p className="mt-1 text-xs text-muted-foreground">{done}/{total} · {succeeded} succeeded · {failed} failed</p>
  </div>;
}

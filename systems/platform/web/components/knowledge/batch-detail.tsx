"use client";

import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/admin/status-badge";
import type { KnowledgeBatchDetail } from "@/lib/knowledge/types";

export function BatchDetail({ detail }: { detail: KnowledgeBatchDetail }) {
  const [polling, setPolling] = useState(false);
  const hasActiveJobs = detail.files.some(f => f.sourceStatus === "processing" || f.sourceStatus === "pending");

  useEffect(() => {
    if (!hasActiveJobs) return;
    setPolling(true);
    const interval = setInterval(() => {
      window.location.reload();
    }, 5000);
    return () => { clearInterval(interval); setPolling(false); };
  }, [hasActiveJobs]);

  return <div className="flex flex-col gap-6">
    <div className="flex items-center gap-4">
      <StatusBadge status={detail.aggregateStatus} />
      <span className="text-sm text-muted-foreground">
        {detail.fileCount} file ({formatBytes(detail.totalBytes)})
      </span>
      {polling && <span className="text-sm text-muted-foreground">Memperbarui…</span>}
    </div>
    <div className="divide-y rounded-lg border">
      {detail.files.map(f => (
        <div key={f.sourceId} className="flex items-center justify-between p-4">
          <div className="flex flex-col gap-1">
            <span className="font-medium">{f.title}</span>
            <span className="text-sm text-muted-foreground">
              Status: <StatusBadge status={f.sourceStatus} />
              {f.reviewStatus && <> &middot; Review: <StatusBadge status={f.reviewStatus} /></>}
            </span>
            {f.progress !== null && (
              <div className="h-2 w-40 rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${f.progress}%` }} />
              </div>
            )}
            {f.error && <span className="text-sm text-destructive">{f.error}</span>}
          </div>
          <a href={`../${f.sourceId}`} className="text-sm text-primary hover:underline">Lihat</a>
        </div>
      ))}
    </div>
  </div>;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

"use client";

import { useEffect, type ReactNode } from "react";
import { StatusBadge } from "@/components/admin/status-badge";
import type { KnowledgeBatchDetail } from "@/lib/knowledge/types";
import { t } from "@/lib/i18n";

export function BatchDetail({
  detail,
  pagination,
}: {
  detail: KnowledgeBatchDetail;
  pagination?: ReactNode | undefined;
}) {
  const hasActiveJobs = detail.files.some(
    (f) => f.sourceStatus === "processing" || f.sourceStatus === "pending",
  );

  useEffect(() => {
    if (!hasActiveJobs) return;
    const interval = setInterval(() => {
      window.location.reload();
    }, 5000);
    return () => {
      clearInterval(interval);
    };
  }, [hasActiveJobs]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        <StatusBadge status={detail.aggregateStatus} />
        <span className="text-sm text-muted-foreground">
          {detail.fileCount} file ({formatBytes(detail.totalBytes)})
        </span>
        {hasActiveJobs && (
          <span className="text-sm text-muted-foreground">{t("ui.memperbarui.e359ed74")}</span>
        )}
      </div>
      <div className="divide-y rounded-lg border">
        {detail.files.map((f) => (
          <div key={f.sourceId} className="flex items-center justify-between p-4">
            <div className="flex flex-col gap-1">
              <span className="font-medium">{f.title}</span>
              <span className="text-sm text-muted-foreground">
                {t("ui.status.f8c824ee")}
                <StatusBadge status={f.sourceStatus} />
                {f.reviewStatus && (
                  <>
                    {" "}
                    &middot; Review: <StatusBadge status={f.reviewStatus} />
                  </>
                )}
              </span>
              {f.progress !== null && (
                <div className="h-2 w-40 rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-all"
                    style={{ width: `${String(f.progress)}%` }}
                  />
                </div>
              )}
              {f.error && <span className="text-sm text-destructive">{f.error}</span>}
            </div>
            <a href={`../${f.sourceId}`} className="text-sm text-primary hover:underline">
              {t("ui.lihat.f78db130")}
            </a>
          </div>
        ))}
      </div>
      {pagination}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${String(parseFloat((bytes / Math.pow(k, i)).toFixed(1)))} ${sizes[i] ?? "B"}`;
}

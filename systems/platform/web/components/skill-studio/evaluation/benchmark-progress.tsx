"use client";

import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { EvaluationState } from "@/lib/skill-evaluations/contracts";
import type { RunProgress } from "./types";

export function BenchmarkProgress({
  runs,
  sessionState,
  evalSetApproved,
  onRun,
}: {
  runs: Record<string, RunProgress>;
  sessionState: EvaluationState | null;
  evalSetApproved: boolean;
  onRun: (repetitions: number) => void;
}) {
  const runList = Object.values(runs);
  const completedCount = runList.filter((r) => r.status === "completed").length;
  const failedCount = runList.filter((r) => r.status === "failed").length;
  const runningCount = runList.filter((r) => r.status === "running" || r.status === "queued").length;
  const totalCount = runList.length;
  const overallPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
  const isRunning = sessionState === "running" || sessionState === "waiting_confirmation";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Benchmark</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {totalCount > 0 && (
          <div
            role="status"
            aria-live="polite"
            aria-label={`${completedCount} dari ${totalCount} pengujian selesai`}
            className="space-y-1"
          >
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">
                {completedCount}/{totalCount} selesai
                {failedCount > 0 && `, ${failedCount} gagal`}
                {runningCount > 0 && `, ${runningCount} berjalan`}
              </span>
              <span className="text-muted-foreground tabular-nums">{overallPct}%</span>
            </div>
            <div className="relative h-1 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${overallPct}%` }}
              />
            </div>
          </div>
        )}

        {totalCount > 0 && (
          <div className="space-y-1.5">
            {runList.map((run) => (
              <div key={run.runId} className="flex items-center gap-2 text-xs">
                <span
                  className={`inline-block size-2 rounded-full ${
                    run.status === "completed"
                      ? "bg-green-500"
                      : run.status === "failed"
                        ? "bg-red-500"
                        : run.status === "running"
                          ? "bg-blue-500"
                          : "bg-muted-foreground/30"
                  }`}
                />
                <span className="text-muted-foreground truncate">
                  {run.caseId.slice(0, 8)}
                </span>
                {run.status === "running" && run.progress != null && (
                  <span className="text-muted-foreground">{run.progress}%</span>
                )}
                {run.status === "running" && (
                  <LoaderCircle className="ml-auto size-3 animate-spin text-muted-foreground" />
                )}
              </div>
            ))}
          </div>
        )}

        {sessionState === null && (
          <p className="text-sm text-muted-foreground">
            Setelah eval set disetujui, jalankan benchmark untuk mengukur performa skill.
          </p>
        )}

        {!isRunning && totalCount === 0 && sessionState !== null && (
          <Button onClick={() => onRun(3)} disabled={!evalSetApproved}>
            Jalankan benchmark
          </Button>
        )}

        {isRunning && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />
            Benchmark sedang berjalan...
          </p>
        )}
      </CardContent>
    </Card>
  );
}

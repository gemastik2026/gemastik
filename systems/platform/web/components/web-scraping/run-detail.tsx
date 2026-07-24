"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

type RunItem = {
  id: string;
  url: string;
  state: string;
  error: string | null;
};

export function RunDetail({ run, items, onCancel }: {
  run: { id: string; state: string; totalItems: number; failedItems: number };
  items: RunItem[];
  onCancel: (id: string) => void;
}) {
  const router = useRouter();
  const progress = run.totalItems > 0 ? Math.round(((run.totalItems - run.failedItems) / run.totalItems) * 100) : 0;
  const isActive = run.state === "running" || run.state === "queued" || run.state === "claimed";

  useEffect(() => {
    if (!isActive) return;
    const id = window.setInterval(() => router.refresh(), 1_500);
    return () => window.clearInterval(id);
  }, [isActive, router]);

  return <div className="flex flex-col gap-4">
    <div className="flex items-center gap-4">
      <div className="flex-1">
        <p className="text-sm text-muted-foreground">State: {run.state}</p>
        <Progress value={progress} className="mt-2" />
        <p className="mt-1 text-xs text-muted-foreground">{run.totalItems} items ({run.failedItems} failed)</p>
      </div>
      {isActive ? <Button variant="outline" onClick={() => onCancel(run.id)}>Cancel Run</Button> : null}
    </div>
    <div className="space-y-1">
      {items.map((item) => <div key={item.id} className="flex items-center gap-2 rounded-lg border p-2 text-sm">
        <span className="flex-1 truncate">{item.url}</span>
        <span className="text-xs text-muted-foreground">{item.state}</span>
        {item.error ? <span className="text-xs text-destructive">{item.error}</span> : null}
      </div>)}
    </div>
  </div>;
}

"use client";

import { Button } from "@/components/ui/button";

export function BulkToolbar({ selectedCount, onKeep, onDiscard, onReprocess, onRetry }: {
  selectedCount: number;
  onKeep: () => void;
  onDiscard: () => void;
  onReprocess: () => void;
  onRetry: () => void;
}) {
  if (selectedCount === 0) return null;
  return <div className="flex items-center gap-2 rounded-lg border bg-muted/50 p-2">
    <span className="text-sm text-muted-foreground">{selectedCount} selected</span>
    <Button size="sm" variant="outline" onClick={onKeep}>Keep</Button>
    <Button size="sm" variant="outline" onClick={onDiscard}>Discard</Button>
    <Button size="sm" variant="outline" onClick={onReprocess}>Reprocess</Button>
    <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>
  </div>;
}

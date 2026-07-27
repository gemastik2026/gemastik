"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

export type MapDiscovery = { id: string; url: string };

export function MapDiscoveryList({
  configId,
  parentRunId,
  items,
  onBatchScrape,
}: {
  configId: string;
  parentRunId: string;
  items: MapDiscovery[];
  onBatchScrape: (configId: string, parentRunId: string, urls: string[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();
  const selectedUrls = items.filter((item) => selected.has(item.id)).map((item) => item.url);

  return <section className="space-y-3 rounded-lg border p-4" aria-label="Map discoveries">
    <div>
      <h2 className="font-semibold">Map discoveries</h2>
      <p className="text-sm text-muted-foreground">Pilih URL untuk membuat Batch Scrape dari hasil Map ini.</p>
    </div>
    <ul className="space-y-2">
      {items.map((item) => <li key={item.id} className="flex items-center gap-2 text-sm">
        <input
          id={`discovery-${item.id}`}
          type="checkbox"
          checked={selected.has(item.id)}
          onChange={() => setSelected((previous) => {
            const next = new Set(previous);
            if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
            return next;
          })}
        />
        <label htmlFor={`discovery-${item.id}`} className="break-all">{item.url}</label>
      </li>)}
    </ul>
    <Button
      size="sm"
      disabled={!selectedUrls.length || isPending}
      onClick={() => startTransition(async () => onBatchScrape(configId, parentRunId, selectedUrls))}
    >{isPending ? "Starting Batch Scrape…" : "Batch Scrape selected"}</Button>
  </section>;
}

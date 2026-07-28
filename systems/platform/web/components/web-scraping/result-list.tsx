"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/admin/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ManagementActionResult } from "@/lib/management/action-result";

type ResultItem = {
  revisionId: string;
  url: string;
  state: string;
  change: string;
  mediaType: string;
  domain: string;
};

export function ResultList({ items, onKeep }: {
  items: ResultItem[];
  onKeep: (revisionIds: string[]) => Promise<ManagementActionResult<{ sourceIds: string[]; revisionIds: string[] }>>;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  const onToggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const onPreview = (id: string) => {
    window.open(`/api/scrape/revision/${id}/preview`, "_blank");
  };

  const readySelected = [...selected].filter((id) =>
    items.some((item) => item.revisionId === id && item.state === "ready_for_review"),
  );

  return <div className="space-y-3">
    {readySelected.length > 0 ? <div className="flex items-center gap-3 rounded-lg border bg-muted/50 p-3">
      <span className="text-sm text-muted-foreground">{readySelected.length} kandidat siap ditinjau</span>
      <Button size="sm" onClick={() => startTransition(async () => {
        const result = await onKeep(readySelected);
        setMessage(result.message);
        if (result.status === "success") setSelected(new Set());
      })} disabled={isPending}>{isPending ? "Promoting…" : "Keep"}</Button>
    </div> : null}
    {message ? <p role="status" className="text-sm text-muted-foreground">{message}</p> : null}
  <Table>
    <TableHeader>
      <TableRow>
        <TableHead className="w-10"><input type="checkbox" disabled /></TableHead>
        <TableHead>URL</TableHead>
        <TableHead>State</TableHead>
        <TableHead>Change</TableHead>
        <TableHead>Media</TableHead>
        <TableHead>Domain</TableHead>
        <TableHead>Actions</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {items.map((item) => <TableRow key={item.revisionId}>
        <TableCell><input type="checkbox" checked={selected.has(item.revisionId)} onChange={() => onToggle(item.revisionId)} /></TableCell>
        <TableCell className="max-w-xs truncate font-medium">{item.url}</TableCell>
        <TableCell><StatusBadge status={item.state} /></TableCell>
        <TableCell>{item.change}</TableCell>
        <TableCell className="text-xs">{item.mediaType}</TableCell>
        <TableCell className="text-xs">{item.domain}</TableCell>
        <TableCell><Button size="sm" variant="outline" onClick={() => onPreview(item.revisionId)}>Preview</Button></TableCell>
      </TableRow>)}
    </TableBody>
  </Table>
  </div>;
}

"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/admin/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type ResultItem = {
  revisionId: string;
  url: string;
  state: string;
  change: string;
  mediaType: string;
  domain: string;
};

export function ResultList({ items }: {
  items: ResultItem[];
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());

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

  return <Table>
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
  </Table>;
}

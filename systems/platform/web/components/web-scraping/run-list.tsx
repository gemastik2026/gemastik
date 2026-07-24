"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/admin/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type RunItem = {
  id: string;
  configId: string;
  state: string;
  trigger: string;
  startedAt: string | null;
  completedAt: string | null;
  totalItems: number;
  failedItems: number;
};

export function RunList({ items, institutionSlug, onCancel }: {
  items: RunItem[];
  institutionSlug: string;
  onCancel: (id: string) => void;
}) {
  return <Table>
    <TableHeader>
      <TableRow>
        <TableHead>State</TableHead>
        <TableHead>Trigger</TableHead>
        <TableHead>Started</TableHead>
        <TableHead>Completed</TableHead>
        <TableHead>Items</TableHead>
        <TableHead>Actions</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {items.map((item) => <TableRow key={item.id}>
        <TableCell><StatusBadge status={item.state} /></TableCell>
        <TableCell>{item.trigger}</TableCell>
        <TableCell>{item.startedAt ? new Date(item.startedAt).toLocaleString() : "—"}</TableCell>
        <TableCell>{item.completedAt ? new Date(item.completedAt).toLocaleString() : "—"}</TableCell>
        <TableCell>{item.totalItems} ({item.failedItems} failed)</TableCell>
        <TableCell>
          <div className="flex gap-1">
            <Link href={`/workspace/${institutionSlug}/knowledge/web-scraping/runs/${item.id}`}>
              <Button size="sm" variant="outline">Detail</Button>
            </Link>
            {item.state === "running" || item.state === "queued" ? <Button size="sm" variant="outline" onClick={() => onCancel(item.id)}>Cancel</Button> : null}
          </div>
        </TableCell>
      </TableRow>)}
    </TableBody>
  </Table>;
}

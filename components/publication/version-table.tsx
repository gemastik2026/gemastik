"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { diffSnapshots } from "@/lib/publication/diff";
import type { PublishedVersion } from "@/lib/publication/types";
import { RollbackDialog } from "./rollback-dialog";
import { VersionDiff } from "./version-diff";

type VersionTableProps = {
  versions: PublishedVersion[];
  onRollback: (versionId: string) => Promise<unknown>;
};

export function VersionTable({ versions, onRollback }: VersionTableProps) {
  const newest = versions[0];
  const older = versions[1] ?? newest;
  const [leftId, setLeftId] = useState(older?.id ?? "");
  const [rightId, setRightId] = useState(newest?.id ?? "");
  const items = versions.map((version) => ({ label: `Versi ${version.number}`, value: version.id }));
  const left = versions.find((version) => version.id === leftId);
  const right = versions.find((version) => version.id === rightId);
  const rows = left && right ? diffSnapshots(left.snapshot, right.snapshot) : [];

  return <div className="flex flex-col gap-6">
    <div className="overflow-hidden rounded-lg border">
      <Table>
        <TableHeader><TableRow><TableHead>Versi</TableHead><TableHead>Publisher</TableHead><TableHead>Waktu</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Tindakan</TableHead></TableRow></TableHeader>
        <TableBody>{versions.map((version) => <TableRow key={version.id}>
          <TableCell>Versi {version.number}</TableCell>
          <TableCell>{version.publisherName}</TableCell>
          <TableCell><time dateTime={version.publishedAt}>{new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(new Date(version.publishedAt))}</time></TableCell>
          <TableCell>{version.active ? <Badge>Aktif</Badge> : <Badge variant="outline">Arsip</Badge>}</TableCell>
          <TableCell className="text-right">{version.active ? <span className="text-sm text-muted-foreground">Sedang aktif</span> : <RollbackDialog version={version} onRollback={onRollback} />}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </div>
    {versions.length >= 2 ? <section aria-labelledby="compare-heading" className="flex flex-col gap-4">
      <div><h2 id="compare-heading" className="font-heading text-lg font-medium">Bandingkan versi</h2><p className="text-sm text-muted-foreground">Pilih dua snapshot untuk melihat perubahan konfigurasi yang aman.</p></div>
      <div className="flex flex-wrap gap-3">
        <Select items={items} value={leftId} onValueChange={(value) => { if (typeof value === "string") setLeftId(value); }}>
          <SelectTrigger aria-label="Versi awal"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
        <Select items={items} value={rightId} onValueChange={(value) => { if (typeof value === "string") setRightId(value); }}>
          <SelectTrigger aria-label="Versi akhir"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
      </div>
      <VersionDiff rows={rows} />
    </section> : null}
  </div>;
}

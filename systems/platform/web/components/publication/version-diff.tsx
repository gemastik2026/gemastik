import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { VersionDiffRow } from "@/lib/publication/types";

function display(value: unknown) {
  if (value === undefined) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

export function VersionDiff({ rows }: { rows: VersionDiffRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">Tidak ada perbedaan pada konfigurasi snapshot.</p>;
  return <div className="overflow-hidden rounded-lg border">
    <Table>
      <TableHeader><TableRow><TableHead>Path</TableHead><TableHead>Sebelum</TableHead><TableHead>Sesudah</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map((row) => <TableRow key={row.path}>
        <TableCell className="font-mono text-xs">{row.path}</TableCell>
        <TableCell className="max-w-80 whitespace-normal break-words">{display(row.before)}</TableCell>
        <TableCell className="max-w-80 whitespace-normal break-words">{display(row.after)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
  </div>;
}

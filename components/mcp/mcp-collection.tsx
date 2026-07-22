import Link from "next/link";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { McpCollectionPage } from "@/lib/mcp/queries";

const dateFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });

export function McpCollection({
  page,
  institutionSlug,
  search,
  health,
}: {
  page: McpCollectionPage;
  institutionSlug: string;
  search?: string;
  health?: string;
}) {
  const table = <Table>
    <TableHeader><TableRow><TableHead>Nama</TableHead><TableHead>Endpoint</TableHead><TableHead>Status</TableHead><TableHead>Terakhir diperiksa</TableHead><TableHead><span className="sr-only">Aksi</span></TableHead></TableRow></TableHeader>
    <TableBody>{page.items.map((connection) => <TableRow key={connection.id}>
      <TableCell className="font-medium">{connection.name}</TableCell>
      <TableCell className="max-w-80 truncate">{connection.endpoint}</TableCell>
      <TableCell><StatusBadge status={connection.status} /></TableCell>
      <TableCell>{connection.lastCheckedAt ? dateFormatter.format(new Date(connection.lastCheckedAt)) : "Belum pernah"}</TableCell>
      <TableCell><Link className={buttonVariants({ size: "sm", variant: "outline" })} href={`/workspace/${institutionSlug}/mcp/${connection.id}`}>Kelola</Link></TableCell>
    </TableRow>)}</TableBody>
  </Table>;

  const cards = <div className="flex flex-col gap-3">{page.items.map((connection) => <div key={connection.id} className="rounded-xl border p-4">
    <div className="mb-2 flex items-center justify-between gap-2">
      <span className="font-medium">{connection.name}</span>
      <StatusBadge status={connection.status} />
    </div>
    <p className="mb-1 truncate text-sm text-muted-foreground">{connection.endpoint}</p>
    <p className="mb-3 text-xs text-muted-foreground">{connection.lastCheckedAt ? dateFormatter.format(new Date(connection.lastCheckedAt)) : "Belum pernah diperiksa"}</p>
    <Link className={buttonVariants({ size: "sm", variant: "outline" })} href={`/workspace/${institutionSlug}/mcp/${connection.id}`}>Kelola</Link>
  </div>)}</div>;

  return <div className="flex flex-col gap-6">
    <CollectionToolbar
      search={search}
      searchLabel="Cari koneksi"
      hidden={health ? { health } : undefined}
      filters={<label className="flex flex-col gap-1.5 text-sm font-medium">
        Status
        <select name="health" defaultValue={health ?? ""} className="flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors">
          <option value="">Semua</option>
          <option value="healthy">Sehat</option>
          <option value="unhealthy">Bermasalah</option>
          <option value="unknown">Tidak pasti</option>
        </select>
      </label>}
    />
    <ResponsiveCollection label="Koneksi MCP" table={table} cards={cards} />
    <CursorPagination previousHref={page.previousCursor ? `?cursor=${page.previousCursor}${search ? `&search=${search}` : ""}${health ? `&health=${health}` : ""}` : null} nextHref={page.nextCursor ? `?cursor=${page.nextCursor}${search ? `&search=${search}` : ""}${health ? `&health=${health}` : ""}` : null} />
  </div>;
}

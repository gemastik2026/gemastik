import Link from "next/link";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageState } from "@/components/admin/page-state";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { CursorPageItem, InstitutionQuery } from "@/lib/institutions/queries";
import { InstitutionStatusAction } from "./institution-status-action";

function InstitutionCards({ items }: { items: CursorPageItem[] }) {
  return <div className="flex flex-col gap-3">{items.map((item) => <div key={item.id} className="flex items-center justify-between rounded-lg border p-4"><div><Link className="font-medium underline underline-offset-4" href={`/platform/institutions/${item.id}`}>{item.name}</Link><p className="text-sm text-muted-foreground">{item.slug}</p></div><StatusBadge status={item.status} /></div>)}</div>;
}

export function InstitutionCollection({
  items,
  query,
  nextCursor,
}: {
  items: CursorPageItem[];
  query: InstitutionQuery;
  nextCursor: string | null;
}) {
  function buildHref(override: Partial<InstitutionQuery>): string {
    const params = new URLSearchParams();
    const merged = { ...query, ...override };
    if (merged.search) params.set("search", merged.search);
    if (merged.status) params.set("status", merged.status);
    if (merged.cursor) params.set("cursor", merged.cursor);
    const qs = params.toString();
    return qs ? `?${qs}` : "/platform/institutions";
  }

  const previousHref = query.cursor ? buildHref({ cursor: undefined }) : null;
  const nextHref = nextCursor ? buildHref({ cursor: nextCursor }) : null;

  const statusFilter = (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
      Status
      <select name="status" defaultValue={query.status || ""} className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs transition-colors">
        <option value="">Semua</option>
        <option value="active">Aktif</option>
        <option value="inactive">Nonaktif</option>
      </select>
    </label>
  );

  if (!items.length) {
    return (
      <div className="flex flex-col gap-6">
        <CollectionToolbar search={query.search ?? ""} searchLabel="Cari instansi" filters={statusFilter} />
        <PageState
          kind={query.search || query.status ? "filtered-empty" : "empty"}
          title="Belum ada instansi"
          description={query.search || query.status ? "Coba ubah kata kunci atau filter." : "Buat instansi pertama untuk mulai mengelola workspace."}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <CollectionToolbar
        search={query.search ?? ""}
        searchLabel="Cari instansi"
        filters={statusFilter}
      />
      <ResponsiveCollection
        label="Daftar instansi"
        table={
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Instansi</TableHead>
                <TableHead>Slug</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((institution) => (
                <TableRow key={institution.id}>
                  <TableCell className="font-medium">
                    <Link className="underline underline-offset-4" href={`/platform/institutions/${institution.id}`}>
                      {institution.name}
                    </Link>
                  </TableCell>
                  <TableCell>{institution.slug}</TableCell>
                  <TableCell><StatusBadge status={institution.status} /></TableCell>
                  <TableCell><InstitutionStatusAction institution={institution} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        }
        cards={<InstitutionCards items={items} />}
      />
      <CursorPagination previousHref={previousHref} nextHref={nextHref} />
    </div>
  );
}

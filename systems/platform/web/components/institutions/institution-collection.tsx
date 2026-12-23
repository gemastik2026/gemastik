import Link from "next/link";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { PageState } from "@/components/admin/page-state";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";
import { paginationHref } from "@/lib/management/pagination";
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
import { t } from "@/lib/i18n";

function InstitutionCards({ items }: { items: CursorPageItem[] }) {
  return (
    <div className="flex flex-col gap-3">
      {items.map((item) => (
        <div key={item.id} className="flex items-center justify-between rounded-lg border p-4">
          <div>
            <Link
              className="font-medium underline underline-offset-4"
              href={`/platform/institutions/${item.id}`}
            >
              {item.name}
            </Link>
            <p className="text-sm text-muted-foreground">{item.slug}</p>
          </div>
          <StatusBadge status={item.status} />
        </div>
      ))}
    </div>
  );
}

export function InstitutionCollection({
  items,
  query,
  page,
  pageSize,
  totalItems,
}: {
  items: CursorPageItem[];
  query: InstitutionQuery;
  page: number;
  pageSize: number;
  totalItems: number;
}) {
  function buildHref(target: number): string {
    return paginationHref(
      "/platform/institutions",
      {
        search: query.search,
        status: query.status,
      },
      "page",
      target,
    );
  }

  const statusFilter = (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
      {t("ui.status.bae7d5be")}
      <select
        name="status"
        defaultValue={query.status || ""}
        className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs transition-colors"
      >
        <option value="">{t("ui.semua.42c76592")}</option>
        <option value="active">{t("ui.aktif.89f29d42")}</option>
        <option value="inactive">{t("ui.nonaktif.609449ca")}</option>
      </select>
    </label>
  );

  if (!items.length) {
    return (
      <div className="flex flex-col gap-6">
        <CollectionToolbar
          search={query.search ?? ""}
          searchLabel="Cari instansi"
          filters={statusFilter}
        />
        <PageState
          kind={query.search || query.status ? "filtered-empty" : "empty"}
          title="Belum ada instansi"
          description={
            query.search || query.status
              ? "Coba ubah kata kunci atau filter."
              : "Buat instansi pertama untuk mulai mengelola workspace."
          }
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
                <TableHead>{t("ui.instansi.5bc3fcaa")}</TableHead>
                <TableHead>{t("ui.slug.094da9b9")}</TableHead>
                <TableHead>{t("ui.status.bae7d5be")}</TableHead>
                <TableHead>{t("ui.aksi.60ad46d8")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((institution) => (
                <TableRow key={institution.id}>
                  <TableCell className="font-medium">
                    <Link
                      className="underline underline-offset-4"
                      href={`/platform/institutions/${institution.id}`}
                    >
                      {institution.name}
                    </Link>
                  </TableCell>
                  <TableCell>{institution.slug}</TableCell>
                  <TableCell>
                    <StatusBadge status={institution.status} />
                  </TableCell>
                  <TableCell>
                    <InstitutionStatusAction institution={institution} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        }
        cards={<InstitutionCards items={items} />}
      />
      <NumberedPagination
        page={page}
        pageSize={pageSize}
        totalItems={totalItems}
        hrefForPage={buildHref}
        showSinglePage
      />
    </div>
  );
}

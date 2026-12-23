import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { ResourceOwnerFilter } from "@/components/admin/resource-owner-filter";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import { hrefWithQuery } from "@/lib/management/query";
import { paginationHref, type PageMeta } from "@/lib/management/pagination";
import type { McpCatalogItem } from "@/lib/mcp/catalog";
import { t } from "@/lib/i18n";

export function SkillCatalog({
  items,
  catalogBasePath,
  connectionsBasePath,
  ownerFilter,
  ownerOptions,
  searchValue,
  statusValue,
  pagination,
  pathname,
}: {
  items: McpCatalogItem[];
  catalogBasePath: string;
  connectionsBasePath: string;
  ownerFilter?: string | undefined;
  ownerOptions?: Array<{ value: string; label: string }> | undefined;
  searchValue?: string | undefined;
  statusValue: "active" | "all";
  pagination: PageMeta;
  pathname: string;
}) {
  const statusHref = (status: "active" | "all") =>
    hrefWithQuery(
      pathname,
      {
        search: searchValue,
        owner: ownerFilter,
        status: status === "active" ? undefined : "all",
      },
      {},
    );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <form method="get" action={pathname} className="flex items-end gap-2" role="search">
          {ownerFilter ? <input type="hidden" name="owner" value={ownerFilter} /> : null}
          {statusValue === "all" ? <input type="hidden" name="status" value="all" /> : null}
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            {t("ui.cari-skill.34658d0d")}
            <Input
              name="search"
              defaultValue={searchValue}
              placeholder="Cari nama atau ringkasan..."
              className="max-w-xs"
              aria-label="Cari Skill"
            />
          </label>
          <Button type="submit" variant="outline">
            {t("ui.terapkan.9ff8760b")}
          </Button>
        </form>
        <div className="flex items-center gap-2 text-sm">
          <Link
            href={statusHref("active")}
            className={statusValue === "active" ? "font-semibold" : "text-muted-foreground"}
          >
            {t("ui.aktif.89f29d42")}
          </Link>
          <span className="text-muted-foreground">·</span>
          <Link
            href={statusHref("all")}
            className={statusValue === "all" ? "font-semibold" : "text-muted-foreground"}
          >
            {t("ui.semua.42c76592")}
          </Link>
        </div>
      </div>

      {ownerOptions?.length ? (
        <form method="get" action={pathname} className="flex items-end gap-3">
          {searchValue ? <input type="hidden" name="search" value={searchValue} /> : null}
          {statusValue === "all" ? <input type="hidden" name="status" value="all" /> : null}
          <ResourceOwnerFilter owner={ownerFilter} ownerOptions={ownerOptions} />
          <Button type="submit" variant="outline">
            {t("ui.terapkan.9ff8760b")}
          </Button>
        </form>
      ) : null}

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("ui.nama.79d12c10")}</TableHead>
              <TableHead>{t("ui.ringkasan.d28feba1")}</TableHead>
              <TableHead>{t("ui.instansi-pemilik.a0125767")}</TableHead>
              <TableHead>{t("ui.koneksi-asal.d4143c1c")}</TableHead>
              <TableHead>{t("ui.status.bae7d5be")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("ui.tindakan.4c20e744")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="font-medium">
                  <Link
                    href={`${catalogBasePath}/${item.id}`}
                    className="underline-offset-4 hover:underline"
                  >
                    {item.name}
                  </Link>
                  <div className="mt-1 max-w-xs truncate text-xs text-muted-foreground">
                    {item.uri}
                  </div>
                </TableCell>
                <TableCell className="max-w-xs truncate text-muted-foreground">
                  {item.description || "—"}
                </TableCell>
                <TableCell>
                  <ResourceOwnerLabel owner={item.owner} />
                </TableCell>
                <TableCell>
                  <Link
                    href={`${connectionsBasePath}/${item.connectionId}`}
                    className="underline-offset-4 hover:underline"
                  >
                    {item.connectionName}
                  </Link>
                  <div className="mt-1">
                    <Badge variant={item.connection.status === "healthy" ? "default" : "outline"}>
                      {item.connection.status === "healthy"
                        ? "Sehat"
                        : item.connection.status === "unhealthy"
                          ? "Bermasalah"
                          : "Belum diperiksa"}
                    </Badge>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant={item.isActive ? "default" : "outline"}>
                    {item.isActive ? "Aktif" : "Nonaktif"}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    render={<Link href={`${catalogBasePath}/${item.id}`} />}
                  >
                    {t("ui.lihat-detail.2557d2ec")}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  {t("ui.tidak-ada-skill-mcp-yang-ditemuk.a5e790d4")}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>

      <NumberedPagination
        page={pagination.page}
        pageSize={pagination.pageSize}
        totalItems={pagination.totalItems}
        hrefForPage={(page) =>
          paginationHref(
            pathname,
            {
              search: searchValue,
              owner: ownerFilter,
              status: statusValue === "all" ? "all" : undefined,
            },
            "page",
            page,
          )
        }
        showSinglePage
      />
    </div>
  );
}

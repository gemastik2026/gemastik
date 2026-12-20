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
            Cari Skill
            <Input
              name="search"
              defaultValue={searchValue}
              placeholder="Cari nama atau ringkasan..."
              className="max-w-xs"
              aria-label="Cari Skill"
            />
          </label>
          <Button type="submit" variant="outline">
            Terapkan
          </Button>
        </form>
        <div className="flex items-center gap-2 text-sm">
          <Link
            href={statusHref("active")}
            className={statusValue === "active" ? "font-semibold" : "text-muted-foreground"}
          >
            Aktif
          </Link>
          <span className="text-muted-foreground">·</span>
          <Link
            href={statusHref("all")}
            className={statusValue === "all" ? "font-semibold" : "text-muted-foreground"}
          >
            Semua
          </Link>
        </div>
      </div>

      {ownerOptions?.length ? (
        <form method="get" action={pathname} className="flex items-end gap-3">
          {searchValue ? <input type="hidden" name="search" value={searchValue} /> : null}
          {statusValue === "all" ? <input type="hidden" name="status" value="all" /> : null}
          <ResourceOwnerFilter owner={ownerFilter} ownerOptions={ownerOptions} />
          <Button type="submit" variant="outline">
            Terapkan
          </Button>
        </form>
      ) : null}

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nama</TableHead>
              <TableHead>Ringkasan</TableHead>
              <TableHead>Instansi / pemilik</TableHead>
              <TableHead>Koneksi asal</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>
                <span className="sr-only">Tindakan</span>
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
                    Lihat detail
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  Tidak ada Skill MCP yang ditemukan.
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

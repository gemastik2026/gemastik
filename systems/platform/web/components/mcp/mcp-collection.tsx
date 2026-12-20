import type { ReactNode } from "react";
import Link from "next/link";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { paginationHref } from "@/lib/management/pagination";
import { ResourceOwnerFilter } from "@/components/admin/resource-owner-filter";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { McpCollectionPage } from "@/lib/mcp/queries";

const dateFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});

export function McpCollection({
  page,
  basePath,
  search,
  health,
  ownerFilter,
  ownerOptions,
  showSinglePage = false,
  empty,
}: {
  page: McpCollectionPage;
  basePath: string;
  search?: string | undefined;
  health?: string | undefined;
  ownerFilter?: string | undefined;
  ownerOptions?: Array<{ value: string; label: string }> | undefined;
  showSinglePage?: boolean | undefined;
  empty?: ReactNode | undefined;
}) {
  const current = { search, health, owner: ownerFilter };
  const table = (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Nama</TableHead>
          <TableHead>Pemilik</TableHead>
          <TableHead>Endpoint</TableHead>
          <TableHead>Tool / Skill</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Publikasi</TableHead>
          <TableHead>Terakhir diperiksa</TableHead>
          <TableHead>
            <span className="sr-only">Aksi</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {page.items.map((connection) => (
          <TableRow key={connection.id}>
            <TableCell className="font-medium">{connection.name}</TableCell>
            <TableCell>
              <ResourceOwnerLabel owner={connection.owner} />
            </TableCell>
            <TableCell className="max-w-80 truncate">{connection.endpoint}</TableCell>
            <TableCell className="text-xs text-muted-foreground">
              {connection.counts
                ? `${String(connection.counts.activeTools)}/${String(connection.counts.tools)} tool · ${String(connection.counts.activeSkills)}/${String(connection.counts.skills)} skill`
                : "—"}
            </TableCell>
            <TableCell>
              <StatusBadge status={connection.status} />
            </TableCell>
            <TableCell className="text-xs">
              {connection.publication?.isPublished ? (
                <span className="text-emerald-700">
                  Terbit r{connection.publication.publishedRevision}
                  {connection.publication.pendingRevision ? " · draf baru" : ""}
                </span>
              ) : (
                <span className="text-muted-foreground">Draf</span>
              )}
            </TableCell>
            <TableCell>
              {connection.lastCheckedAt
                ? dateFormatter.format(new Date(connection.lastCheckedAt))
                : "Belum pernah"}
            </TableCell>
            <TableCell>
              <Link
                className={buttonVariants({ size: "sm", variant: "outline" })}
                href={`${basePath}/${connection.id}`}
              >
                Kelola
              </Link>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  const cards = (
    <div className="flex flex-col gap-3">
      {page.items.map((connection) => (
        <div key={connection.id} className="rounded-xl border p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-medium">{connection.name}</span>
            <StatusBadge status={connection.status} />
          </div>
          <p className="mb-1 truncate text-sm text-muted-foreground">{connection.endpoint}</p>
          <p className="mb-1 text-xs text-muted-foreground">
            <ResourceOwnerLabel owner={connection.owner} />
          </p>
          <p className="mb-1 text-xs text-muted-foreground">
            {connection.counts
              ? `${String(connection.counts.activeTools)}/${String(connection.counts.tools)} tool · ${String(connection.counts.activeSkills)}/${String(connection.counts.skills)} skill`
              : "Belum ada hitungan tool"}
          </p>
          <p className="mb-1 text-xs">
            {connection.publication?.isPublished ? (
              <span className="text-emerald-700">
                Terbit r{connection.publication.publishedRevision}
                {connection.publication.pendingRevision ? " · draf baru" : ""}
              </span>
            ) : (
              <span className="text-muted-foreground">Draf</span>
            )}
          </p>
          <p className="mb-3 text-xs text-muted-foreground">
            {connection.lastCheckedAt
              ? dateFormatter.format(new Date(connection.lastCheckedAt))
              : "Belum pernah diperiksa"}
          </p>
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={`${basePath}/${connection.id}`}
          >
            Kelola
          </Link>
        </div>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <CollectionToolbar
        search={search}
        searchLabel="Cari koneksi"
        hidden={health ? { health } : undefined}
        filters={
          <>
            {ownerOptions?.length ? (
              <ResourceOwnerFilter owner={ownerFilter} ownerOptions={ownerOptions} />
            ) : null}
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Status
              <select
                name="health"
                defaultValue={health ?? ""}
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors"
              >
                <option value="">Semua</option>
                <option value="healthy">Sehat</option>
                <option value="unhealthy">Bermasalah</option>
                <option value="unknown">Tidak pasti</option>
              </select>
            </label>
          </>
        }
      />
      <p className="text-sm text-muted-foreground">
        Menampilkan {page.items.length} dari {page.totalCount} koneksi.
      </p>
      {page.items.length ? (
        <>
          <ResponsiveCollection label="Koneksi MCP" table={table} cards={cards} />
          <NumberedPagination
            page={page.page ?? 1}
            pageSize={page.pageSize ?? 25}
            totalItems={page.totalItems ?? page.totalCount}
            hrefForPage={(target) => paginationHref(basePath, current, "page", target)}
            showSinglePage={showSinglePage}
          />
        </>
      ) : (
        (empty ?? null)
      )}
    </div>
  );
}

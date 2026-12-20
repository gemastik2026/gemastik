"use client";

import Link from "next/link";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { paginationHref, type PageMeta } from "@/lib/management/pagination";
import type { KnowledgeIntakeListItem } from "@/lib/knowledge/types";

const kindLabels = { file: "File", text: "Teks", url: "URL" } as const;

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});
const dateFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeZone: "Asia/Jakarta",
});

export function KnowledgeIntakeQueue({
  institutionSlug: _institutionSlug,
  routeContext: _routeContext,
  items,
  pagination,
  pathname,
  current,
}: {
  institutionSlug?: string | undefined;
  routeContext?:
    { portal: "platform" | "workspace"; basePath: string; apiBasePath: string } | undefined;
  items: KnowledgeIntakeListItem[];
  pagination?: PageMeta | undefined;
  pathname?: string | undefined;
  current?: Record<string, string | undefined>;
}) {
  if (items.length === 0) return null;
  const hasReviewLinks = items.some((item) => item.reviewHref);

  const table = (
    <Table aria-label="Pending intake">
      <TableHeader>
        <TableRow>
          <TableHead>Judul</TableHead>
          <TableHead>Tipe</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Diperbarui</TableHead>
          {hasReviewLinks ? <TableHead>Aksi</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <TableRow key={item.id}>
            <TableCell className="font-medium">
              <Link className="text-primary underline underline-offset-4" href={item.detailHref}>
                {item.title}
              </Link>
            </TableCell>
            <TableCell>{kindLabels[item.kind]}</TableCell>
            <TableCell className="text-sm text-muted-foreground">{item.processingState}</TableCell>
            <TableCell>{dateTimeFormatter.format(new Date(item.updatedAt))}</TableCell>
            {hasReviewLinks ? (
              <TableCell>
                {item.reviewHref ? (
                  <Link
                    className="text-primary underline underline-offset-4"
                    href={item.reviewHref}
                  >
                    Review
                  </Link>
                ) : (
                  "—"
                )}
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  const cards = (
    <div className="flex flex-col gap-3">
      {items.map((item) => (
        <Card key={item.id}>
          <CardHeader>
            <CardTitle>
              <Link className="text-primary underline underline-offset-4" href={item.detailHref}>
                {item.title}
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2 text-sm">
            <span>Tipe</span>
            <span>{kindLabels[item.kind]}</span>
            <span>Status</span>
            <span>{item.processingState}</span>
            <span>Diperbarui</span>
            <span>{dateFormatter.format(new Date(item.updatedAt))}</span>
            {item.reviewHref ? (
              <>
                <span>Aksi</span>
                <span>
                  <Link
                    className="text-primary underline underline-offset-4"
                    href={item.reviewHref}
                  >
                    Review
                  </Link>
                </span>
              </>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );

  return (
    <section aria-label="Pending intake" className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Pending intake</h2>
      <p className="text-sm text-muted-foreground">
        Dokumen yang belum menjadi Knowledge Items. Selesaikan unggah, parsing, atau review untuk
        mengindeksnya.
      </p>
      <ResponsiveCollection label="Pending intake" table={table} cards={cards} />
      {pagination && pathname ? (
        <NumberedPagination
          page={pagination.page}
          pageSize={pagination.pageSize}
          totalItems={pagination.totalItems}
          hrefForPage={(page) => paginationHref(pathname, current ?? {}, "intakePage", page)}
          label="Navigasi halaman pending intake"
          showSinglePage
        />
      ) : null}
    </section>
  );
}

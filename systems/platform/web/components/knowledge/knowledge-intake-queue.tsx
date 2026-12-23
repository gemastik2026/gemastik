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
import { t } from "@/lib/i18n";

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
          <TableHead>{t("ui.judul.89fa19d7")}</TableHead>
          <TableHead>{t("ui.tipe.d809b151")}</TableHead>
          <TableHead>{t("ui.status.bae7d5be")}</TableHead>
          <TableHead>{t("ui.diperbarui.9d77dbd7")}</TableHead>
          {hasReviewLinks ? <TableHead>{t("ui.aksi.60ad46d8")}</TableHead> : null}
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
                    {t("ui.review.e29a79fe")}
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
            <span>{t("ui.tipe.d809b151")}</span>
            <span>{kindLabels[item.kind]}</span>
            <span>{t("ui.status.bae7d5be")}</span>
            <span>{item.processingState}</span>
            <span>{t("ui.diperbarui.9d77dbd7")}</span>
            <span>{dateFormatter.format(new Date(item.updatedAt))}</span>
            {item.reviewHref ? (
              <>
                <span>{t("ui.aksi.60ad46d8")}</span>
                <span>
                  <Link
                    className="text-primary underline underline-offset-4"
                    href={item.reviewHref}
                  >
                    {t("ui.review.e29a79fe")}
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
      <h2 className="text-lg font-semibold">{t("ui.pending-intake.ffa7e1fc")}</h2>
      <p className="text-sm text-muted-foreground">
        {t("ui.dokumen-yang-belum-menjadi-knowl.a3d7434b")}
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

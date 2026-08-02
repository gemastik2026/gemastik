"use client";

import Link from "next/link";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KnowledgeItemListItem } from "@/lib/knowledge/types";
import { createWorkspaceKnowledgeRouteContext, knowledgeSourceHref, type KnowledgeRouteContext } from "./knowledge-route-context";

const kindLabels = { file: "File", text: "Teks", url: "URL", web: "Web" } as const;
const pendingLabels = { publish: "Memublikasikan…", unpublish: "Menarik publikasi…" } as const;

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
const dateFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeZone: "Asia/Jakarta" });

export function KnowledgeItemCollection({ institutionSlug, routeContext, items }: {
  institutionSlug?: string;
  routeContext?: KnowledgeRouteContext;
  items: KnowledgeItemListItem[];
}) {
  const resolvedContext = routeContext ?? createWorkspaceKnowledgeRouteContext(institutionSlug ?? "");
  const href = (id: string) => knowledgeSourceHref(resolvedContext, id);
  const table = (
    <Table aria-label="Knowledge Items">
      <TableHeader>
        <TableRow>
          <TableHead>Judul</TableHead>
          <TableHead>Tipe</TableHead>
          <TableHead>Publikasi</TableHead>
          <TableHead>Menunggu</TableHead>
          <TableHead>Diperbarui</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <TableRow key={item.id}>
            <TableCell className="font-medium">
              <Link className="text-primary underline underline-offset-4" href={href(item.id)}>{item.title}</Link>
            </TableCell>
            <TableCell>{kindLabels[item.kind]}</TableCell>
            <TableCell>
              <Badge variant={item.publicationState === "published" ? "default" : "outline"}>
                {item.publicationState === "published" ? "Published" : "Unpublished"}
              </Badge>
            </TableCell>
            <TableCell className="text-sm text-muted-foreground">
              {item.pendingAction ? pendingLabels[item.pendingAction] : "—"}
            </TableCell>
            <TableCell>{dateTimeFormatter.format(new Date(item.updatedAt))}</TableCell>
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
            <CardTitle><Link className="text-primary underline underline-offset-4" href={href(item.id)}>{item.title}</Link></CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2 text-sm">
            <span>Tipe</span><span>{kindLabels[item.kind]}</span>
            <span>Publikasi</span><span>{item.publicationState === "published" ? "Published" : "Unpublished"}</span>
            <span>Menunggu</span><span>{item.pendingAction ? pendingLabels[item.pendingAction] : "—"}</span>
            <span>Diperbarui</span><span>{dateFormatter.format(new Date(item.updatedAt))}</span>
          </CardContent>
        </Card>
      ))}
    </div>
  );
  return <ResponsiveCollection label="Knowledge Items" table={table} cards={cards} />;
}

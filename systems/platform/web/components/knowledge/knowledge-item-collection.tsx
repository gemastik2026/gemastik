"use client";

import Link from "next/link";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import type { KnowledgeSourceKind, KnowledgeSourceListItem } from "@/lib/knowledge/types";
import {
  createWorkspaceKnowledgeRouteContext,
  knowledgeSourceHref,
  type KnowledgeRouteContext,
} from "./knowledge-route-context";
import { t } from "@/lib/i18n";

const kindLabels: Record<KnowledgeSourceKind, string> = {
  file: "File",
  text: "Teks",
  url: "URL",
  web: "Web",
} as const;

export type KnowledgeCollectionItemView = KnowledgeSourceListItem & {
  owner?: ResourceOwnerSummary | undefined;
};

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});
const dateFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeZone: "Asia/Jakarta",
});

export function KnowledgeItemCollection({
  institutionSlug,
  routeContext,
  items,
}: {
  institutionSlug?: string | undefined;
  routeContext?: KnowledgeRouteContext | undefined;
  items: KnowledgeCollectionItemView[];
}) {
  const resolvedContext =
    routeContext ?? createWorkspaceKnowledgeRouteContext(institutionSlug ?? "");
  const href = (id: string) => knowledgeSourceHref(resolvedContext, id);
  const showOwner = items.some((item) => item.owner !== undefined);
  const table = (
    <Table aria-label="Knowledge Items">
      <TableHeader>
        <TableRow>
          <TableHead>{t("ui.judul.89fa19d7")}</TableHead>
          {showOwner ? <TableHead>{t("ui.pemilik.be44a1e5")}</TableHead> : null}
          <TableHead>{t("ui.tipe.d809b151")}</TableHead>
          <TableHead>{t("ui.status.bae7d5be")}</TableHead>
          <TableHead>{t("ui.diperbarui.9d77dbd7")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <TableRow key={item.id}>
            <TableCell className="font-medium">
              <Link className="text-primary underline underline-offset-4" href={href(item.id)}>
                {item.title}
              </Link>
            </TableCell>
            {showOwner ? (
              <TableCell>
                {item.owner ? (
                  <ResourceOwnerLabel owner={item.owner} />
                ) : (
                  <Badge variant="outline">—</Badge>
                )}
              </TableCell>
            ) : null}
            <TableCell>{kindLabels[item.kind]}</TableCell>
            <TableCell>
              <StatusBadge status={item.status} />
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
            <CardTitle>
              <Link className="text-primary underline underline-offset-4" href={href(item.id)}>
                {item.title}
              </Link>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2 text-sm">
            {item.owner ? (
              <>
                <span>{t("ui.pemilik.be44a1e5")}</span>
                <span>
                  <ResourceOwnerLabel owner={item.owner} />
                </span>
              </>
            ) : null}
            <span>{t("ui.tipe.d809b151")}</span>
            <span>{kindLabels[item.kind]}</span>
            <span>{t("ui.status.bae7d5be")}</span>
            <span>
              <StatusBadge status={item.status} />
            </span>
            <span>{t("ui.diperbarui.9d77dbd7")}</span>
            <span>{dateFormatter.format(new Date(item.updatedAt))}</span>
          </CardContent>
        </Card>
      ))}
    </div>
  );
  return <ResponsiveCollection label="Knowledge Items" table={table} cards={cards} />;
}

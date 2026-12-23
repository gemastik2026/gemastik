"use client";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AuditListItem } from "@/lib/audit/service";
import { AuditMetadataSheet } from "@/components/audit/audit-metadata-sheet";
import { t } from "@/lib/i18n";

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Asia/Jakarta",
});

function Result({ value }: { value: string }) {
  return (
    <Badge variant={value === "success" ? "default" : "destructive"}>
      {value === "success" ? "Berhasil" : "Gagal"}
    </Badge>
  );
}

export function AuditTable({
  events,
  showOwner = false,
}: {
  events: AuditListItem[];
  showOwner?: boolean | undefined;
}) {
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <Table aria-label="Audit aktivitas">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("ui.waktu.d546c40c")}</TableHead>
              <TableHead scope="col">{t("ui.aktor.3edd93be")}</TableHead>
              {showOwner ? <TableHead scope="col">{t("ui.pemilik.be44a1e5")}</TableHead> : null}
              <TableHead scope="col">{t("ui.aksi.60ad46d8")}</TableHead>
              <TableHead scope="col">{t("ui.objek.457d196a")}</TableHead>
              <TableHead scope="col">{t("ui.hasil.c123e27c")}</TableHead>
              <TableHead scope="col">{t("ui.detail.7c9a7c06")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((event) => (
              <TableRow key={event.id}>
                <TableCell>{dateTimeFormatter.format(new Date(event.createdAt))}</TableCell>
                <TableCell>
                  {event.actorName ?? event.actorEmail}
                  <span className="block text-muted-foreground">{event.actorEmail}</span>
                </TableCell>
                {showOwner ? (
                  <TableCell>{event.ownerLabel ?? "Instansi tidak tersedia"}</TableCell>
                ) : null}
                <TableCell>{event.action}</TableCell>
                <TableCell>
                  {event.objectType} · {event.objectId}
                </TableCell>
                <TableCell>
                  <Result value={event.result} />
                </TableCell>
                <TableCell>
                  <AuditMetadataSheet event={event} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-col gap-3 md:hidden" aria-label="Audit aktivitas mobile">
        {events.map((event) => (
          <Card key={event.id}>
            <CardHeader>
              <CardTitle>{event.action}</CardTitle>
              <CardDescription>
                {dateTimeFormatter.format(new Date(event.createdAt))}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p>{event.actorName ?? event.actorEmail}</p>
              {showOwner ? (
                <p>
                  <span className="block text-sm text-muted-foreground">
                    {t("ui.pemilik.be44a1e5")}
                  </span>
                  <span>{event.ownerLabel ?? "Instansi tidak tersedia"}</span>
                </p>
              ) : null}
              <p>
                {event.objectType} · {event.objectId}
              </p>
              <Result value={event.result} />
              <AuditMetadataSheet event={event} />
            </CardContent>
          </Card>
        ))}
      </div>
    </>
  );
}

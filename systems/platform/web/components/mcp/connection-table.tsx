import Link from "next/link";
import { StatusBadge } from "@/components/admin/status-badge";
import { buttonVariants } from "@/components/ui/button-variants";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { McpConnectionListItem } from "@/lib/mcp/types";
import { t } from "@/lib/i18n";

const dateFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});

export function ConnectionTable({
  connections,
  basePath,
}: {
  connections: McpConnectionListItem[];
  basePath: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.koneksi-terdaftar.28532cc1")}</CardTitle>
        <CardDescription>{t("ui.status-dan-waktu-pemeriksaan-ter.c5f4f1b2")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("ui.nama.79d12c10")}</TableHead>
              <TableHead>{t("ui.endpoint.92ec6350")}</TableHead>
              <TableHead>{t("ui.status.bae7d5be")}</TableHead>
              <TableHead>{t("ui.terakhir-diperiksa.08fb0cba")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("ui.aksi.60ad46d8")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {connections.map((connection) => (
              <TableRow key={connection.id}>
                <TableCell className="font-medium">{connection.name}</TableCell>
                <TableCell className="max-w-80 truncate">{connection.endpoint}</TableCell>
                <TableCell>
                  <StatusBadge status={connection.status} />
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
                    {t("ui.kelola.59b6f1d1")}
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

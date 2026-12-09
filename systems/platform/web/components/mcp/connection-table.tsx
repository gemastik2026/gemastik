import Link from "next/link";
import { StatusBadge } from "@/components/admin/status-badge";
import { buttonVariants } from "@/components/ui/button";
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
        <CardTitle>Koneksi terdaftar</CardTitle>
        <CardDescription>
          Status dan waktu pemeriksaan terakhir setiap endpoint MCP.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nama</TableHead>
              <TableHead>Endpoint</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Terakhir diperiksa</TableHead>
              <TableHead>
                <span className="sr-only">Aksi</span>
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
                    Kelola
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

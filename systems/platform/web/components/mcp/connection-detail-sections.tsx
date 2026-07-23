import type { ReactNode } from "react";
import { StatusBadge } from "@/components/admin/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

function healthReason(metadata: unknown) {
  if (metadata && typeof metadata === "object" && "error" in metadata && typeof (metadata as { error?: unknown }).error === "string") {
    return (metadata as { error: string }).error;
  }
  return "Tidak ada alasan kegagalan yang dilaporkan.";
}

export function ConnectionDetailSections({
  connection,
}: {
  connection: {
    endpoint: string;
    authType: string;
    credentialStored: boolean;
    status: string;
    healthMetadata: unknown;
    discoveryRevision: number;
  };
}) {
  return <Card>
    <CardHeader><CardTitle>Detail koneksi</CardTitle><CardDescription>Kredensial hanya ditampilkan sebagai status penyimpanan.</CardDescription></CardHeader>
    <CardContent><dl className="grid gap-3 sm:grid-cols-2">
      <div><dt className="text-sm text-muted-foreground">Endpoint</dt><dd className="break-all">{connection.endpoint}</dd></div>
      <div><dt className="text-sm text-muted-foreground">Autentikasi</dt><dd>{connection.authType}</dd></div>
      <div><dt className="text-sm text-muted-foreground">Kredensial</dt><dd>{connection.credentialStored ? "Tersimpan" : "Belum diatur"}</dd></div>
      <div><dt className="text-sm text-muted-foreground">Status</dt><dd><StatusBadge status={connection.status} /></dd></div>
      <div><dt className="text-sm text-muted-foreground">Alasan kesehatan</dt><dd>{connection.status === "unhealthy" ? healthReason(connection.healthMetadata) : "—"}</dd></div>
      <div><dt className="text-sm text-muted-foreground">Revisi discovery</dt><dd>{connection.discoveryRevision}</dd></div>
    </dl></CardContent>
  </Card>;
}

export function ConnectionEditSection({
  connection,
  children,
}: {
  connection: {
    endpoint: string;
    authType: string;
    credentialStored: boolean;
    status: string;
    name: string;
    referenceAdapter: boolean;
  };
  children: ReactNode;
}) {
  return <Card>
    <CardHeader><CardTitle>Edit koneksi</CardTitle><CardDescription>Token yang sudah disimpan tidak pernah dikirim kembali ke formulir.</CardDescription></CardHeader>
    <CardContent>{children}</CardContent>
  </Card>;
}

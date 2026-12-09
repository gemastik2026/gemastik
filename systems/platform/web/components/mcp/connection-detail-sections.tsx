import type { ReactNode } from "react";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import { StatusBadge } from "@/components/admin/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";

function healthReason(metadata: unknown) {
  if (
    metadata &&
    typeof metadata === "object" &&
    "error" in metadata &&
    typeof (metadata as { error?: unknown }).error === "string"
  ) {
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
    owner?: ResourceOwnerSummary;
  };
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Detail koneksi</CardTitle>
        <CardDescription>Kredensial hanya ditampilkan sebagai status penyimpanan.</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-muted-foreground">Endpoint</dt>
            <dd className="break-all">{connection.endpoint}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Autentikasi</dt>
            <dd>{connection.authType}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Kredensial</dt>
            <dd>{connection.credentialStored ? "Tersimpan" : "Belum diatur"}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Status</dt>
            <dd>
              <StatusBadge status={connection.status} />
            </dd>
          </div>
          {connection.owner ? (
            <div>
              <dt className="text-sm text-muted-foreground">Pemilik</dt>
              <dd>
                <ResourceOwnerLabel owner={connection.owner} />
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="text-sm text-muted-foreground">Alasan kesehatan</dt>
            <dd>
              {connection.status === "unhealthy" ? healthReason(connection.healthMetadata) : "—"}
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

export function ConnectionEditSection({ children }: { children: ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Edit koneksi</CardTitle>
        <CardDescription>
          Token yang sudah disimpan tidak pernah dikirim kembali ke formulir.
        </CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

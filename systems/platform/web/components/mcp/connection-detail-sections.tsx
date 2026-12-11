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
    protocolRevision?: string | null;
    skillsRevision?: number;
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
          <div>
            <dt className="text-sm text-muted-foreground">Protokol</dt>
            <dd>{connection.protocolRevision ?? "Belum terdeteksi"}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Revisi katalog Skill</dt>
            <dd>{connection.skillsRevision ?? 0}</dd>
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

export function RemoteSkillSection({
  skills,
  catalogBasePath,
}: {
  skills: Array<{
    id: string;
    uri: string;
    name: string;
    description: string;
    digest: string;
    revision: number;
    is_active: boolean;
  }>;
  catalogBasePath: string;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Katalog Skill instansi</CardTitle>
        <CardDescription>
          Skill dibaca dari MCP pemiliknya saat sinkronisasi. Nama yang sama pada instansi berbeda
          tetap memiliki identitas terpisah.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {skills.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Koneksi ini belum menghasilkan Skill. Pastikan server MCP mempublikasikan Skill, lalu
            jalankan discovery.
          </p>
        ) : (
          <ul className="grid gap-3">
            {skills.map((skill) => (
              <li key={skill.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <a
                      href={`${catalogBasePath}/${skill.id}`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {skill.name}
                    </a>
                    <p className="text-sm text-muted-foreground">{skill.description}</p>
                  </div>
                  <div className="text-right text-xs text-muted-foreground">
                    <p>Revisi {skill.revision}</p>
                    <p>{skill.is_active ? "Aktif" : "Nonaktif"}</p>
                  </div>
                </div>
                <dl className="mt-2 grid gap-1 text-xs">
                  <div>
                    <dt className="inline text-muted-foreground">URI: </dt>
                    <dd className="inline break-all">{skill.uri}</dd>
                  </div>
                  <div>
                    <dt className="inline text-muted-foreground">Digest: </dt>
                    <dd className="inline break-all">{skill.digest || "Tidak dilaporkan"}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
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

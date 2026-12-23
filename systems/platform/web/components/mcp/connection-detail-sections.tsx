import type { ReactNode } from "react";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import { StatusBadge } from "@/components/admin/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import { t } from "@/lib/i18n";

const failureReasons: Record<string, string> = {
  MCP_UNAVAILABLE: "Server MCP tidak dapat dihubungi.",
  ERA_NEGOTIATION_FAILED: "Server MCP tidak dapat dihubungi atau negosiasi protokol gagal.",
  MCP_DNS: "Hostname endpoint MCP tidak dapat diresolusikan.",
  MCP_DNS_TIMEOUT: "Pemeriksaan hostname endpoint MCP melebihi batas waktu.",
  MCP_PRIVATE_ADDRESS: "Endpoint MCP mengarah ke alamat privat yang diblokir.",
  MCP_REDIRECT_FORBIDDEN: "Endpoint MCP mengalihkan ke alamat lain.",
  MCP_LOOPBACK_FORBIDDEN: "Endpoint MCP tidak diizinkan oleh kebijakan lokal.",
  MCP_DISCOVERY_FAILED: "Discovery MCP gagal.",
  MCP_HEALTH_FAILED: "Pemeriksaan kesehatan gagal.",
};

function healthReason(metadata: unknown) {
  if (metadata && typeof metadata === "object") {
    const record = metadata as { error?: unknown; code?: unknown };
    if (typeof record.error === "string" && record.error) return record.error;
    if (typeof record.code === "string" && record.code) {
      return failureReasons[record.code] ?? `Kegagalan MCP (${record.code}).`;
    }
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
    protocolRevision?: string | null | undefined;
    skillsRevision?: number | undefined;
    owner?: ResourceOwnerSummary | undefined;
    publication?:
      | {
          isPublished: boolean;
          publishedRevision: number | null;
          publishedAt: string | null;
          publishedBy: string | null;
          pendingRevision: boolean;
        }
      | undefined;
    counts?:
      | {
          tools: number;
          activeTools: number;
          skills: number;
          activeSkills: number;
        }
      | undefined;
  };
}) {
  const publication = connection.publication;
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t("ui.detail-koneksi.a13afa69")}</CardTitle>
        <CardDescription>{t("ui.kredensial-hanya-ditampilkan-seb.9dea1cfd")}</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.endpoint.92ec6350")}</dt>
            <dd className="break-all">{connection.endpoint}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.autentikasi.e01ccc02")}</dt>
            <dd>{connection.authType}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.kredensial.821bebbb")}</dt>
            <dd>{connection.credentialStored ? "Tersimpan" : "Belum diatur"}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.status.bae7d5be")}</dt>
            <dd>
              <StatusBadge status={connection.status} />
            </dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.protokol.0bb1c27a")}</dt>
            <dd>{connection.protocolRevision ?? "Belum terdeteksi"}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.revisi-discovery.b06bec2c")}</dt>
            <dd>{connection.skillsRevision ?? 0}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.publikasi.3d581086")}</dt>
            <dd>
              {publication?.isPublished
                ? `Terbit pada revisi ${String(publication.publishedRevision)}`
                : "Draf — belum tersedia bagi warga"}
              {publication?.pendingRevision && publication.isPublished ? (
                <span className="block text-xs text-amber-700">
                  {t("ui.revisi-discovery-terbaru-belum-d.927c3b30")}{" "}
                  {publication.publishedRevision}.
                </span>
              ) : null}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.tool-skill.b2c3d4e5")}</dt>
            <dd>
              {connection.counts
                ? `${String(connection.counts.activeTools)}/${String(connection.counts.tools)} tool aktif · ${String(connection.counts.activeSkills)}/${String(connection.counts.skills)} skill aktif`
                : "—"}
            </dd>
          </div>
          {connection.owner ? (
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.pemilik.be44a1e5")}</dt>
              <dd>
                <ResourceOwnerLabel owner={connection.owner} />
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.alasan-kesehatan.480ab113")}</dt>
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
        <CardTitle>{t("ui.katalog-skill-instansi.0b3bcd1f")}</CardTitle>
        <CardDescription>{t("ui.skill-dibaca-dari-mcp-pemiliknya.1218d13e")}</CardDescription>
      </CardHeader>
      <CardContent>
        {skills.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("ui.koneksi-ini-belum-menghasilkan-s.f3dfee9e")}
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
                    <p>
                      {t("ui.revisi.8125b3ee")}
                      {skill.revision}
                    </p>
                    <p>{skill.is_active ? "Aktif" : "Nonaktif"}</p>
                  </div>
                </div>
                <dl className="mt-2 grid gap-1 text-xs">
                  <div>
                    <dt className="inline text-muted-foreground">{t("ui.uri.3020e321")}</dt>
                    <dd className="inline break-all">{skill.uri}</dd>
                  </div>
                  <div>
                    <dt className="inline text-muted-foreground">{t("ui.digest.6de7f514")}</dt>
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
        <CardTitle>{t("ui.edit-koneksi.bdea7f1d")}</CardTitle>
        <CardDescription>{t("ui.token-yang-sudah-disimpan-tidak-.d4144a19")}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

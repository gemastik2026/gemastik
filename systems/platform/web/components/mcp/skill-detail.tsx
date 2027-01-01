import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button-variants";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import type { McpCatalogDetail } from "@/lib/mcp/catalog";
import { t } from "@/lib/i18n";

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${String(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / 1024 / 1024).toFixed(1)} MiB`;
}

export function SkillCatalogDetail({
  detail,
  connectionsBasePath,
}: {
  detail: McpCatalogDetail;
  connectionsBasePath: string;
}) {
  const { skill, instructions, resources } = detail;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          className={buttonVariants({ variant: "outline" })}
          href={`${connectionsBasePath}/${skill.connectionId}`}
        >
          {t("ui.kembali-ke-koneksi-asal.222d58fc")}
        </Link>
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t("ui.detail-katalog.340672ad")}</CardTitle>
          <CardDescription>{t("ui.isi-ini-berasal-dari-hasil-disco.1dfe0cab")}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.nama.79d12c10")}</dt>
              <dd className="font-medium">{skill.name}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.status.bae7d5be")}</dt>
              <dd>
                <Badge variant={skill.isActive ? "default" : "outline"}>
                  {skill.isActive ? "Aktif" : "Nonaktif"}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.ringkasan.d28feba1")}</dt>
              <dd>{skill.description || "—"}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.instansi-pemilik.a0125767")}</dt>
              <dd>
                <ResourceOwnerLabel owner={skill.owner} />
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.koneksi-asal.d4143c1c")}</dt>
              <dd>
                <Link
                  href={`${connectionsBasePath}/${skill.connectionId}`}
                  className="underline-offset-4 hover:underline"
                >
                  {skill.connectionName}
                </Link>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.uri.cb371c93")}</dt>
              <dd className="break-all">{skill.uri}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.revisi-discovery.b06bec2c")}</dt>
              <dd>
                {skill.revision} (koneksi {skill.connection.discoveryRevision})
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.status-koneksi.80ae197c")}</dt>
              <dd>{skill.connection.status ?? "Belum diketahui"}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{t("ui.digest.47fdd58b")}</dt>
              <dd className="break-all text-xs">{skill.digest || "Tidak dilaporkan"}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t("ui.skill-md.55b84175")}</CardTitle>
          <CardDescription>{t("ui.panduan-yang-digunakan-agen-saat.f3e7684d")}</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="max-h-[36rem] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-4 text-sm leading-6">
            {instructions || "Instruksi belum dilaporkan oleh server MCP."}
          </pre>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t("ui.referensi.3166201d")}</CardTitle>
          <CardDescription>{t("ui.resource-pendukung-yang-diterima.a88da61b")}</CardDescription>
        </CardHeader>
        <CardContent>
          {resources.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("ui.skill-ini-tidak-memiliki-referen.169989ee")}
            </p>
          ) : (
            <ul className="grid gap-2">
              {resources.map((resource) => (
                <li
                  key={`${resource.uri}:${resource.path}`}
                  className="rounded-lg border p-3 text-sm"
                >
                  <p className="font-medium break-all">{resource.path || resource.uri}</p>
                  <p className="break-all text-xs text-muted-foreground">{resource.uri}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {resource.mimeType} · {formatBytes(resource.byteSize)}
                  </p>
                  {resource.content ? (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-sm font-medium">
                        {t("ui.lihat-isi-referensi.2b649525")}
                      </summary>
                      <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs leading-5">
                        {resource.content}
                      </pre>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

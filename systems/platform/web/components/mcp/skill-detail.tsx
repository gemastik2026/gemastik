import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import type { McpCatalogDetail } from "@/lib/mcp/catalog";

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
          Kembali ke koneksi asal
        </Link>
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Detail katalog</CardTitle>
          <CardDescription>
            Isi ini berasal dari hasil discovery MCP yang tersimpan. Membuka katalog tidak
            menghubungi server MCP.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-sm text-muted-foreground">Nama</dt>
              <dd className="font-medium">{skill.name}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Status</dt>
              <dd>
                <Badge variant={skill.isActive ? "default" : "outline"}>
                  {skill.isActive ? "Aktif" : "Nonaktif"}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Ringkasan</dt>
              <dd>{skill.description || "—"}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Instansi / pemilik</dt>
              <dd>
                <ResourceOwnerLabel owner={skill.owner} />
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Koneksi asal</dt>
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
              <dt className="text-sm text-muted-foreground">URI</dt>
              <dd className="break-all">{skill.uri}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Revisi discovery</dt>
              <dd>
                {skill.revision} (koneksi {skill.connection.discoveryRevision})
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Status koneksi</dt>
              <dd>{skill.connection.status ?? "Belum diketahui"}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Digest</dt>
              <dd className="break-all text-xs">{skill.digest || "Tidak dilaporkan"}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>SKILL.md</CardTitle>
          <CardDescription>Panduan yang digunakan agen saat layanan ini aktif.</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="max-h-[36rem] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-4 text-sm leading-6">
            {instructions || "Instruksi belum dilaporkan oleh server MCP."}
          </pre>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Referensi</CardTitle>
          <CardDescription>Resource pendukung yang diterima bersama Skill ini.</CardDescription>
        </CardHeader>
        <CardContent>
          {resources.length === 0 ? (
            <p className="text-sm text-muted-foreground">Skill ini tidak memiliki referensi.</p>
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
                        Lihat isi referensi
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

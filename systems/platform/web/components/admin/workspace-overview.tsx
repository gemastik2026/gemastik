import Link from "next/link";
import { AlertTriangle, ArrowRight, Database, PlugZap } from "lucide-react";
import { RecentActivity } from "@/components/admin/recent-activity";
import { StatusBadge } from "@/components/admin/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { WorkspaceOverviewViewModel } from "@/lib/workspace/overview";

function Metric({
  label,
  value,
  href,
}: {
  label: string;
  value: number;
  href?: string | undefined;
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">
        {href ? (
          <Link className="underline-offset-4 hover:underline" href={href}>
            {label}
          </Link>
        ) : (
          label
        )}
      </dt>
      <dd className="text-lg font-medium">{value.toLocaleString("id-ID")}</dd>
    </div>
  );
}

export function WorkspaceOverview({ view }: { view: WorkspaceOverviewViewModel }) {
  const hasConnections = view.connectionCounts.total > 0;
  const hasKnowledge = view.knowledgeCounts.total > 0;
  return (
    <div className="management-frame--wide management-section-flow">
      <section aria-labelledby="workspace-summary-title" className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{view.institutionName}</p>
        <h2 id="workspace-summary-title" className="text-2xl">
          Ringkasan pekerjaan
        </h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Tinjau koneksi MCP yang bermasalah dan dokumen yang menunggu tinjauan dari satu tempat.
          Setiap status membuka daftar yang sudah difilter.
        </p>
      </section>

      <section
        aria-label="Ringkasan Integrasi MCP dan Basis Pengetahuan"
        className="management-summary-grid grid gap-6 md:grid-cols-2"
      >
        <Card
          className="management-product-card"
          data-product-card
          data-testid="workspace-mcp-summary"
        >
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <PlugZap aria-hidden="true" className="size-5" />
              Integrasi MCP
            </CardTitle>
            <CardDescription>
              Koneksi milik {view.institutionName} beserta status pemeriksaannya.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {!hasConnections ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Belum ada koneksi MCP. Daftarkan endpoint untuk mulai menemukan tool dan Skill.
                </p>
                <Link
                  className={buttonVariants({ className: "self-start" })}
                  href={view.links.addConnection}
                >
                  Tambah koneksi
                  <ArrowRight aria-hidden="true" />
                </Link>
              </>
            ) : (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs text-muted-foreground">Perlu tindakan</p>
                    <p className="text-3xl font-semibold tracking-tight">
                      {view.connectionCounts.degraded.toLocaleString("id-ID")}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {view.connectionCounts.degraded > 0 ? "Bermasalah" : "Tidak ada masalah"}
                    </p>
                  </div>
                  {view.connectionCounts.degraded > 0 ? (
                    <StatusBadge status="unhealthy" />
                  ) : (
                    <StatusBadge status="healthy" />
                  )}
                </div>
                <dl className="grid grid-cols-3 gap-3">
                  <Metric label="Total" value={view.connectionCounts.total} />
                  <Metric label="Sehat" value={view.connectionCounts.healthy} />
                  <Metric
                    label="Belum pasti"
                    value={view.connectionCounts.unknown}
                    href={`${view.links.connections}?health=unknown`}
                  />
                </dl>
                <div className="flex flex-wrap items-center gap-3">
                  {view.connectionCounts.degraded > 0 ? (
                    <Link
                      className={buttonVariants({ variant: "outline" })}
                      href={view.links.unhealthyConnections}
                    >
                      <AlertTriangle aria-hidden="true" />
                      Tinjau koneksi bermasalah
                    </Link>
                  ) : null}
                  <Link
                    className="text-sm text-primary underline-offset-4 hover:underline"
                    href={view.links.connections}
                  >
                    Kelola koneksi
                  </Link>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card
          className="management-product-card"
          data-product-card
          data-testid="workspace-knowledge-summary"
        >
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Database aria-hidden="true" className="size-5" />
              Basis Pengetahuan
            </CardTitle>
            <CardDescription>
              Pemrosesan sumber, antrean tinjauan, dan hasil pengambilan sumber web.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {!hasKnowledge ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Belum ada sumber. Tambahkan dokumen, teks, atau sumber web untuk mulai memproses.
                </p>
                <Link
                  className={buttonVariants({ variant: "outline", className: "self-start" })}
                  href={view.links.addSource}
                >
                  Tambah sumber
                  <ArrowRight aria-hidden="true" />
                </Link>
              </>
            ) : (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs text-muted-foreground">Perlu tindakan</p>
                    <p className="text-3xl font-semibold tracking-tight">
                      {view.knowledgeCounts.awaitingReview.toLocaleString("id-ID")}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {view.knowledgeCounts.awaitingReview > 0
                        ? "Menunggu tinjauan"
                        : "Tidak ada tinjauan tertunda"}
                    </p>
                  </div>
                  {view.knowledgeCounts.awaitingReview > 0 ? (
                    <StatusBadge status="awaiting_review" />
                  ) : (
                    <StatusBadge status="ready" />
                  )}
                </div>
                <dl className="grid grid-cols-3 gap-3">
                  <Metric label="Total" value={view.knowledgeCounts.total} />
                  <Metric label="Siap" value={view.knowledgeCounts.ready} />
                  <Metric
                    label="Gagal memproses"
                    value={view.knowledgeCounts.failed}
                    href={view.links.knowledge}
                  />
                </dl>
                <div className="flex flex-wrap items-center gap-3">
                  {view.knowledgeCounts.awaitingReview > 0 ? (
                    <Link
                      className={buttonVariants({ variant: "outline" })}
                      href={view.links.awaitingReview}
                    >
                      <AlertTriangle aria-hidden="true" />
                      Tinjau dokumen
                    </Link>
                  ) : null}
                  <Link
                    className="text-sm text-primary underline-offset-4 hover:underline"
                    href={view.links.knowledge}
                  >
                    Kelola sumber
                  </Link>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </section>

      <RecentActivity activity={{ status: "loaded", items: view.activity }} />
    </div>
  );
}

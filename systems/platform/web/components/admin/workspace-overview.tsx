import Link from "next/link";
import { AlertTriangle, ArrowRight, Database, PlugZap } from "lucide-react";
import { RecentActivity } from "@/components/admin/recent-activity";
import { StatusBadge } from "@/components/admin/status-badge";
import { buttonVariants } from "@/components/ui/button-variants";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { WorkspaceOverviewViewModel } from "@/lib/workspace/overview";
import { t } from "@/lib/i18n";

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
          {t("ui.ringkasan-pekerjaan.cf9ebf57")}
        </h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          {t("ui.tinjau-koneksi-mcp-yang-bermasal.ef77f555")}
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
              {t("ui.koneksi-milik.68411bbb")}
              {view.institutionName} beserta status pemeriksaannya.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {!hasConnections ? (
              <>
                <p className="text-sm text-muted-foreground">
                  {t("ui.belum-ada-koneksi-mcp-daftarkan-.498e2b64")}
                </p>
                <Link
                  className={buttonVariants({ className: "self-start" })}
                  href={view.links.addConnection}
                >
                  {t("ui.tambah-koneksi.d3eb99d9")}
                  <ArrowRight aria-hidden="true" />
                </Link>
              </>
            ) : (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs text-muted-foreground">
                      {t("ui.perlu-tindakan.43a30470")}
                    </p>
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
                    {t("ui.kelola-koneksi.e95037a9")}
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
            <CardDescription>{t("ui.pemrosesan-sumber-antrean-tinjau.4c0521cf")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {!hasKnowledge ? (
              <>
                <p className="text-sm text-muted-foreground">
                  {t("ui.belum-ada-sumber-tambahkan-dokum.32946ca2")}
                </p>
                <Link
                  className={buttonVariants({ variant: "outline", className: "self-start" })}
                  href={view.links.addSource}
                >
                  {t("ui.tambah-sumber.9d5e7997")}
                  <ArrowRight aria-hidden="true" />
                </Link>
              </>
            ) : (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs text-muted-foreground">
                      {t("ui.perlu-tindakan.43a30470")}
                    </p>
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
                    {t("ui.kelola-sumber.c9146d4a")}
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

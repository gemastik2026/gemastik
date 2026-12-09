import Link from "next/link";
import { AlertTriangle, ArrowRight, Bot, Database, PlugZap } from "lucide-react";
import { RecentActivity } from "@/components/admin/recent-activity";
import { SummaryMetricCard } from "@/components/admin/summary-metric-card";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import type { WorkspaceOverviewViewModel } from "@/lib/workspace/overview";

export function WorkspaceOverview({ view }: { view: WorkspaceOverviewViewModel }) {
  return (
    <div className="management-frame--wide management-section-flow">
      {view.mode === "onboarding" ? (
        <section
          aria-labelledby="onboarding-title"
          className="management-frame flex flex-col gap-4"
        >
          <div>
            <p className="text-sm text-muted-foreground">
              Selamat datang di {view.institutionName}
            </p>
            <h2 id="onboarding-title" className="text-2xl">
              Siapkan operasi pertama
            </h2>
          </div>
          <p>
            {view.progress.completed} dari {view.progress.total} prasyarat nyata telah selesai.
            Tidak ada persentase estimasi.
          </p>
          {view.nextAction ? (
            <Button className="self-start" render={<Link href={view.nextAction.href} />}>
              {view.nextAction.label}
              <ArrowRight aria-hidden="true" />
            </Button>
          ) : null}
          <ul className="grid gap-2">
            {view.blockers.map((blocker) => (
              <li key={blocker.href}>
                <Link
                  className="flex items-center gap-2 text-primary hover:underline"
                  href={blocker.href}
                >
                  <AlertTriangle aria-hidden="true" className="size-4" />
                  {blocker.label}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <section
          aria-labelledby="operations-title"
          className="management-frame flex flex-col gap-4"
        >
          <div>
            <p className="text-sm text-muted-foreground">{view.institutionName}</p>
            <h2 id="operations-title" className="text-2xl">
              Pusat operasi
            </h2>
          </div>
          {view.blockers.length ? (
            <div className="rounded-[20px] border border-border p-4">
              <strong>Perlu tindakan</strong>
              <ul className="mt-2 grid gap-2">
                {view.blockers.map((blocker) => (
                  <li key={blocker.href}>
                    <Link className="text-primary hover:underline" href={blocker.href}>
                      {blocker.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <StatusBadge status="healthy" />
          )}
        </section>
      )}
      <section
        aria-label="Ringkasan status"
        className="management-card-grid md:grid-cols-2 xl:grid-cols-3"
      >
        <SummaryMetricCard
          title="Knowledge"
          icon={Database}
          values={[
            ["Siap", view.knowledgeCounts.ready],
            ["Diproses", view.knowledgeCounts.processing],
            ["Gagal", view.knowledgeCounts.failed],
          ]}
        />
        <SummaryMetricCard
          title="MCP"
          icon={PlugZap}
          values={[
            ["Sehat", view.connectionCounts.healthy],
            ["Terdegradasi", view.connectionCounts.degraded],
            ["Tidak pasti", view.connectionCounts.unknown],
          ]}
        />
        <SummaryMetricCard
          title="Skill"
          icon={Bot}
          values={[
            ["Dipublikasikan", view.skillCounts.published],
            ["Tidak dipublikasi", view.skillCounts.unpublished],
            ["Diarsipkan", view.skillCounts.archived],
          ]}
        />
      </section>
      <RecentActivity activity={{ status: "loaded", items: view.activity }} />
    </div>
  );
}

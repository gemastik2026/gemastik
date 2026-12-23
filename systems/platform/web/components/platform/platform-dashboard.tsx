import { Bot, Database, Landmark, PlugZap } from "lucide-react";
import { RecentActivity } from "@/components/admin/recent-activity";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { SummaryMetricCard } from "@/components/admin/summary-metric-card";
import { paginationHref } from "@/lib/management/pagination";
import type { PlatformDashboardData } from "@/lib/platform/dashboard";
import { t } from "@/lib/i18n";

export function PlatformDashboard({ data }: { data: PlatformDashboardData }) {
  return (
    <div className="management-frame--wide management-section-flow">
      <PageHeader
        title="Ringkasan platform"
        description="Pantau seluruh resource lintas instansi dan buka area pengelolaan superadmin dari satu tempat."
        status={
          <span className="text-sm text-muted-foreground">
            {t("ui.diperbarui.b53ed688")}
            {new Date(data.generatedAt).toLocaleString("id-ID")}
          </span>
        }
      />
      <section
        aria-label="Ringkasan status"
        className="management-card-grid md:grid-cols-2 xl:grid-cols-4"
      >
        <SummaryMetricCard
          title="Instansi"
          icon={Landmark}
          values={[
            ["Total", data.institutions.total],
            ["Aktif", data.institutions.active],
            ["Nonaktif", data.institutions.inactive],
          ]}
        />
        <SummaryMetricCard
          title="Skills"
          icon={Bot}
          values={[
            ["Total", data.skills.total],
            ["Dipublikasikan", data.skills.published],
          ]}
        />
        <SummaryMetricCard
          title="Knowledge"
          icon={Database}
          values={[
            ["Total", data.knowledge.total],
            ["Melayani runtime", data.knowledge.serving],
          ]}
        />
        <SummaryMetricCard
          title="Integrasi MCP"
          icon={PlugZap}
          values={[
            ["Total", data.mcp.total],
            ["Sehat", data.mcp.healthy],
            ["Perlu perhatian", data.mcp.attention],
          ]}
        />
      </section>
      <RecentActivity activity={data.activity} showOwner />
      {data.activityPage ? (
        <NumberedPagination
          page={data.activityPage.page}
          pageSize={data.activityPage.pageSize}
          totalItems={data.activityPage.totalItems}
          hrefForPage={(page) => paginationHref("/platform", {}, "page", page)}
        />
      ) : null}
    </div>
  );
}

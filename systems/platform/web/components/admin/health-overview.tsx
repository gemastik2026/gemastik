import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { PlatformHealthSummary, SubsystemHealth } from "@/lib/health/types";
import { t } from "@/lib/i18n";

function OverallBadge({ overall }: { overall: PlatformHealthSummary["overall"] }) {
  const colors = {
    healthy: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
    degraded: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
    unhealthy: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400",
  };
  const labels = {
    healthy: "Sehat",
    degraded: "Terdegradasi",
    unhealthy: "Tidak sehat",
  };
  return (
    <span
      className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-semibold ${colors[overall]}`}
    >
      {labels[overall]}
    </span>
  );
}

function SubsystemCard({ subsystem }: { subsystem: SubsystemHealth }) {
  const statusColors: Record<SubsystemHealth["status"], string> = {
    healthy: "border-l-green-500",
    degraded: "border-l-yellow-500",
    unhealthy: "border-l-red-500",
  };
  return (
    <Card className={`border-l-4 ${statusColors[subsystem.status]}`}>
      <CardHeader>
        <CardTitle className="text-base">{subsystem.name}</CardTitle>
        <CardDescription>{subsystem.detail}</CardDescription>
      </CardHeader>
      <CardContent>
        <span className="text-sm font-medium">
          {t("ui.status.11dc9e19")}{" "}
          {subsystem.status === "healthy"
            ? "Sehat"
            : subsystem.status === "degraded"
              ? "Terdegradasi"
              : "Tidak sehat"}
        </span>
      </CardContent>
    </Card>
  );
}

export function HealthOverview({ summary }: { summary: PlatformHealthSummary }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-lg font-semibold">{t("ui.status-platform.28501a99")}</span>
          <OverallBadge overall={summary.overall} />
        </div>
        <form action="/platform/health" method="get">
          <Button type="submit" variant="outline">
            <RefreshCw aria-hidden="true" className="size-4" />
            Perbarui
          </Button>
        </form>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {summary.subsystems.map((subsystem) => (
          <SubsystemCard key={subsystem.name} subsystem={subsystem} />
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        {t("ui.terakhir-diperiksa.5d172dc8")}
        {new Date(summary.checkedAt).toLocaleString("id-ID")}
      </p>
    </div>
  );
}

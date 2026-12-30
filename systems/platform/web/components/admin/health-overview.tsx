"use client";

import Lozenge from "@atlaskit/lozenge/new/lozenge";
import Button from "@atlaskit/button/default/button";
import SectionMessage from "@atlaskit/section-message";
import { RefreshCw } from "lucide-react";
import type { PlatformHealthSummary, SubsystemHealth } from "@/lib/health/types";
import { t } from "@/lib/i18n";

const labels: Record<PlatformHealthSummary["overall"], string> = {
  healthy: "Sehat",
  degraded: "Terdegradasi",
  unhealthy: "Tidak sehat",
};

const appearances = {
  healthy: "success",
  degraded: "warning",
  unhealthy: "danger",
} as const;

function statusLabel(status: SubsystemHealth["status"]): string {
  if (status === "healthy") return "Sehat";
  if (status === "degraded") return "Terdegradasi";
  return "Tidak sehat";
}

function OverallBadge({ overall }: { overall: PlatformHealthSummary["overall"] }) {
  return <Lozenge appearance={appearances[overall]}>{labels[overall]}</Lozenge>;
}

function SubsystemCard({ subsystem }: { subsystem: SubsystemHealth }) {
  return (
    <section
      className={`management-health-card management-health-card--${subsystem.status}`}
      aria-label={subsystem.name}
    >
      <div className="management-health-card__head">
        <h2>{subsystem.name}</h2>
        <Lozenge appearance={appearances[subsystem.status]}>
          {statusLabel(subsystem.status)}
        </Lozenge>
      </div>
      <p>{subsystem.detail}</p>
      <p className="management-health-card__status">
        {t("ui.status.11dc9e19")} {statusLabel(subsystem.status)}
      </p>
    </section>
  );
}

export function HealthOverview({ summary }: { summary: PlatformHealthSummary }) {
  return (
    <div className="management-health flex flex-col gap-6">
      {summary.overall !== "healthy" ? (
        <SectionMessage
          appearance={summary.overall === "unhealthy" ? "error" : "warning"}
          title="Perlu tindak lanjut"
        >
          <p>
            {`${t("ui.saat-ini-terdapat.2a7d9c07")}${labels[summary.overall].toLowerCase()}${t(
              "ui.pada-platform-prioritaskan-subs.1b6c8d08",
            )}`}
          </p>
        </SectionMessage>
      ) : null}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="text-lg font-semibold">{t("ui.status-platform.28501a99")}</span>
          <OverallBadge overall={summary.overall} />
        </div>
        <form action="/platform/health" method="get">
          <Button type="submit">
            <span className="management-help-label">
              <RefreshCw aria-hidden="true" className="size-4" />
              Perbarui
            </span>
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

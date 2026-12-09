import { HealthOverview } from "@/components/admin/health-overview";
import { PageHeader } from "@/components/admin/page-header";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { getPlatformHealth, summarizePlatformHealth } from "@/lib/health/service";

export default async function PlatformHealthPage() {
  const actor = await requirePlatformAdmin();
  const health = await getPlatformHealth(actor);
  const summary = summarizePlatformHealth(health);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Kesehatan platform"
        description="Status layanan berbasis metadata tanpa detail tenant atau rahasia."
      />
      <HealthOverview summary={summary} />
    </div>
  );
}

import { HealthCards } from "@/components/admin/health-cards";
import { PageHeader } from "@/components/admin/page-header";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { getPlatformHealth } from "@/lib/health/service";

export default async function PlatformHealthPage() {
  const actor = await requirePlatformAdmin();
  const health = await getPlatformHealth(actor);
  return <div className="flex flex-col gap-6"><PageHeader title="Kesehatan platform" description="Status layanan berbasis metadata tanpa detail tenant atau rahasia." /><HealthCards health={health} /></div>;
}

import { PlatformDashboard } from "@/components/platform/platform-dashboard";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { getPlatformDashboard } from "@/lib/platform/dashboard";

export default async function PlatformPage() {
  const actor = await requirePlatformAdmin();
  const data = await getPlatformDashboard(actor);
  return <PlatformDashboard data={data} />;
}

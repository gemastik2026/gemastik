import { PlatformDashboard } from "@/components/platform/platform-dashboard";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { parsePageParam } from "@/lib/management/pagination";
import { getPlatformDashboard } from "@/lib/platform/dashboard";

export default async function PlatformPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requirePlatformAdmin();
  const params = await searchParams;
  const data = await getPlatformDashboard(actor, { page: parsePageParam(params["page"]) });
  return <PlatformDashboard data={data} />;
}

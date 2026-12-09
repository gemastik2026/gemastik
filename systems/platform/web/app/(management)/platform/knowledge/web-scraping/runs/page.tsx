import { redirect } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/auth/access";
export default async function PlatformScrapeRunsPage() {
  await requirePlatformAdmin();
  redirect("/platform/knowledge/web-scraping");
}

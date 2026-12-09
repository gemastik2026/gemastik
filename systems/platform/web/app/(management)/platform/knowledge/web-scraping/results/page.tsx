import { redirect } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/auth/access";
export default async function PlatformScrapeResultsPage() {
  await requirePlatformAdmin();
  redirect("/platform/knowledge/web-scraping");
}

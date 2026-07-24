import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { RunList } from "@/components/web-scraping/run-list";
import { cancelRunAction } from "../actions";

export default async function WebScrapingRunsPage({ params }: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  await requireInstitutionAdmin(institutionSlug);

  return <div className="flex flex-col gap-6">
    <ScrapingTabs institutionSlug={institutionSlug} active="runs" />
    <RunList items={[]} institutionSlug={institutionSlug} onCancel={async (id) => {
      "use server";
      await cancelRunAction(institutionSlug, id);
    }} />
  </div>;
}

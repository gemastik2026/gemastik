import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { ResultList } from "@/components/web-scraping/result-list";

export default async function WebScrapingResultsPage({ params }: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  await requireInstitutionAdmin(institutionSlug);

  return <div className="flex flex-col gap-6">
    <ScrapingTabs institutionSlug={institutionSlug} active="results" />
    <ResultList items={[]} selected={new Set()} onToggle={() => {}} onPreview={() => {}} />
  </div>;
}

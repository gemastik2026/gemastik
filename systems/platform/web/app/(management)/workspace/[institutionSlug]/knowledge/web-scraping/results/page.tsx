import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { ResultList } from "@/components/web-scraping/result-list";
import { PageState } from "@/components/admin/page-state";
import { createAdminSupabase } from "@/lib/supabase/admin";

function domainOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return "—";
  }
}

export default async function WebScrapingResultsPage({ params }: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const result = await createAdminSupabase().from("web_scrape_item_revisions")
    .select("id,canonical_url,state,media_type,attempt")
    .eq("institution_id", membership.institutionId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (result.error) throw new Error("Hasil web scraping tidak dapat dimuat.");
  const items = result.data.map((revision) => ({
    revisionId: revision.id,
    url: revision.canonical_url,
    state: revision.state,
    change: revision.attempt > 1 ? "Re-scraped" : "New",
    mediaType: revision.media_type,
    domain: domainOf(revision.canonical_url),
  }));

  return <div className="flex flex-col gap-6">
    <ScrapingTabs institutionSlug={institutionSlug} active="results" />
    {items.length ? <ResultList items={items} /> : <PageState kind="empty" title="Belum ada hasil" description="Hasil dokumen akan muncul setelah sebuah run menyelesaikan pemrosesan halaman." />}
  </div>;
}

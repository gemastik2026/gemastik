import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { ResultList } from "@/components/web-scraping/result-list";
import { MapDiscoveryList } from "@/components/web-scraping/map-discovery-list";
import { PageState } from "@/components/admin/page-state";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { keepScrapeCandidatesAction, scrapeSelectedDiscoveriesAction } from "../actions";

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
  const supabase = createAdminSupabase();
  const result = await supabase.from("web_scrape_item_revisions")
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
  const mapRuns = await supabase.from("web_scrape_runs")
    .select("id,config_id")
    .eq("institution_id", membership.institutionId)
    .eq("operation", "map")
    .in("state", ["completed", "completed_with_errors"])
    .order("created_at", { ascending: false })
    .limit(1);
  if (mapRuns.error) throw new Error("Hasil Map tidak dapat dimuat.");
  const mapRun = mapRuns.data[0];
  const discoveries = mapRun ? await supabase.from("web_scrape_items")
    .select("id,canonical_url")
    .eq("institution_id", membership.institutionId)
    .eq("config_id", mapRun.config_id)
    .order("canonical_url")
    .limit(100) : { data: [], error: null };
  if (discoveries.error) throw new Error("Discovery Map tidak dapat dimuat.");

  return <div className="flex flex-col gap-6">
    <ScrapingTabs institutionSlug={institutionSlug} active="results" />
    {mapRun && discoveries.data.length ? <MapDiscoveryList
      configId={mapRun.config_id}
      parentRunId={mapRun.id}
      items={discoveries.data.map((item) => ({ id: item.id, url: item.canonical_url }))}
      onBatchScrape={scrapeSelectedDiscoveriesAction.bind(null, institutionSlug)}
    /> : null}
    {items.length ? <ResultList
      items={items}
      onKeep={keepScrapeCandidatesAction.bind(null, institutionSlug)}
    /> : <PageState kind="empty" title="Belum ada hasil" description="Hasil dokumen akan muncul setelah sebuah run menyelesaikan pemrosesan halaman." />}
  </div>;
}

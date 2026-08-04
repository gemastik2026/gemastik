import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { getScrapeJobCollection, getScrapeJobStateCounts, parseScrapeJobCollectionQuery } from "@/lib/web-scraping/queries";
import { ScrapeJobCollection } from "@/components/web-scraping/scrape-job-collection";

export default async function PlatformScrapeJobsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [actor, raw] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const context = createPlatformKnowledgeContext(actor);
  const query = parseScrapeJobCollectionQuery(raw);
  const [page, counts] = await Promise.all([getScrapeJobCollection({ context, query }), getScrapeJobStateCounts(context)]);
  const routeContext = { portal: "platform" as const, basePath: "/platform/knowledge", apiBasePath: "/api/platform/knowledge" };
  return <div className="flex flex-col gap-6">
    <PageHeader title="Global Web Scraping" description="Pekerjaan scraping global yang dapat dipromosikan menjadi Knowledge." />
    {page.items.length ? <ScrapeJobCollection routeContext={routeContext} page={page} counts={counts} query={query} /> : <PageState kind="empty" title="Belum ada Scrape Jobs" description="Buat pekerjaan scraping melalui portal global." />}
  </div>;
}

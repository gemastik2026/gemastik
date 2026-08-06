import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import {
  getScrapeJobCollection,
  getScrapeJobOwnerFilterOptions,
  getScrapeJobStateCounts,
  parseScrapeJobCollectionQuery,
} from "@/lib/web-scraping/queries";
import { parseResourceOwnerFilter } from "@/lib/resources/management-context";
import { createPlatformKnowledgeRouteContext } from "@/components/knowledge/knowledge-route-context";
import { ScrapeJobCollection } from "@/components/web-scraping/scrape-job-collection";

export default async function PlatformScrapeJobsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [actor, raw] = await Promise.all([requirePlatformAdmin(), searchParams]);
  const context = createPlatformKnowledgeContext(actor);
  const ownerFilter = parseResourceOwnerFilter(raw.owner);
  const query = parseScrapeJobCollectionQuery(raw);
  const [page, counts, ownerOptions] = await Promise.all([
    getScrapeJobCollection({ context, ownerFilter, query }),
    getScrapeJobStateCounts(context, ownerFilter),
    getScrapeJobOwnerFilterOptions(context),
  ]);
  const routeContext = createPlatformKnowledgeRouteContext();
  const ownerFilterValue = ownerFilter.kind === "all"
    ? undefined
    : ownerFilter.kind === "platform" ? "platform" : ownerFilter.institutionId;
  return <div className="flex flex-col gap-6">
    <PageHeader title="Scrape Jobs" description="Pekerjaan scraping milik Platform dan institusi yang dapat dipromosikan menjadi Knowledge." />
    {page.items.length
      ? <ScrapeJobCollection
          routeContext={routeContext}
          page={page}
          counts={counts}
          query={query}
          ownerFilter={ownerFilterValue}
          ownerOptions={ownerOptions.map((option) => ({ value: option.institutionId!, label: `${option.institutionName ?? option.institutionSlug} · ${option.institutionStatus === "active" ? "Aktif" : "Tidak aktif"}` }))}
        />
      : <PageState kind={ownerFilter.kind === "all" ? "empty" : "filtered-empty"} title="Belum ada Scrape Jobs" description="Buat pekerjaan scraping untuk melihatnya di sini." />}
  </div>;
}

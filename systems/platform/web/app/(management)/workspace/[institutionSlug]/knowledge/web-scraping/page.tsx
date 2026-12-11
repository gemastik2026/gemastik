import { PageHeader } from "@/components/admin/page-header";
import { FirecrawlPlayground } from "@/components/web-scraping/firecrawl-playground";
import { ScrapeJobCollection } from "@/components/web-scraping/scrape-job-collection";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
import {
  getScrapeJobCollection,
  getScrapeJobStateCounts,
  parseScrapeJobCollectionQuery,
} from "@/lib/web-scraping/queries";

type PageProps = {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ScrapeJobsPage({ params, searchParams }: PageProps) {
  const [{ institutionSlug }, rawQuery] = await Promise.all([params, searchParams]);
  const context = createWorkspaceKnowledgeContext(
    await requireInstitutionAdmin(institutionSlug),
    institutionSlug,
  );
  const query = parseScrapeJobCollectionQuery(rawQuery);
  const [page, counts] = await Promise.all([
    getScrapeJobCollection({ context, query }),
    getScrapeJobStateCounts(context),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Pengambilan Web"
        description="Ambil konten publik, tinjau hasilnya, lalu terbitkan sebagai bagian dari Basis Pengetahuan instansi."
      />
      <FirecrawlPlayground institutionSlug={institutionSlug} />
      <ScrapeJobCollection
        institutionSlug={institutionSlug}
        page={page}
        counts={counts}
        query={query}
      />
    </div>
  );
}

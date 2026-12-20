import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { ScrapeJobDetail } from "@/components/web-scraping/scrape-job-detail";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
import { readSearchParam } from "@/lib/management/query";
import { getScrapeJobDetail } from "@/lib/web-scraping/queries";
import type { ScrapeJobDetailQuery } from "@/lib/web-scraping/job-schema";

type PageProps = {
  params: Promise<{ institutionSlug: string; jobId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ScrapeJobDetailPage({ params, searchParams }: PageProps) {
  const [{ institutionSlug, jobId }, rawQuery] = await Promise.all([params, searchParams]);
  const context = createWorkspaceKnowledgeContext(
    await requireInstitutionAdmin(institutionSlug),
    institutionSlug,
  );
  if (!UUID_PATTERN.test(jobId)) notFound();
  const query: ScrapeJobDetailQuery = {
    cursor: readSearchParam(rawQuery["cursor"]) ?? null,
    resultId: null,
    artifact: null,
    download: false,
  };
  const job = await getScrapeJobDetail({ context, jobId, query });
  if (!job) notFound();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Scrape Job" description={job.sourceUrl} />
      <ScrapeJobDetail institutionSlug={institutionSlug} job={job} />
    </div>
  );
}

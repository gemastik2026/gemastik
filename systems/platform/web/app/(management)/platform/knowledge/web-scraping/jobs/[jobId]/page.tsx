import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import { ScrapeJobDetail } from "@/components/web-scraping/scrape-job-detail";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { readSearchParam } from "@/lib/management/query";
import { parsePageParam } from "@/lib/management/pagination";
import { getScrapeJobDetail } from "@/lib/web-scraping/queries";
import type { ScrapeJobDetailQuery } from "@/lib/web-scraping/job-schema";
import { t } from "@/lib/i18n";

type PageProps = {
  params: Promise<{ jobId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PlatformScrapeJobPage({ params, searchParams }: PageProps) {
  const [{ jobId }, rawQuery] = await Promise.all([params, searchParams]);
  const actor = await requirePlatformAdmin();
  const context = createPlatformKnowledgeContext(actor);
  if (!UUID_PATTERN.test(jobId)) notFound();
  const query: ScrapeJobDetailQuery = {
    cursor: readSearchParam(rawQuery["cursor"]) ?? null,
    resultId: null,
    artifact: null,
    download: false,
    attemptsPage: parsePageParam(rawQuery["attemptsPage"]),
    resultsPage: parsePageParam(rawQuery["resultsPage"]),
    discoveriesPage: parsePageParam(rawQuery["discoveriesPage"]),
    knowledgeLinksPage: parsePageParam(rawQuery["knowledgeLinksPage"]),
  };
  const job = await getScrapeJobDetail({ context, jobId, query });
  if (!job) notFound();
  const paginationCurrent = {
    attemptsPage: rawQuery["attemptsPage"] ? String(rawQuery["attemptsPage"]) : undefined,
    resultsPage: rawQuery["resultsPage"] ? String(rawQuery["resultsPage"]) : undefined,
    discoveriesPage: rawQuery["discoveriesPage"] ? String(rawQuery["discoveriesPage"]) : undefined,
    knowledgeLinksPage: rawQuery["knowledgeLinksPage"]
      ? String(rawQuery["knowledgeLinksPage"])
      : undefined,
  };
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Scrape Job" description={job.sourceUrl} />
      <div className="rounded-lg border p-4">
        <dl className="grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.pemilik.be44a1e5")}</dt>
            <dd>
              <ResourceOwnerLabel owner={job.owner} />
            </dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.state.a7250206")}</dt>
            <dd>{job.state}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.results.612e12d2")}</dt>
            <dd>{job.results.totalItems ?? job.results.items.length}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">{t("ui.attempts.5a29585e")}</dt>
            <dd>{job.attemptCount}</dd>
          </div>
        </dl>
      </div>
      <ScrapeJobDetail
        portal="platform"
        job={job}
        paginationBase={{
          pathname: `/platform/knowledge/web-scraping/jobs/${jobId}`,
          current: paginationCurrent,
        }}
      />
    </div>
  );
}

import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { getScrapeJobDetail } from "@/lib/web-scraping/queries";

export default async function PlatformScrapeJobPage({ params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const job = await getScrapeJobDetail({ context: createPlatformKnowledgeContext(await requirePlatformAdmin()), jobId, query: { cursor: null, resultId: null, artifact: null, download: false } });
  if (!job) notFound();
  return <div className="flex flex-col gap-6"><PageHeader title="Global Scrape Job" description={job.sourceUrl} /><div className="rounded-lg border p-4"><p>State: {job.state}</p><p>Results: {job.results.items.length}</p><p>Attempts: {job.attemptCount}</p></div></div>;
}

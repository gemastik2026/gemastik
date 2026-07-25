import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { ConfigurationList } from "@/components/web-scraping/configuration-list";
import { PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import {
  disableConfigurationAction,
  pauseConfigurationAction,
  runNowAction,
} from "./actions";

export default async function WebScrapingPage({ params }: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  await requireInstitutionAdmin(institutionSlug);

  return <div className="flex flex-col gap-6">
    <PageHeader wide title="Web Scraping" description="Scrape, crawl, and map public web content into knowledge sources."
      action={<Link href={`/workspace/${institutionSlug}/knowledge/web-scraping/new`}><Button>New Configuration</Button></Link>}
    />
    <ScrapingTabs institutionSlug={institutionSlug} active="configurations" />
    <ConfigurationList
      items={[]}
      onRunNow={runNowAction.bind(null, institutionSlug)}
      onPause={pauseConfigurationAction.bind(null, institutionSlug)}
      onDisable={disableConfigurationAction.bind(null, institutionSlug)}
    />
  </div>;
}

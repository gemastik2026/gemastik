import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { ConfigurationList } from "@/components/web-scraping/configuration-list";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { Button } from "@/components/ui/button";
import { createAdminSupabase } from "@/lib/supabase/admin";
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
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const supabase = createAdminSupabase();
  const [configsResult, runsResult] = await Promise.all([
    supabase.from("web_scrape_configs")
      .select("id,name,operation,state,schedule_cron,next_run_at")
      .eq("institution_id", membership.institutionId)
      .order("created_at", { ascending: false }),
    supabase.from("web_scrape_runs")
      .select("config_id,started_at,completed_at,created_at")
      .eq("institution_id", membership.institutionId)
      .order("created_at", { ascending: false }),
  ]);
  if (configsResult.error || runsResult.error) throw new Error("Konfigurasi web scraping tidak dapat dimuat.");

  const lastRunByConfig = new Map<string, string>();
  for (const run of runsResult.data) {
    if (!lastRunByConfig.has(run.config_id)) {
      lastRunByConfig.set(run.config_id, run.completed_at ?? run.started_at ?? run.created_at);
    }
  }
  const items = configsResult.data.map((config) => ({
    id: config.id,
    name: config.name,
    operation: config.operation,
    state: config.state,
    scheduleCron: config.schedule_cron,
    lastRunAt: lastRunByConfig.get(config.id) ?? null,
    nextRunAt: config.next_run_at,
  }));

  return <div className="flex flex-col gap-6">
    <PageHeader wide title="Web Scraping" description="Scrape, crawl, and map public web content into knowledge sources."
      action={<Link href={`/workspace/${institutionSlug}/knowledge/web-scraping/new`}><Button>New Configuration</Button></Link>}
    />
    <ScrapingTabs institutionSlug={institutionSlug} active="configurations" />
    {items.length ? <ConfigurationList
      items={items}
      onRunNow={runNowAction.bind(null, institutionSlug)}
      onPause={pauseConfigurationAction.bind(null, institutionSlug)}
      onDisable={disableConfigurationAction.bind(null, institutionSlug)}
    /> : <PageState kind="empty" title="Belum ada konfigurasi" description="Buat konfigurasi untuk menjalankan scrape, batch scrape, map, atau crawl." />}
  </div>;
}

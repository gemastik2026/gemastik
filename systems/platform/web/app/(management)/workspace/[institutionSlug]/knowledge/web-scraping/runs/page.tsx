import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { RunList } from "@/components/web-scraping/run-list";
import { PageState } from "@/components/admin/page-state";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { cancelRunAction } from "../actions";

function count(value: unknown, key: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0;
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : 0;
}

export default async function WebScrapingRunsPage({ params }: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const result = await createAdminSupabase().from("web_scrape_runs")
    .select("id,config_id,state,trigger,started_at,completed_at,counts")
    .eq("institution_id", membership.institutionId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (result.error) throw new Error("Riwayat web scraping tidak dapat dimuat.");
  const items = result.data.map((run) => ({
    id: run.id,
    configId: run.config_id,
    state: run.state,
    trigger: run.trigger,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    totalItems: count(run.counts, "processed") + count(run.counts, "unchanged") + count(run.counts, "failed"),
    failedItems: count(run.counts, "failed"),
  }));

  return <div className="flex flex-col gap-6">
    <ScrapingTabs institutionSlug={institutionSlug} active="runs" />
    {items.length ? <RunList items={items} institutionSlug={institutionSlug} onCancel={async (id) => {
      "use server";
      await cancelRunAction(institutionSlug, id);
    }} /> : <PageState kind="empty" title="Belum ada run" description="Jalankan salah satu konfigurasi web scraping untuk melihat progres dan riwayat di sini." />}
  </div>;
}

import { requireInstitutionAdmin } from "@/lib/auth/access";
import { RunDetail } from "@/components/web-scraping/run-detail";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { notFound } from "next/navigation";
import { cancelRunAction } from "../../actions";

function count(value: unknown, key: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0;
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : 0;
}

export default async function RunDetailPage({ params }: {
  params: Promise<{ institutionSlug: string; runId: string }>;
}) {
  const { institutionSlug, runId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const supabase = createAdminSupabase();
  const runResult = await supabase.from("web_scrape_runs")
    .select("id,state,counts")
    .eq("id", runId)
    .eq("institution_id", membership.institutionId)
    .maybeSingle();
  if (runResult.error) throw new Error("Detail run tidak dapat dimuat.");
  if (!runResult.data) notFound();

  const runItemsResult = await supabase.from("web_scrape_run_items")
    .select("id,item_id,outcome,failure_code")
    .eq("run_id", runId)
    .eq("institution_id", membership.institutionId)
    .order("created_at", { ascending: true });
  if (runItemsResult.error) throw new Error("Item run tidak dapat dimuat.");
  const itemIds = runItemsResult.data.map((item) => item.item_id);
  const sourceItemsResult = itemIds.length ? await supabase.from("web_scrape_items")
    .select("id,canonical_url")
    .eq("institution_id", membership.institutionId)
    .in("id", itemIds) : { data: [], error: null };
  if (sourceItemsResult.error) throw new Error("URL item run tidak dapat dimuat.");
  const urlByItemId = new Map(sourceItemsResult.data.map((item) => [item.id, item.canonical_url]));
  const run = runResult.data;
  const items = runItemsResult.data.map((item) => ({
    id: item.id,
    url: urlByItemId.get(item.item_id) ?? item.item_id,
    state: item.outcome,
    error: item.failure_code,
  }));

  return <div className="flex flex-col gap-6">
    <RunDetail
      run={{
        id: run.id,
        state: run.state,
        totalItems: count(run.counts, "processed") + count(run.counts, "unchanged") + count(run.counts, "failed"),
        failedItems: count(run.counts, "failed"),
      }}
      items={items}
      onCancel={async (id) => {
        "use server";
        await cancelRunAction(institutionSlug, id);
      }}
    />
  </div>;
}

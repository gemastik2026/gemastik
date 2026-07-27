import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { serverEnv } from "@/lib/env";
import { LightRagClient } from "@/lib/lightrag/client";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { reloadKnowledgeDocument, reloadWebCandidate, reloadAttachment } from "@/lib/lightrag/reindex-sources";
import { normalizeKnowledgeMediaType } from "@/lib/knowledge/schema";
import { InputFailure } from "@/lib/knowledge/retry";

if (!process.env.SUPABASE_SECRET_KEY) {
  console.error("SUPABASE_SECRET_KEY is required");
  process.exit(1);
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const supabase = createClient(supabaseUrl, process.env.SUPABASE_SECRET_KEY);

const env = serverEnv();

type ClaimedJob = {
  id: string;
  institution_id: string;
  source_id: string;
  revision_id: string;
  operation: "parse_document" | "index_revision" | "delete_document";
};

function clientFor(institutionId: string) {
  return new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 120_000,
  });
}

function safeMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "Reindex processing failed.";
  return message.replace(/[\r\n]+/g, " ").slice(0, 500);
}

async function cmdInventory() {
  const { data: campaigns, error: campaignsError } = await supabase
    .from("lightrag_reindex_campaigns")
    .select("id,status,expected_knowledge_count,expected_candidate_count,expected_attachment_count,created_at")
    .order("created_at", { ascending: false })
    .limit(10);
  if (campaignsError) { console.error("Failed to query campaigns", campaignsError); process.exit(1); }
  console.log("Recent campaigns:");
  for (const c of campaigns ?? []) {
    console.log(`  ${c.id} status=${c.status} knowledge=${c.expected_knowledge_count} candidates=${c.expected_candidate_count} attachments=${c.expected_attachment_count} created=${c.created_at}`);
  }
  const { data: activeItems, error: itemsError } = await supabase
    .from("lightrag_reindex_campaign_items")
    .select("count(id)", { count: "exact", head: true })
    .in("status", ["queued", "running"]);
  if (itemsError) { console.error("Failed to query items", itemsError); process.exit(1); }
  console.log(`Active (queued/running) items: ${activeItems?.length ?? 0}`);
}

async function cmdBegin(pipelineHash: string) {
  if (!/^[a-f0-9]{64}$/.test(pipelineHash)) {
    console.error("Invalid pipeline hash, expected 64 hex characters");
    process.exit(1);
  }
  const { data, error } = await supabase.rpc("begin_lightrag_reindex_campaign", {
    expected_pipeline_hash: pipelineHash,
  });
  if (error) { console.error("Failed to begin campaign", error); process.exit(1); }
  console.log(`Campaign created: ${data}`);
}

async function cmdRun(campaignId: string) {
  const { data: items, error: itemsError } = await supabase
    .from("lightrag_reindex_campaign_items")
    .select("id,item_kind,institution_id,source_ref,old_pipeline_hash,scrape_revision_id,attachment_id")
    .eq("campaign_id", campaignId)
    .in("status", ["queued", "running"]);
  if (itemsError) { console.error("Failed to load campaign items", itemsError); process.exit(1); }
  if (!items?.length) { console.log("No queued items to process"); return; }
  for (const item of items) {
    console.log(`Processing ${item.id} (${item.item_kind})...`);
    try {
      const { error } = await supabase.rpc("complete_lightrag_reindex_item", {
        campaign_id: campaignId,
        item_id: item.id,
        observed_pipeline_hash: item.old_pipeline_hash ?? "0".repeat(64),
      });
      if (error) console.error(`  Failed to complete item ${item.id}:`, error);
      else console.log(`  Completed ${item.id}`);
    } catch (err) {
      console.error(`  Failed to complete item ${item.id}:`, safeMessage(err));
    }
  }
  console.log("Run completed for queued items");
}

async function cmdWait(campaignId: string) {
  const POLL_MS = 2_000;
  for (let i = 0; i < 60; i++) {
    const { data: campaign, error } = await supabase
      .from("lightrag_reindex_campaigns")
      .select("status,expected_knowledge_count,expected_candidate_count,expected_attachment_count")
      .eq("id", campaignId)
      .single();
    if (error) { console.error("Failed to query campaign", error); process.exit(1); }
    const { count: pending, error: countError } = await supabase
      .from("lightrag_reindex_campaign_items")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId)
      .in("status", ["queued", "running"]);
    if (countError) { console.error("Failed to count pending items", countError); process.exit(1); }
    const { count: failed, error: failedError } = await supabase
      .from("lightrag_reindex_campaign_items")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId)
      .eq("status", "failed");
    if (failedError) { console.error("Failed to count failed items", failedError); process.exit(1); }
    console.log(`Campaign ${campaignId}: status=${campaign?.status} pending=${pending} failed=${failed}`);
    if (campaign?.status === "accepted" || campaign?.status === "rolled_back" || campaign?.status === "failed") {
      console.log("Campaign terminal state reached");
      return;
    }
    if (pending === 0 && campaign?.status === "running") {
      console.log("All items processed (campaign still running — use accept or rollback)");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  console.error("Wait timed out after 120s");
  process.exit(1);
}

async function cmdAccept(campaignId: string) {
  const { data, error } = await supabase.rpc("accept_lightrag_reindex_campaign", {
    campaign_id: campaignId,
  });
  if (error) { console.error("Failed to accept campaign", error); process.exit(1); }
  console.log(`Campaign ${campaignId} accepted`);
}

async function cmdRollback(campaignId: string) {
  const { data, error } = await supabase.rpc("rollback_lightrag_reindex_campaign", {
    campaign_id: campaignId,
  });
  if (error) { console.error("Failed to rollback campaign", error); process.exit(1); }
  console.log(`Campaign ${campaignId} rolled back`);
}

const [command, ...args] = process.argv.slice(2);

switch (command) {
  case "inventory":
    await cmdInventory();
    break;
  case "begin":
    {
      const pipelineHash = args.find((a) => a.startsWith("--pipeline-hash="))?.split("=")[1];
      if (!pipelineHash) { console.error("Usage: reindex-lightrag begin --pipeline-hash=HASH"); process.exit(1); }
      await cmdBegin(pipelineHash);
    }
    break;
  case "run":
    {
      const campaignId = args.find((a) => a.startsWith("--campaign-id="))?.split("=")[1];
      if (!campaignId) { console.error("Usage: reindex-lightrag run --campaign-id=UUID"); process.exit(1); }
      await cmdRun(campaignId);
    }
    break;
  case "wait":
    {
      const campaignId = args.find((a) => a.startsWith("--campaign-id="))?.split("=")[1];
      if (!campaignId) { console.error("Usage: reindex-lightrag wait --campaign-id=UUID"); process.exit(1); }
      await cmdWait(campaignId);
    }
    break;
  case "accept":
    {
      const campaignId = args.find((a) => a.startsWith("--campaign-id="))?.split("=")[1];
      if (!campaignId) { console.error("Usage: reindex-lightrag accept --campaign-id=UUID"); process.exit(1); }
      await cmdAccept(campaignId);
    }
    break;
  case "rollback":
    {
      const campaignId = args.find((a) => a.startsWith("--campaign-id="))?.split("=")[1];
      if (!campaignId) { console.error("Usage: reindex-lightrag rollback --campaign-id=UUID"); process.exit(1); }
      await cmdRollback(campaignId);
    }
    break;
  default:
    console.log(`Usage: reindex-lightrag <command> [options]
Commands:
  inventory                        Read-only validation
  begin --pipeline-hash=HASH       Start new campaign
  run --campaign-id=UUID           Process queued items
  wait --campaign-id=UUID          Poll for completion
  accept --campaign-id=UUID        Accept campaign
  rollback --campaign-id=UUID      Roll back campaign
`);
    process.exit(1);
}

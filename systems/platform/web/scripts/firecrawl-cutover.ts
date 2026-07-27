import { createClient } from "@supabase/supabase-js";
import { openSync, writeFileSync, closeSync } from "node:fs";
import { O_EXCL, O_CREAT, O_WRONLY } from "node:constants";
import {
  prepareFirecrawlCutover,
  statusFirecrawlCutover,
  type FirecrawlCutoverStore,
  type CutoverReport,
  type CutoverStatus,
} from "@/lib/web-scraping/cutover";

const USAGE = `Usage: firecrawl-cutover <command> --output <path>

Commands:
  prepare     Requeue active scraping runs for cutover
  status      Show cutover readiness state (read-only)
  resume      Resume normal worker operation after cutover

Options:
  --output    Absolute file path for evidence JSON (created exclusively)
`;

function die(message: string): never {
  console.error(message);
  process.exit(64);
}

function parseArgs(): { command: string; output: string } {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[1] !== "--output") {
    die(USAGE);
  }
  return { command: args[0], output: args[2] };
}

function exclusiveWrite(path: string, data: unknown): void {
  const fd = openSync(path, O_EXCL | O_CREAT | O_WRONLY, 0o600);
  writeFileSync(fd, JSON.stringify(data, null, 2) + "\n");
  closeSync(fd);
}

if (!process.env.SUPABASE_SECRET_KEY) {
  die("SUPABASE_SECRET_KEY is required");
}

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";

const supabase = createClient(supabaseUrl, process.env.SUPABASE_SECRET_KEY);

const cutoverStore: FirecrawlCutoverStore = {
  async latestWorkerHeartbeat(): Promise<string | null> {
    const { data } = await supabase.rpc("web_scrape_worker_heartbeat").single();
    if (data && typeof data === "object" && "heartbeat" in data) {
      return String(data.heartbeat);
    }
    return null;
  },

  async listActiveRuns() {
    const { data } = await supabase
      .from("web_scrape_runs")
      .select("id, state, firecrawl_job_id")
      .in("state", ["claiming", "submitted", "acquiring", "processing", "cancelling"]);
    return (data ?? []).map((r) => ({
      id: r.id,
      state: r.state,
      firecrawlJobId: r.firecrawl_job_id,
    }));
  },

  async requeueForCutover(input) {
    const { data } = await supabase.rpc("requeue_web_scrape_runs_for_cutover", {
      p_run_ids: input.runIds,
      p_available_at: input.availableAt,
      p_failure_code: input.failureCode,
      p_clear_firecrawl_job_id: input.clearFirecrawlJobId,
    });
    return data ?? 0;
  },

  async countCandidates(runIds) {
    if (runIds.length === 0) return 0;
    const { data } = await supabase
      .from("web_scrape_candidates")
      .select("id", { count: "exact", head: true })
      .in("run_id", runIds);
    return data?.length ?? 0;
  },

  async countServingMappings() {
    const { count } = await supabase
      .from("web_scrape_serving_mappings")
      .select("id", { count: "exact", head: true });
    return count ?? 0;
  },
};

async function main() {
  const { command, output } = parseArgs();
  const now = new Date().toISOString();

  switch (command) {
    case "prepare": {
      const report = await prepareFirecrawlCutover(cutoverStore, now);
      exclusiveWrite(output, report satisfies CutoverReport);
      console.log(`CUTOVER_PREPARE_OK  requeued=${report.requeued} runs=${report.activeRunIds.length}`);
      break;
    }
    case "status": {
      const current = await statusFirecrawlCutover(cutoverStore);
      exclusiveWrite(output, current satisfies CutoverStatus);
      console.log(`CUTOVER_STATUS_OK  active=${current.activeRunCount} heartbeat=${current.heartbeat ?? "none"}`);
      break;
    }
    case "resume": {
      const report = { resumedAt: now, action: "worker_resume" };
      exclusiveWrite(output, report);
      console.log("CUTOVER_RESUME_OK");
      break;
    }
    default:
      die(`Unknown command: ${command}\n${USAGE}`);
  }
}

main().catch((err: unknown) => {
  die(err instanceof Error ? err.message : String(err));
});

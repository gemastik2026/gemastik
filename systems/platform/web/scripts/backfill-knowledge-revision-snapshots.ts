import { createClient } from "@supabase/supabase-js";
import {
  createKnowledgeSnapshotBackfillPorts,
  parseBackfillOptions,
  runKnowledgeSnapshotBackfill,
} from "@/lib/knowledge/snapshots";
import type { Database } from "@/lib/supabase/database.types";

if (!process.env.SUPABASE_SECRET_KEY) {
  console.error("SUPABASE_SECRET_KEY is required");
  process.exit(1);
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const supabase = createClient<Database>(supabaseUrl, process.env.SUPABASE_SECRET_KEY);

async function main(): Promise<void> {
  const options = parseBackfillOptions(process.argv.slice(2));
  const summary = await runKnowledgeSnapshotBackfill(options, createKnowledgeSnapshotBackfillPorts(supabase));
  process.stdout.write(JSON.stringify(summary) + "\n");
  if (summary.conflicts > 0 || summary.failed > 0) {
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Backfill failed.";
  console.error(`[backfill-knowledge-snapshots] ${message}`);
  process.exit(2);
});

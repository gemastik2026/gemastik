import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import { LightRagClient } from "@/lib/lightrag/client";
import { purgeExpiredSessionAttachments } from "@/lib/gov-agent/attachments/cleanup";

if (!process.env.SUPABASE_SECRET_KEY) {
  console.error("SUPABASE_SECRET_KEY is required");
  process.exit(1);
}

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";

const supabase = createClient(supabaseUrl, process.env.SUPABASE_SECRET_KEY);

const env = serverEnv();
const lightragClient = new LightRagClient({
  baseUrl: env.LIGHTRAG_ADAPTER_URL,
  token: env.LIGHTRAG_SERVICE_TOKEN,
  signingSecret: env.LIGHTRAG_SIGNING_SECRET,
  timeoutMs: 20_000,
});

async function purgeExpiredAgentData() {
  const report = await purgeExpiredSessionAttachments({
    db: supabase,
    workspaceSecret: env.LIGHTRAG_WORKSPACE_SECRET,
    lightragClient,
  });

  console.log("Purge completed:");
  console.log(`  sessions_purged: ${report.sessionsPurged}`);
  console.log(`  attachments_cleaned: ${report.attachmentsCleaned}`);
  console.log(`  lightrag_docs_deleted: ${report.lightragDocsDeleted}`);
  console.log(`  storage_files_deleted: ${report.storageFilesDeleted}`);

  if (report.errors.length > 0) {
    console.error("Errors during purge:");
    for (const err of report.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const total = report.sessionsPurged + report.attachmentsCleaned +
    report.lightragDocsDeleted + report.storageFilesDeleted;
  console.log(`Total records purged: ${total}`);
}

purgeExpiredAgentData();

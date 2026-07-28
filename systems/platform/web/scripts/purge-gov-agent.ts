import { createClient } from "@supabase/supabase-js";
import { purgeExpiredSessionAttachments } from "@/lib/gov-agent/attachments/cleanup";

if (!process.env.SUPABASE_SECRET_KEY) {
  console.error("SUPABASE_SECRET_KEY is required");
  process.exit(1);
}

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";

const supabase = createClient(supabaseUrl, process.env.SUPABASE_SECRET_KEY);

async function purgeExpiredAgentData() {
  const report = await purgeExpiredSessionAttachments({
    db: supabase,
  });

  console.log("Purge completed:");
  console.log(`  sessions_purged: ${report.sessionsPurged}`);
  console.log(`  attachments_cleaned: ${report.attachmentsCleaned}`);
  console.log(`  storage_files_deleted: ${report.storageFilesDeleted}`);

  if (report.errors.length > 0) {
    console.error("Errors during purge:");
    for (const err of report.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const total = report.sessionsPurged + report.attachmentsCleaned +
    report.storageFilesDeleted;
  console.log(`Total records purged: ${total}`);
}

purgeExpiredAgentData();

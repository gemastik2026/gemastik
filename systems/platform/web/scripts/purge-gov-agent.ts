import { createClient } from "@supabase/supabase-js";

if (!process.env.SUPABASE_SECRET_KEY) {
  console.error("SUPABASE_SECRET_KEY is required");
  process.exit(1);
}

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const supabase = createClient(supabaseUrl, process.env.SUPABASE_SECRET_KEY);

async function purgeExpiredAgentData() {
  const { data, error } = await supabase.rpc("purge_expired_agent_data");

  if (error) {
    console.error("Failed to purge expired agent data:", error.message);
    process.exit(1);
  }

  const counts = data as Record<string, number>;
  console.log("Purge completed:");
  for (const [key, value] of Object.entries(counts)) {
    console.log(`  ${key}: ${value}`);
  }
  console.log(`Total records purged: ${
    Object.values(counts).reduce((a, b) => a + b, 0)
  }`);
}

purgeExpiredAgentData();

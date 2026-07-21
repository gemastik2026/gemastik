import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY;

export const integrationEnabled = Boolean(
  url && publishableKey && secretKey &&
  process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true",
);

export function adminClient() {
  if (!url || !secretKey) throw new Error("Supabase integration env belum lengkap");
  return createClient<Database>(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function authenticatedClient(email: string, password: string) {
  if (!url || !publishableKey) throw new Error("Supabase integration env belum lengkap");
  const client = createClient<Database>(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return client;
}

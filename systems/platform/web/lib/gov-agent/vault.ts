import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { serverEnv } from "@/lib/env";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { Database } from "@/lib/supabase/database.types";

const ALGORITHM = "aes-256-gcm";

export type VaultWrite = {
  conversationId: string;
  purpose: string;
  fieldKey: string;
  value: string;
  expiresAt: string;
};

export type VaultRead = {
  id: string;
  conversationId: string;
  purpose: string;
  fieldKey: string;
};

export type VaultDelete = {
  id: string;
  conversationId: string;
};

function vaultKey(): Buffer {
  return Buffer.from(serverEnv().GOV_AGENT_VAULT_KEY, "base64");
}

function buildAAD(input: {
  conversationId: string;
  purpose: string;
  fieldKey: string;
}): Buffer {
  return Buffer.from(
    `${input.conversationId}\0${input.purpose}\0${input.fieldKey}`,
    "utf8",
  );
}

function toPostgresBytea(value: Buffer): string {
  return `\\x${value.toString("hex")}`;
}

function fromPostgresBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}

export async function putSensitiveValue(
  input: VaultWrite,
  supabase?: SupabaseClient<Database>,
): Promise<string> {
  const client = supabase ?? createAdminSupabase();

  const key = vaultKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(buildAAD(input));
  const ciphertext = Buffer.concat([
    cipher.update(input.value, "utf8"),
    cipher.final(),
  ]);
  const authenticationTag = cipher.getAuthTag();

  const { data, error } = await client
    .from("agent_sensitive_values")
    .insert({
      conversation_id: input.conversationId,
      purpose: input.purpose,
      field_key: input.fieldKey,
      ciphertext: toPostgresBytea(ciphertext),
      iv: toPostgresBytea(iv),
      authentication_tag: toPostgresBytea(authenticationTag),
      expires_at: input.expiresAt,
    })
    .select("id")
    .single();

  if (error) throw error;
  return data.id;
}

export async function readSensitiveValue(
  input: VaultRead,
  supabase?: SupabaseClient<Database>,
): Promise<string> {
  const client = supabase ?? createAdminSupabase();

  const { data, error } = await client
    .from("agent_sensitive_values")
    .select("ciphertext, iv, authentication_tag")
    .eq("id", input.id)
    .eq("conversation_id", input.conversationId)
    .eq("purpose", input.purpose)
    .eq("field_key", input.fieldKey)
    .is("deleted_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();

  if (error || !data) {
    throw new Error("VAULT_SCOPE_MISMATCH");
  }

  const key = vaultKey();
  const decipher = createDecipheriv(
    ALGORITHM,
    key,
    fromPostgresBytea(data.iv),
  );
  decipher.setAAD(buildAAD(input));
  decipher.setAuthTag(fromPostgresBytea(data.authentication_tag));

  const decrypted = Buffer.concat([
    decipher.update(fromPostgresBytea(data.ciphertext)),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
}

export async function deleteSensitiveValue(
  input: VaultDelete,
  supabase?: SupabaseClient<Database>,
): Promise<void> {
  const client = supabase ?? createAdminSupabase();

  const { error } = await client
    .from("agent_sensitive_values")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", input.id)
    .eq("conversation_id", input.conversationId);

  if (error) throw error;
}

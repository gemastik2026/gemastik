import { z } from "zod";

const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(20),
});

const serverSchema = publicSchema.extend({
  SUPABASE_SECRET_KEY: z.string().min(20),
  APP_URL: z.url(),
  OLLAMA_BASE_URL: z.string().url().refine((value) => {
    const host = new URL(value).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "ollama";
  }, "OLLAMA_BASE_URL must be local"),
  OLLAMA_MODEL: z.literal("qwen3:14b").default("qwen3:14b"),
  OLLAMA_EMBEDDING_MODEL: z.literal("nomic-embed-text").default("nomic-embed-text"),
  GOV_AGENT_INSTITUTION_SLUG: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  GOV_AGENT_AGENT_NAME: z.string().min(2).max(120),
  GOV_AGENT_VAULT_KEY: z.string().refine(
    (value) => Buffer.from(value, "base64").byteLength === 32,
    "GOV_AGENT_VAULT_KEY must decode to 32 bytes",
  ),
  GOV_AGENT_COOKIE_HASH_KEY: z.string().refine(
    (value) => Buffer.from(value, "base64").byteLength === 32,
    "GOV_AGENT_COOKIE_HASH_KEY must decode to 32 bytes",
  ),
  GOV_AGENT_TRUSTED_IP_HEADER: z.enum(["x-real-ip", "cf-connecting-ip"])
    .default("x-real-ip"),
});

export function publicEnv() {
  return publicSchema.parse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
}

export function serverEnv() {
  return serverSchema.parse({
    ...publicEnv(),
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
    APP_URL: process.env.APP_URL,
    OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL,
    OLLAMA_MODEL: process.env.OLLAMA_MODEL,
    OLLAMA_EMBEDDING_MODEL: process.env.OLLAMA_EMBEDDING_MODEL,
    GOV_AGENT_INSTITUTION_SLUG: process.env.GOV_AGENT_INSTITUTION_SLUG,
    GOV_AGENT_AGENT_NAME: process.env.GOV_AGENT_AGENT_NAME,
    GOV_AGENT_VAULT_KEY: process.env.GOV_AGENT_VAULT_KEY,
    GOV_AGENT_COOKIE_HASH_KEY: process.env.GOV_AGENT_COOKIE_HASH_KEY,
    GOV_AGENT_TRUSTED_IP_HEADER: process.env.GOV_AGENT_TRUSTED_IP_HEADER,
  });
}

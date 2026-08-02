import { z } from "zod";
import { GENERATION_MODEL } from "@/lib/ai/types";

const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(20),
});

const serverSchema = publicSchema.extend({
  SUPABASE_SECRET_KEY: z.string().min(20),
  APP_URL: z.url(),
  OLLAMA_BASE_URL: z.string().url().refine((value) => {
    const host = new URL(value).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "ollama" || host === "ai-plane-tunnel";
  }, "OLLAMA_BASE_URL must be local"),
  OLLAMA_MODEL: z.literal(GENERATION_MODEL).default(GENERATION_MODEL),
  GOV_AGENT_COOKIE_HASH_KEY: z.string().refine(
    (value) => Buffer.from(value, "base64").byteLength === 32,
    "GOV_AGENT_COOKIE_HASH_KEY must decode to 32 bytes",
  ),
  GOV_AGENT_TRUSTED_IP_HEADER: z.enum(["x-real-ip", "cf-connecting-ip"])
    .default("x-real-ip"),
  GOV_AGENT_ATTACHMENT_KEY: z.string().refine(
    (value) => Buffer.from(value, "base64").byteLength === 32,
    "GOV_AGENT_ATTACHMENT_KEY must decode to 32 bytes",
  ),
  LIGHTRAG_ADAPTER_URL: z.string().url().refine(
    (value) => new URL(value).hostname === "ai-plane-tunnel",
    "LIGHTRAG_ADAPTER_URL must use the internal SSH tunnel",
  ),
  LIGHTRAG_SERVICE_TOKEN: z.string().min(32),
  LIGHTRAG_SIGNING_SECRET: z.string().refine(
    (value) => Buffer.from(value, "base64").byteLength === 32,
    "LIGHTRAG_SIGNING_SECRET must decode to 32 bytes",
  ),
  LIGHTRAG_WORKSPACE_SECRET: z.string().refine(
    (value) => Buffer.from(value, "base64").byteLength === 32,
    "LIGHTRAG_WORKSPACE_SECRET must decode to 32 bytes",
  ),
  SKILL_CREATOR_ENABLED: z.enum(["true", "false"]).default("false")
    .transform((value) => value === "true"),
  CREATOR_SANDBOX_URL: z.string().url().refine((value) => {
    const host = new URL(value).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "ai-plane-tunnel";
  }, "CREATOR_SANDBOX_URL must use the private sandbox tunnel").optional(),
  CREATOR_SANDBOX_TOKEN: z.string().min(32).optional(),
}).superRefine((value, context) => {
  if (value.SKILL_CREATOR_ENABLED) {
    if (value.CREATOR_SANDBOX_URL === undefined) {
      context.addIssue({
        code: "custom",
        path: ["CREATOR_SANDBOX_URL"],
        message: "CREATOR_SANDBOX_URL is required when the Creator sandbox is enabled",
      });
    }
    if (value.CREATOR_SANDBOX_TOKEN === undefined) {
      context.addIssue({
        code: "custom",
        path: ["CREATOR_SANDBOX_TOKEN"],
        message: "CREATOR_SANDBOX_TOKEN is required when the Creator sandbox is enabled",
      });
    }
  }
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
    GOV_AGENT_COOKIE_HASH_KEY: process.env.GOV_AGENT_COOKIE_HASH_KEY,
    GOV_AGENT_TRUSTED_IP_HEADER: process.env.GOV_AGENT_TRUSTED_IP_HEADER,
    GOV_AGENT_ATTACHMENT_KEY: process.env.GOV_AGENT_ATTACHMENT_KEY,
    LIGHTRAG_ADAPTER_URL: process.env.LIGHTRAG_ADAPTER_URL,
    LIGHTRAG_SERVICE_TOKEN: process.env.LIGHTRAG_SERVICE_TOKEN,
    LIGHTRAG_SIGNING_SECRET: process.env.LIGHTRAG_SIGNING_SECRET,
    LIGHTRAG_WORKSPACE_SECRET: process.env.LIGHTRAG_WORKSPACE_SECRET,
    SKILL_CREATOR_ENABLED: process.env.SKILL_CREATOR_ENABLED,
    CREATOR_SANDBOX_URL: process.env.CREATOR_SANDBOX_URL || undefined,
    CREATOR_SANDBOX_TOKEN: process.env.CREATOR_SANDBOX_TOKEN || undefined,
  });
}

const scrapingWorkerSchema = serverSchema.extend({
  FIRECRAWL_BASE_URL: z.string().url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "http:"
      && url.hostname === "ai-plane-tunnel"
      && url.port === "3002"
      && url.pathname === "/";
  }, "FIRECRAWL_BASE_URL must use the private AI-plane SSH tunnel"),
  SCRAPING_GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  SCRAPING_INSTITUTION_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
});

export function scrapingWorkerEnv() {
  return scrapingWorkerSchema.parse({
    ...serverEnv(),
    FIRECRAWL_BASE_URL: process.env.FIRECRAWL_BASE_URL,
    SCRAPING_GLOBAL_CONCURRENCY: process.env.SCRAPING_GLOBAL_CONCURRENCY,
    SCRAPING_INSTITUTION_CONCURRENCY: process.env.SCRAPING_INSTITUTION_CONCURRENCY,
    SKILL_CREATOR_ENABLED: process.env.SKILL_CREATOR_ENABLED,
  });
}


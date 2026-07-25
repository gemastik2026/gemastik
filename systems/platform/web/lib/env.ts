import { z } from "zod";
import { GENERATION_MODEL } from "@/lib/ai/types";

const scrapingEgressProxySchema = z.object({
  SCRAPING_EGRESS_PROXY_HOST: z.string().default("0.0.0.0"),
  SCRAPING_EGRESS_PROXY_PORT: z.coerce.number().int().min(1024).max(65535).default(3128),
  SCRAPING_EGRESS_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  SCRAPING_EGRESS_IDLE_TIMEOUT_MS: z.coerce.number().int().min(5000).max(120000).default(30000),
  SCRAPING_EGRESS_MAX_TUNNEL_BYTES: z.coerce.number().int().min(1_048_576).max(1_073_741_824).default(104_857_600),
  NODE_ENV: z.enum(["development", "production", "test"]).default("production"),
  FIRECRAWL_TEST_FIXTURE_ORIGIN: z.string().optional(),
}).refine(
  (value) => !value.FIRECRAWL_TEST_FIXTURE_ORIGIN || value.NODE_ENV === "test",
  "FIRECRAWL_TEST_FIXTURE_ORIGIN requires NODE_ENV=test",
);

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
    GOV_AGENT_INSTITUTION_SLUG: process.env.GOV_AGENT_INSTITUTION_SLUG,
    GOV_AGENT_AGENT_NAME: process.env.GOV_AGENT_AGENT_NAME,
    GOV_AGENT_VAULT_KEY: process.env.GOV_AGENT_VAULT_KEY,
    GOV_AGENT_COOKIE_HASH_KEY: process.env.GOV_AGENT_COOKIE_HASH_KEY,
    GOV_AGENT_TRUSTED_IP_HEADER: process.env.GOV_AGENT_TRUSTED_IP_HEADER,
    GOV_AGENT_ATTACHMENT_KEY: process.env.GOV_AGENT_ATTACHMENT_KEY,
    LIGHTRAG_ADAPTER_URL: process.env.LIGHTRAG_ADAPTER_URL,
    LIGHTRAG_SERVICE_TOKEN: process.env.LIGHTRAG_SERVICE_TOKEN,
    LIGHTRAG_SIGNING_SECRET: process.env.LIGHTRAG_SIGNING_SECRET,
    LIGHTRAG_WORKSPACE_SECRET: process.env.LIGHTRAG_WORKSPACE_SECRET,
  });
}

const scrapingWorkerSchema = serverSchema.extend({
  FIRECRAWL_BASE_URL: z.string().url().refine(
    (value) => new URL(value).hostname === "firecrawl-api",
    "FIRECRAWL_BASE_URL must use the internal Firecrawl service",
  ),
  SCRAPING_GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  SCRAPING_INSTITUTION_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
});

export function scrapingWorkerEnv() {
  return scrapingWorkerSchema.parse({
    ...serverEnv(),
    FIRECRAWL_BASE_URL: process.env.FIRECRAWL_BASE_URL,
    SCRAPING_GLOBAL_CONCURRENCY: process.env.SCRAPING_GLOBAL_CONCURRENCY,
    SCRAPING_INSTITUTION_CONCURRENCY: process.env.SCRAPING_INSTITUTION_CONCURRENCY,
  });
}

export function scrapingEgressProxyEnv() {
  return scrapingEgressProxySchema.parse({
    SCRAPING_EGRESS_PROXY_HOST: process.env.SCRAPING_EGRESS_PROXY_HOST,
    SCRAPING_EGRESS_PROXY_PORT: process.env.SCRAPING_EGRESS_PROXY_PORT,
    SCRAPING_EGRESS_CONNECT_TIMEOUT_MS: process.env.SCRAPING_EGRESS_CONNECT_TIMEOUT_MS,
    SCRAPING_EGRESS_IDLE_TIMEOUT_MS: process.env.SCRAPING_EGRESS_IDLE_TIMEOUT_MS,
    SCRAPING_EGRESS_MAX_TUNNEL_BYTES: process.env.SCRAPING_EGRESS_MAX_TUNNEL_BYTES,
    NODE_ENV: process.env.NODE_ENV,
    FIRECRAWL_TEST_FIXTURE_ORIGIN: process.env.FIRECRAWL_TEST_FIXTURE_ORIGIN,
  });
}

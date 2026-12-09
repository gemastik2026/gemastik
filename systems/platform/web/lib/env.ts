import { z } from "zod";
import { GENERATION_MODEL } from "@/lib/ai/types";

const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(20),
});

const LOCAL_TUNNEL_HOSTS = new Set(["127.0.0.1", "localhost", "host.docker.internal"]);

function usesLocalTunnel(value: string, port: string) {
  const url = new URL(value);
  return (
    url.protocol === "http:" &&
    LOCAL_TUNNEL_HOSTS.has(url.hostname) &&
    url.port === port &&
    url.pathname === "/"
  );
}

const serverSchema = publicSchema.extend({
  SUPABASE_SECRET_KEY: z.string().min(20),
  APP_URL: z.url(),
  OLLAMA_BASE_URL: z.url().refine((value) => {
    const host = new URL(value).hostname;
    return LOCAL_TUNNEL_HOSTS.has(host) || host === "ollama";
  }, "OLLAMA_BASE_URL must be local"),
  OLLAMA_MODEL: z.literal(GENERATION_MODEL).default(GENERATION_MODEL),
  GOV_AGENT_COOKIE_HASH_KEY: z
    .string()
    .refine(
      (value) => Buffer.from(value, "base64").byteLength === 32,
      "GOV_AGENT_COOKIE_HASH_KEY must decode to 32 bytes",
    ),
  GOV_AGENT_TRUSTED_IP_HEADER: z.enum(["x-real-ip", "cf-connecting-ip"]).default("x-real-ip"),
  GOV_AGENT_ATTACHMENT_KEY: z
    .string()
    .refine(
      (value) => Buffer.from(value, "base64").byteLength === 32,
      "GOV_AGENT_ATTACHMENT_KEY must decode to 32 bytes",
    ),
  LIGHTRAG_ADAPTER_URL: z
    .url()
    .refine(
      (value) => usesLocalTunnel(value, "19621"),
      "LIGHTRAG_ADAPTER_URL must use the local SSH tunnel (host.docker.internal:19621 or 127.0.0.1:19621)",
    ),
  LIGHTRAG_SERVICE_TOKEN: z.string().min(32),
  LIGHTRAG_SIGNING_SECRET: z
    .string()
    .refine(
      (value) => Buffer.from(value, "base64").byteLength === 32,
      "LIGHTRAG_SIGNING_SECRET must decode to 32 bytes",
    ),
  LIGHTRAG_WORKSPACE_SECRET: z
    .string()
    .refine(
      (value) => Buffer.from(value, "base64").byteLength === 32,
      "LIGHTRAG_WORKSPACE_SECRET must decode to 32 bytes",
    ),
});

export function publicEnv() {
  return publicSchema.parse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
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
  });
}

const scrapingWorkerSchema = serverSchema.extend({
  FIRECRAWL_BASE_URL: z
    .url()
    .refine(
      (value) => usesLocalTunnel(value, "13002"),
      "FIRECRAWL_BASE_URL must use the local SSH tunnel (host.docker.internal:13002 or 127.0.0.1:13002)",
    ),
  SCRAPING_GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
});

export function scrapingWorkerEnv() {
  return scrapingWorkerSchema.parse({
    ...serverEnv(),
    FIRECRAWL_BASE_URL: process.env.FIRECRAWL_BASE_URL,
    SCRAPING_GLOBAL_CONCURRENCY: process.env.SCRAPING_GLOBAL_CONCURRENCY,
  });
}

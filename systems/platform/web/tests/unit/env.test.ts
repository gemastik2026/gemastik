import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { scrapingWorkerEnv, serverEnv } from "@/lib/env";

const originalEnv = { ...process.env };
const key = Buffer.alloc(32, 7).toString("base64");

function setValidServerEnvironment() {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key-at-least-20",
    SUPABASE_SECRET_KEY: "secret-key-at-least-20-characters",
    APP_URL: "http://localhost:3000",
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    GOV_AGENT_INSTITUTION_SLUG: "pemkab-bojonegoro",
    GOV_AGENT_AGENT_NAME: "PPID Agent",
    MCP_CREDENTIAL_KEY_BASE64: key,
    GOV_AGENT_COOKIE_HASH_KEY: key,
    GOV_AGENT_ATTACHMENT_KEY: key,
    GOV_AGENT_TRUSTED_IP_HEADER: "x-real-ip",
    LIGHTRAG_ADAPTER_URL: "http://ai-plane-tunnel:19621",
    LIGHTRAG_SERVICE_TOKEN: "lightrag-service-token-at-least-32-characters",
    LIGHTRAG_SIGNING_SECRET: key,
    LIGHTRAG_WORKSPACE_SECRET: key,
  });
  delete process.env.OLLAMA_MODEL;
}

describe("serverEnv locked generation model", () => {
  beforeEach(setValidServerEnvironment);

  afterEach(() => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, originalEnv);
  });

  it("defaults OLLAMA_MODEL to Gemma 4 26B", () => {
    expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:26b");
    expect(serverEnv().OLLAMA_MODEL).toBe(GENERATION_MODEL);
  });

  it("accepts only the exact Gemma 4 26B tag", () => {
    process.env.OLLAMA_MODEL = "gemma4:26b";
    expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:26b");
  });

  it("rejects the former platform generation tag", () => {
    process.env.OLLAMA_MODEL = "gemma4:e2b-it-bf16";
    expect(() => serverEnv()).toThrow();
  });

  it("rejects the former Qwen tag", () => {
    process.env.OLLAMA_MODEL = "qwen3:14b";
    expect(() => serverEnv()).toThrow();
  });

  it("accepts the internal Tailscale egress proxy for LightRAG", () => {
    expect(serverEnv().LIGHTRAG_ADAPTER_URL).toBe("http://ai-plane-tunnel:19621");
  });

  it("rejects a public LightRAG endpoint with Tailscale guidance", () => {
    process.env.LIGHTRAG_ADAPTER_URL = "https://lightrag.example.com";
    expect(() => serverEnv()).toThrow("LIGHTRAG_ADAPTER_URL must use the internal Tailscale egress proxy");
  });
});

describe("serverEnv SKILL_CREATOR_ENABLED feature flag", () => {
  beforeEach(setValidServerEnvironment);

  afterEach(() => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, originalEnv);
  });

  it("defaults to disabled when unset", () => {
    delete process.env.SKILL_CREATOR_ENABLED;
    expect(serverEnv().SKILL_CREATOR_ENABLED).toBe(false);
  });

  it("enables for the literal string true", () => {
    process.env.SKILL_CREATOR_ENABLED = "true";
    process.env.OLLAMA_BASE_URL = "http://ai-plane-tunnel:11434";
    expect(serverEnv().SKILL_CREATOR_ENABLED).toBe(true);
  });

  it("rejects a loopback Ollama endpoint when Creator is enabled", () => {
    process.env.SKILL_CREATOR_ENABLED = "true";
    expect(() => serverEnv()).toThrow(
      "SKILL_CREATOR_ENABLED requires OLLAMA_BASE_URL=http://ai-plane-tunnel:11434",
    );
  });

  it("disables for the literal string false", () => {
    process.env.SKILL_CREATOR_ENABLED = "false";
    expect(serverEnv().SKILL_CREATOR_ENABLED).toBe(false);
  });

  it("rejects non-boolean values", () => {
    process.env.SKILL_CREATOR_ENABLED = "1";
    expect(() => serverEnv()).toThrow();
  });
});

describe("scrapingWorkerEnv FIRECRAWL_BASE_URL validation", () => {
  beforeEach(() => {
    setValidServerEnvironment();
    process.env.FIRECRAWL_BASE_URL = "http://ai-plane-tunnel:3002";
    process.env.SCRAPING_GLOBAL_CONCURRENCY = "2";
    process.env.SCRAPING_INSTITUTION_CONCURRENCY = "1";
  });

  afterEach(() => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, originalEnv);
  });

  it("accepts the private Tailscale AI-plane egress proxy", () => {
    expect(scrapingWorkerEnv().FIRECRAWL_BASE_URL).toBe("http://ai-plane-tunnel:3002");
  });

  it("rejects the former firecrawl-api hostname", () => {
    process.env.FIRECRAWL_BASE_URL = "http://firecrawl-api:3002";
    expect(() => scrapingWorkerEnv()).toThrow();
  });

  it("rejects HTTPS scheme", () => {
    process.env.FIRECRAWL_BASE_URL = "https://ai-plane-tunnel:3002";
    expect(() => scrapingWorkerEnv()).toThrow();
  });

  it("rejects a public host", () => {
    process.env.FIRECRAWL_BASE_URL = "https://firecrawl.example.com";
    expect(() => scrapingWorkerEnv()).toThrow("FIRECRAWL_BASE_URL must use the private Tailscale AI-plane egress proxy");
  });

  it("rejects a different port", () => {
    process.env.FIRECRAWL_BASE_URL = "http://ai-plane-tunnel:3003";
    expect(() => scrapingWorkerEnv()).toThrow();
  });
});

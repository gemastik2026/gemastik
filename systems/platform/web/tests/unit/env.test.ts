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
    GOV_AGENT_VAULT_KEY: key,
    GOV_AGENT_COOKIE_HASH_KEY: key,
    GOV_AGENT_ATTACHMENT_KEY: key,
    GOV_AGENT_TRUSTED_IP_HEADER: "x-real-ip",
    LIGHTRAG_ADAPTER_URL: "http://ai-plane-tunnel:19621",
    LIGHTRAG_SERVICE_TOKEN: "lightrag-service-token-at-least-32-characters",
    LIGHTRAG_SIGNING_SECRET: key,
    LIGHTRAG_WORKSPACE_SECRET: key,
    CREATOR_SANDBOX_URL: "http://127.0.0.1:9631",
    CREATOR_SANDBOX_TOKEN: "creator-sandbox-token-at-least-32-characters",
  });
  delete process.env.OLLAMA_MODEL;
}

describe("serverEnv locked generation model", () => {
  beforeEach(setValidServerEnvironment);

  afterEach(() => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, originalEnv);
  });

  it("defaults OLLAMA_MODEL to qwen3:14b", () => {
    expect(serverEnv().OLLAMA_MODEL).toBe(GENERATION_MODEL);
  });

  it("accepts the exact Qwen tag", () => {
    process.env.OLLAMA_MODEL = GENERATION_MODEL;
    expect(serverEnv().OLLAMA_MODEL).toBe(GENERATION_MODEL);
  });

  it("rejects the former Gemma tag", () => {
    process.env.OLLAMA_MODEL = "gemma4:31b";
    expect(() => serverEnv()).toThrow();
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
    expect(serverEnv().SKILL_CREATOR_ENABLED).toBe(true);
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

describe("serverEnv Creator sandbox wiring", () => {
  beforeEach(() => {
    setValidServerEnvironment();
    process.env.SKILL_CREATOR_ENABLED = "true";
    process.env.CREATOR_SANDBOX_URL = "http://ai-plane-tunnel:9631";
    process.env.CREATOR_SANDBOX_TOKEN = "creator-sandbox-token-at-least-32-characters";
  });

  afterEach(() => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, originalEnv);
  });

  it("accepts the private tunnel endpoint and token", () => {
    expect(serverEnv().CREATOR_SANDBOX_URL).toBe("http://ai-plane-tunnel:9631");
    expect(serverEnv().CREATOR_SANDBOX_TOKEN).toBe("creator-sandbox-token-at-least-32-characters");
  });

  it("rejects a public sandbox host", () => {
    process.env.CREATOR_SANDBOX_URL = "https://sandbox.example.com";
    expect(() => serverEnv()).toThrow();
  });

  it("rejects a non-loopback private host", () => {
    process.env.CREATOR_SANDBOX_URL = "http://creator-sandbox:9631";
    expect(() => serverEnv()).toThrow();
  });

  it("requires both URL and token when the feature flag is enabled", () => {
    delete process.env.CREATOR_SANDBOX_TOKEN;
    expect(() => serverEnv()).toThrow();
    process.env.CREATOR_SANDBOX_TOKEN = "creator-sandbox-token-at-least-32-characters";
    delete process.env.CREATOR_SANDBOX_URL;
    expect(() => serverEnv()).toThrow();
  });

  it("rejects a short token", () => {
    process.env.CREATOR_SANDBOX_TOKEN = "short";
    expect(() => serverEnv()).toThrow();
  });

  it("allows unset sandbox values while the feature flag is disabled", () => {
    process.env.SKILL_CREATOR_ENABLED = "false";
    delete process.env.CREATOR_SANDBOX_URL;
    delete process.env.CREATOR_SANDBOX_TOKEN;
    const env = serverEnv();
    expect(env.CREATOR_SANDBOX_URL).toBeUndefined();
    expect(env.CREATOR_SANDBOX_TOKEN).toBeUndefined();
  });

  it("treats empty sandbox values as unset while the feature flag is disabled", () => {
    process.env.SKILL_CREATOR_ENABLED = "false";
    process.env.CREATOR_SANDBOX_URL = "";
    process.env.CREATOR_SANDBOX_TOKEN = "";
    const env = serverEnv();
    expect(env.CREATOR_SANDBOX_URL).toBeUndefined();
    expect(env.CREATOR_SANDBOX_TOKEN).toBeUndefined();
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

  it("accepts the private AI-plane tunnel endpoint", () => {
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
    expect(() => scrapingWorkerEnv()).toThrow();
  });

  it("rejects a different port", () => {
    process.env.FIRECRAWL_BASE_URL = "http://ai-plane-tunnel:3003";
    expect(() => scrapingWorkerEnv()).toThrow();
  });
});

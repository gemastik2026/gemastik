import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { serverEnv } from "@/lib/env";

const originalEnv = { ...requiredValue(process.env) };
const key = Buffer.alloc(32, 7).toString("base64");

function setValidServerEnvironment() {
  Object.assign(process.env, {
    APP_URL: "http://localhost:3000",
    OLLAMA_BASE_URL: "http://127.0.0.1:21434",
    GOV_AGENT_COOKIE_HASH_KEY: key,
    GOV_AGENT_ATTACHMENT_KEY: key,
    GOV_AGENT_TRUSTED_IP_HEADER: "x-real-ip",
    LIGHTRAG_ADAPTER_URL: "http://127.0.0.1:19621",
    LIGHTRAG_SERVICE_TOKEN: "lightrag-service-token-at-least-32-characters",
    LIGHTRAG_SIGNING_SECRET: key,
    LIGHTRAG_WORKSPACE_SECRET: key,
  });
  delete process.env["OLLAMA_MODEL"];
}

describe("serverEnv locked generation model", () => {
  beforeEach(setValidServerEnvironment);

  afterEach(() => {
    for (const name of Object.keys(process.env)) Reflect.deleteProperty(process.env, name);
    Object.assign(process.env, originalEnv);
  });

  it("defaults OLLAMA_MODEL to Gemma 4 26B", () => {
    expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:26b");
    expect(serverEnv().OLLAMA_MODEL).toBe(GENERATION_MODEL);
  });

  it("accepts only the exact Gemma 4 26B tag", () => {
    process.env["OLLAMA_MODEL"] = "gemma4:26b";
    expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:26b");
  });

  it("rejects the former platform generation tag", () => {
    process.env["OLLAMA_MODEL"] = "gemma4:e2b-it-bf16";
    expect(() => serverEnv()).toThrow();
  });

  it("rejects the former Qwen tag", () => {
    process.env["OLLAMA_MODEL"] = "qwen3:14b";
    expect(() => serverEnv()).toThrow();
  });

  it("accepts the local SSH tunnel for LightRAG from the host and containers", () => {
    expect(serverEnv().LIGHTRAG_ADAPTER_URL).toBe("http://127.0.0.1:19621");
    process.env["LIGHTRAG_ADAPTER_URL"] = "http://host.docker.internal:19621";
    expect(serverEnv().LIGHTRAG_ADAPTER_URL).toBe("http://host.docker.internal:19621");
  });

  it("rejects a public LightRAG endpoint with SSH tunnel guidance", () => {
    process.env["LIGHTRAG_ADAPTER_URL"] = "https://lightrag.example.com";
    expect(() => serverEnv()).toThrow("LIGHTRAG_ADAPTER_URL must use the local SSH tunnel");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

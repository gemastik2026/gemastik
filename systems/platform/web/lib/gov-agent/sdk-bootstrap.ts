import "server-only";

import {
  OpenAIProvider,
  setDefaultModelProvider,
  setOpenAIAPI,
  setTracingDisabled,
} from "@openai/agents";
import { normalizeOllamaBaseUrl } from "@/lib/ai/gateway";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { serverEnv } from "@/lib/env";

/** Default model used by every Gov-Agent SDK agent. */
export const GOV_AGENT_MODEL: string = GENERATION_MODEL;

/**
 * Pure factory for the SDK provider options, exported for tests.
 * The base URL allowlist in normalizeOllamaBaseUrl is reused so the SDK
 * provider cannot be pointed at an arbitrary host.
 */
export function createGovAgentProviderOptions(baseUrl: string): {
  baseURL: string;
  apiKey: string;
  useResponses: false;
} {
  const normalized = normalizeOllamaBaseUrl(baseUrl);
  return {
    baseURL: `${normalized}/v1`,
    apiKey: "ollama",
    useResponses: false,
  };
}

let bootstrapped = false;

/**
 * Configures the OpenAI Agents SDK for the Gov-Agent runtime. Idempotent.
 * No citizen data leaves the infrastructure: chat_completions API against
 * the local Ollama endpoint, tracing disabled.
 */
export function ensureGovAgentSdkBootstrap(): void {
  if (bootstrapped) return;
  setOpenAIAPI("chat_completions");
  setTracingDisabled(true);
  setDefaultModelProvider(
    new OpenAIProvider(createGovAgentProviderOptions(serverEnv().OLLAMA_BASE_URL)),
  );
  bootstrapped = true;
}

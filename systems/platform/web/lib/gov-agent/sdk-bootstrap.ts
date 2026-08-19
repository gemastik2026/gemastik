import "server-only";

import {
  OpenAIProvider,
  setDefaultModelProvider,
  setOpenAIAPI,
  setTracingDisabled,
  type OpenAIClient,
} from "@openai/agents";
import OpenAI from "openai";
import { normalizeOllamaBaseUrl } from "@/lib/ai/gateway";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { serverEnv } from "@/lib/env";

const GOV_AGENT_CONTEXT_TOKENS = 32_768;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function hasImageInput(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  return messages.some((message) => {
    if (!isRecord(message) || !Array.isArray(message.content)) return false;
    return message.content.some(
      (part) => isRecord(part) && part.type === "image_url",
    );
  });
}

function hasNullableMessageContent(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  return messages.some(
    (message) => isRecord(message) && (message.content === null || message.content === undefined),
  );
}

function normalizeNullableMessageContent(messages: unknown): unknown {
  if (!Array.isArray(messages)) return messages;
  return messages.map((message) => {
    if (!isRecord(message) || (message.content !== null && message.content !== undefined)) {
      return message;
    }
    return { ...message, content: "" };
  });
}

function parseRequestBody(init: RequestInit | undefined): JsonRecord | null {
  if (typeof init?.body !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(init.body);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nativeFormatFromOpenAi(value: unknown): unknown {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return undefined;
  if (value.type === "json_object") return "json";
  if (value.type !== "json_schema" || !isRecord(value.json_schema)) {
    return undefined;
  }
  return isRecord(value.json_schema.schema) ? value.json_schema.schema : undefined;
}

function nativeMessageContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.flatMap((part) => {
    if (typeof part === "string") return [part];
    if (isRecord(part) && typeof part.text === "string") return [part.text];
    return [];
  }).join("");
}

function nativeMessagesFromOpenAi(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const toolNamesById = new Map<string, string>();
  return value.map((message) => {
    if (!isRecord(message)) return message;
    let normalizedMessage: JsonRecord = {
      ...message,
      content: nativeMessageContent(message.content),
    };
    if (message.role === "assistant" && typeof message.reasoning === "string") {
      const withoutOpenAiReasoning = { ...normalizedMessage };
      delete withoutOpenAiReasoning.reasoning;
      normalizedMessage = {
        ...withoutOpenAiReasoning,
        thinking: typeof message.thinking === "string" ? message.thinking : message.reasoning,
      };
    }
    if (Array.isArray(message.tool_calls)) {
      const toolCalls = message.tool_calls.map((toolCall) => {
        if (!isRecord(toolCall) || !isRecord(toolCall.function)) return toolCall;
        const fn = toolCall.function;
        if (typeof toolCall.id === "string" && typeof fn.name === "string") {
          toolNamesById.set(toolCall.id, fn.name);
        }
        if (typeof fn.arguments !== "string") return toolCall;
        try {
          return {
            ...toolCall,
            function: { ...fn, arguments: JSON.parse(fn.arguments) },
          };
        } catch {
          return toolCall;
        }
      });
      return { ...normalizedMessage, tool_calls: toolCalls };
    }
    if (message.role !== "tool") return normalizedMessage;

    // Ollama's native chat API identifies tool results by `tool_name`, while
    // the OpenAI chat-completions contract uses `tool_call_id`. Resolve the
    // name from the preceding assistant tool call before forwarding history.
    const toolCallId = typeof message.tool_call_id === "string" ? message.tool_call_id : null;
    const toolName = typeof message.tool_name === "string"
      ? message.tool_name
      : toolCallId ? toolNamesById.get(toolCallId) : undefined;
    const withoutOpenAiToolId = { ...normalizedMessage };
    delete withoutOpenAiToolId.tool_call_id;
    return toolName
      ? { ...withoutOpenAiToolId, tool_name: toolName }
      : withoutOpenAiToolId;
  });
}

function nativeToolsFromOpenAi(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((tool) => {
    if (!isRecord(tool) || !isRecord(tool.function)) return tool;
    const fn = { ...tool.function };
    delete fn.strict;
    if (!isRecord(fn.parameters)) {
      return { ...tool, function: fn };
    }
    const parameters = { ...fn.parameters };
    delete parameters.$schema;
    return {
      ...tool,
      function: { ...fn, parameters },
    };
  });
}

function nativeToolNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    if (!isRecord(candidate) || !isRecord(candidate.function) || typeof candidate.function.name !== "string") return [];
    return [candidate.function.name];
  });
}

function differsByAtMostOneCharacter(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  let differences = 0;
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    differences += 1;
    if (differences > 1) return false;
    if (left.length > right.length) leftIndex += 1;
    else if (right.length > left.length) rightIndex += 1;
    else {
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  return differences + (left.length - leftIndex) + (right.length - rightIndex) <= 1;
}

function canonicalToolName(rawName: string, availableNames: string[]): string {
  if (availableNames.includes(rawName)) return rawName;
  // Small local models occasionally emit a stray non-ASCII byte in a tool
  // name (for example `define_test_Âcases`). Treat that as wire noise, not a
  // new capability; the available tool registry remains authoritative.
  const asciiName = rawName.normalize("NFKC").replace(/[^\x20-\x7e]/g, "");
  if (availableNames.includes(asciiName)) return asciiName;
  const closeMatches = availableNames.filter((name) => differsByAtMostOneCharacter(asciiName, name));
  return closeMatches.length === 1 ? closeMatches[0]! : asciiName;
}

function toolCallsFromNative(value: unknown, availableNames: string[] = []): Array<JsonRecord> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate, index) => {
    if (!isRecord(candidate) || !isRecord(candidate.function)) return [];
    const fn = candidate.function;
    if (typeof fn.name !== "string" || fn.name.length === 0) return [];
    const rawArguments = fn.arguments;
    const args = typeof rawArguments === "string"
      ? rawArguments
      : JSON.stringify(rawArguments ?? {});
    return [{
      id: typeof candidate.id === "string" && candidate.id.length > 0
        ? candidate.id
        : `ollama-tool-call-${index + 1}`,
      type: "function",
      function: { name: canonicalToolName(fn.name, availableNames), arguments: args },
    }];
  });
}

function openAiResponseFromNative(body: JsonRecord, model: string, availableNames: string[] = []): JsonRecord {
  const message = isRecord(body.message) ? body.message : {};
  const toolCalls = toolCallsFromNative(message.tool_calls, availableNames);
  const content = typeof message.content === "string" ? message.content : null;
  const thinking = typeof message.thinking === "string" ? message.thinking : undefined;
  const finishReason = toolCalls.length > 0
    ? "tool_calls"
    : body.done_reason === "length" ? "length" : "stop";
  const promptTokens = asFiniteNumber(body.prompt_eval_count) ?? 0;
  const completionTokens = asFiniteNumber(body.eval_count) ?? 0;
  const responseId = `ollama-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  return {
    id: responseId,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content,
        ...(thinking ? { reasoning: thinking } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: finishReason,
    }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

function openAiStreamFromNative(response: JsonRecord, model: string): string {
  const choice = (response.choices as JsonRecord[] | undefined)?.[0];
  const message = isRecord(choice?.message) ? choice.message : {};
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const delta: JsonRecord = { role: "assistant" };
  if (typeof message.content === "string" && message.content.length > 0) {
    delta.content = message.content;
  }
  if (typeof message.reasoning === "string" && message.reasoning.length > 0) {
    delta.reasoning = message.reasoning;
  }
  if (toolCalls.length > 0) delta.tool_calls = toolCalls;

  const chunk = {
    id: response.id,
    object: "chat.completion.chunk",
    created: response.created,
    model,
    choices: [{
      index: 0,
      delta,
      finish_reason: choice?.finish_reason ?? "stop",
    }],
    usage: response.usage,
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

/**
 * Ollama's OpenAI-compatible endpoint does not expose context-size options.
 * Text-only Gov-Agent calls use native /api/chat so the model is loaded with
 * the bounded production context; image calls stay on /v1 for native vision
 * wire compatibility.
 */
export function createBoundedOllamaFetch(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  options: { thinkForToolCalls?: boolean } = {},
): typeof fetch {
  return async (input, init) => {
    const url = requestUrl(input);
    const body = parseRequestBody(init);
    if (!url.endsWith("/v1/chat/completions") || !body) {
      return fetchImpl(input, init);
    }
    if (hasImageInput(body.messages)) {
      if (!hasNullableMessageContent(body.messages)) return fetchImpl(input, init);
      return fetchImpl(input, {
        ...init,
        body: JSON.stringify({
          ...body,
          messages: normalizeNullableMessageContent(body.messages),
        }),
      });
    }

    const chatOptions: JsonRecord = {
      num_ctx: GOV_AGENT_CONTEXT_TOKENS,
      num_predict: 4_096,
    };
    for (const [source, target] of [
      ["temperature", "temperature"],
      ["top_p", "top_p"],
      ["frequency_penalty", "frequency_penalty"],
      ["presence_penalty", "presence_penalty"],
      ["max_tokens", "num_predict"],
    ] as const) {
      const value = asFiniteNumber(body[source]);
      if (value !== undefined) chatOptions[target] = value;
    }

    const nativeBody: JsonRecord = {
      model: body.model,
      messages: nativeMessagesFromOpenAi(body.messages),
      stream: false,
      keep_alive: "5m",
      options: chatOptions,
    };
    for (const key of ["tools", "tool_choice"] as const) {
      if (body[key] !== undefined) nativeBody[key] = body[key];
    }
    if (body.tools !== undefined) nativeBody.tools = nativeToolsFromOpenAi(body.tools);
    if (body.tool_choice !== undefined && options.thinkForToolCalls !== false) {
      // Preserve Ollama's reasoning alongside tool calls so the next turn can
      // replay the complete assistant message through the native chat API.
      nativeBody.think = true;
    }
    const nativeFormat = nativeFormatFromOpenAi(body.response_format ?? body.format);
    if (nativeFormat !== undefined) nativeBody.format = nativeFormat;

    const nativeResponse = await fetchImpl(
      `${baseUrl}/api/chat`,
      {
        ...init,
        body: JSON.stringify(nativeBody),
      },
    );
    const nativeText = await nativeResponse.text();
    let nativeBodyResponse: JsonRecord = {};
    try {
      const parsed: unknown = JSON.parse(nativeText);
      if (isRecord(parsed)) nativeBodyResponse = parsed;
    } catch {
      nativeBodyResponse = { error: nativeText || "Ollama returned an invalid response" };
    }
    if (!nativeResponse.ok) {
      return new Response(JSON.stringify({
        error: typeof nativeBodyResponse.error === "string"
          ? nativeBodyResponse.error
          : `Ollama returned HTTP ${nativeResponse.status}`,
      }), {
        status: nativeResponse.status,
        headers: { "content-type": "application/json" },
      });
    }

    const openAiResponse = openAiResponseFromNative(nativeBodyResponse, String(body.model), nativeToolNames(body.tools));
    if (body.stream === true) {
      return new Response(openAiStreamFromNative(openAiResponse, String(body.model)), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    return new Response(JSON.stringify(openAiResponse), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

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

/**
 * Creator inference is a deployment boundary, not a generic local Ollama
 * consumer. Aggregate Compose exposes the AI server only through the private
 * `ai-plane-tunnel` service, so a live Creator provider must use that host.
 */
export function createCreatorProviderOptions(baseUrl: string): {
  baseURL: string;
  apiKey: string;
  useResponses: false;
} {
  const options = createGovAgentProviderOptions(baseUrl);
  const hostname = new URL(options.baseURL).hostname;
  if (hostname !== "ai-plane-tunnel") {
    throw new Error("CREATOR_AI_PLANE_REQUIRED");
  }
  return options;
}

let bootstrapped = false;
let bootstrappedHost: string | null = null;

/**
 * Configures the OpenAI Agents SDK for the Gov-Agent runtime. Idempotent.
 * No citizen data leaves the infrastructure: chat_completions API against
 * the configured Ollama endpoint, with Creator pinned to the private
 * AI-plane tunnel and tracing disabled.
 */
export function ensureAgentsSdkBootstrap(options: { creator?: boolean } = {}): void {
  if (bootstrapped) {
    if (options.creator && bootstrappedHost !== "ai-plane-tunnel") {
      throw new Error("CREATOR_AI_PLANE_REQUIRED");
    }
    return;
  }
  setOpenAIAPI("chat_completions");
  setTracingDisabled(true);
  const providerOptions = options.creator
    ? createCreatorProviderOptions(serverEnv().OLLAMA_BASE_URL)
    : createGovAgentProviderOptions(serverEnv().OLLAMA_BASE_URL);
  const openAiClient = new OpenAI({
    apiKey: providerOptions.apiKey,
    baseURL: providerOptions.baseURL,
    dangerouslyAllowBrowser: process.env.NODE_ENV === "test",
    fetch: createBoundedOllamaFetch(
      providerOptions.baseURL.replace(/\/v1$/, ""),
      fetch,
      { thinkForToolCalls: !options.creator },
    ),
  });
  setDefaultModelProvider(
    new OpenAIProvider({
      // The app currently resolves OpenAI 7 while Agents 0.14 carries the
      // compatible OpenAI 6 declaration. Their runtime client contract is the
      // same; the cast bridges only the duplicate private TypeScript brand.
      openAIClient: openAiClient as unknown as OpenAIClient,
      useResponses: providerOptions.useResponses,
    }),
  );
  bootstrapped = true;
  bootstrappedHost = new URL(providerOptions.baseURL).hostname;
}

/** Enforces the private AI-plane host for Creator inference and evaluation. */
export function ensureCreatorAgentsSdkBootstrap(): void {
  ensureAgentsSdkBootstrap({ creator: true });
}

/** Backwards-compatible name for existing Gov-Agent call sites. */
export const ensureGovAgentSdkBootstrap = ensureAgentsSdkBootstrap;

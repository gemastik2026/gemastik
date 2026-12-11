import OpenAI from "openai";
import {
  OpenAIChatCompletionsModel,
  OpenAIProvider,
  setDefaultModelProvider,
  setOpenAIAPI,
  setTracingDisabled,
  type OpenAIClient,
} from "@openai/agents";
import type { AppConfig } from "../../config/configuration";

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
    return message.content.some((part) => isRecord(part) && part.type === "image_url");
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
  const list: unknown[] = messages;
  return list.map((message) => {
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
  if (value.type !== "json_schema" || !isRecord(value.json_schema)) return undefined;
  return isRecord(value.json_schema.schema) ? value.json_schema.schema : undefined;
}

function nativeMessageContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((part) => {
      if (typeof part === "string") return [part];
      if (isRecord(part) && typeof part.text === "string") return [part.text];
      return [];
    })
    .join("");
}

function nativeMessagesFromOpenAi(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const list: unknown[] = value;
  const toolNamesById = new Map<string, string>();
  return list.map((message) => {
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
      const toolCallList: unknown[] = message.tool_calls;
      const toolCalls = toolCallList.map((toolCall) => {
        if (!isRecord(toolCall) || !isRecord(toolCall.function)) return toolCall;
        const fn = toolCall.function;
        if (typeof toolCall.id === "string" && typeof fn.name === "string") {
          toolNamesById.set(toolCall.id, fn.name);
        }
        if (typeof fn.arguments !== "string") return toolCall;
        try {
          return {
            ...toolCall,
            function: { ...fn, arguments: JSON.parse(fn.arguments) as unknown },
          };
        } catch {
          return toolCall;
        }
      });
      return { ...normalizedMessage, tool_calls: toolCalls };
    }
    if (message.role !== "tool") return normalizedMessage;
    const toolCallId = typeof message.tool_call_id === "string" ? message.tool_call_id : null;
    const toolName =
      typeof message.tool_name === "string"
        ? message.tool_name
        : toolCallId
          ? toolNamesById.get(toolCallId)
          : undefined;
    const withoutOpenAiToolId = { ...normalizedMessage };
    delete withoutOpenAiToolId.tool_call_id;
    return toolName ? { ...withoutOpenAiToolId, tool_name: toolName } : withoutOpenAiToolId;
  });
}

function nativeToolsFromOpenAi(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const list: unknown[] = value;
  return list.map((tool) => {
    if (!isRecord(tool) || !isRecord(tool.function)) return tool;
    const fn = { ...tool.function };
    delete fn.strict;
    if (!isRecord(fn.parameters)) return { ...tool, function: fn };
    const parameters = { ...fn.parameters };
    delete parameters.$schema;
    return { ...tool, function: { ...fn, parameters } };
  });
}

function nativeToolNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const list: unknown[] = value;
  return list.flatMap((candidate) => {
    if (
      !isRecord(candidate) ||
      !isRecord(candidate.function) ||
      typeof candidate.function.name !== "string"
    ) {
      return [];
    }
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
  const asciiName = rawName.normalize("NFKC").replace(/[^\x20-\x7e]/g, "");
  if (availableNames.includes(asciiName)) return asciiName;
  const closeMatches = availableNames.filter((name) =>
    differsByAtMostOneCharacter(asciiName, name),
  );
  return closeMatches.length === 1 ? (closeMatches[0] ?? asciiName) : asciiName;
}

function toolCallsFromNative(value: unknown, availableNames: string[] = []): JsonRecord[] {
  if (!Array.isArray(value)) return [];
  const list: unknown[] = value;
  return list.flatMap((candidate, index) => {
    if (!isRecord(candidate) || !isRecord(candidate.function)) return [];
    const fn = candidate.function;
    if (typeof fn.name !== "string" || fn.name.length === 0) return [];
    const rawArguments = fn.arguments;
    const args =
      typeof rawArguments === "string" ? rawArguments : JSON.stringify(rawArguments ?? {});
    return [
      {
        id:
          typeof candidate.id === "string" && candidate.id.length > 0
            ? candidate.id
            : `ollama-tool-call-${String(index + 1)}`,
        type: "function",
        function: { name: canonicalToolName(fn.name, availableNames), arguments: args },
      },
    ];
  });
}

function openAiResponseFromNative(
  body: JsonRecord,
  model: string,
  availableNames: string[] = [],
): JsonRecord {
  const message = isRecord(body.message) ? body.message : {};
  const toolCalls = toolCallsFromNative(message.tool_calls, availableNames);
  const content = typeof message.content === "string" ? message.content : null;
  const thinking = typeof message.thinking === "string" ? message.thinking : undefined;
  const finishReason =
    toolCalls.length > 0 ? "tool_calls" : body.done_reason === "length" ? "length" : "stop";
  const promptTokens = asFiniteNumber(body.prompt_eval_count) ?? 0;
  const completionTokens = asFiniteNumber(body.eval_count) ?? 0;
  return {
    id: `ollama-${String(Date.now())}-${Math.random().toString(36).slice(2)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content,
          ...(thinking ? { reasoning: thinking } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finishReason,
      },
    ],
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
    choices: [
      {
        index: 0,
        delta,
        finish_reason: choice?.finish_reason ?? "stop",
      },
    ],
    usage: response.usage,
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

/**
 * Ollama's OpenAI-compatible endpoint does not expose context-size options.
 * Text-only calls use native /api/chat so the model is loaded with the bounded
 * platform context; image calls stay on /v1 for native vision wire
 * compatibility.
 */
export function createBoundedOllamaFetch(
  baseUrl: string,
  contextLength: number,
  fetchImpl: typeof fetch = fetch,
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
      num_ctx: contextLength,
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
    if (body.tools !== undefined) nativeBody.tools = nativeToolsFromOpenAi(body.tools);
    if (body.tool_choice !== undefined) nativeBody.tool_choice = body.tool_choice;
    if (body.tools !== undefined) nativeBody.think = true;
    const nativeFormat = nativeFormatFromOpenAi(body.response_format ?? body.format);
    if (nativeFormat !== undefined) nativeBody.format = nativeFormat;

    const nativeResponse = await fetchImpl(`${baseUrl}/api/chat`, {
      ...init,
      body: JSON.stringify(nativeBody),
    });
    const nativeText = await nativeResponse.text();
    let nativeBodyResponse: JsonRecord = {};
    try {
      const parsed: unknown = JSON.parse(nativeText);
      if (isRecord(parsed)) nativeBodyResponse = parsed;
    } catch {
      nativeBodyResponse = { error: nativeText || "Ollama returned an invalid response" };
    }
    if (!nativeResponse.ok) {
      return new Response(
        JSON.stringify({
          error:
            typeof nativeBodyResponse.error === "string"
              ? nativeBodyResponse.error
              : `Ollama returned HTTP ${String(nativeResponse.status)}`,
        }),
        {
          status: nativeResponse.status,
          headers: { "content-type": "application/json" },
        },
      );
    }
    const openAiResponse = openAiResponseFromNative(
      nativeBodyResponse,
      String(body.model),
      nativeToolNames(body.tools),
    );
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

let bootstrapped: { baseUrl: string; model: string } | null = null;
let chatModel: OpenAIChatCompletionsModel | null = null;

export function ensureAgentsSdkBootstrap(config: AppConfig): void {
  if (bootstrapped?.baseUrl === config.OLLAMA_BASE_URL) return;
  setOpenAIAPI("chat_completions");
  setTracingDisabled(true);
  const baseUrl = config.OLLAMA_BASE_URL.replace(/\/+$/, "");
  const openAiClient = new OpenAI({
    apiKey: "ollama",
    baseURL: `${baseUrl}/v1`,
    // Local 26B models can spend several minutes on the first tool-calling
    // turn while the model loads and the reasoning pass completes.
    timeout: 600_000,
    maxRetries: 0,
    fetch: createBoundedOllamaFetch(baseUrl, config.OLLAMA_CONTEXT_LENGTH),
  });
  setDefaultModelProvider(
    new OpenAIProvider({
      openAIClient: openAiClient as unknown as OpenAIClient,
      useResponses: false,
    }),
  );
  chatModel = new OpenAIChatCompletionsModel(
    openAiClient as unknown as OpenAIClient,
    config.OLLAMA_MODEL,
  );
  bootstrapped = { baseUrl: config.OLLAMA_BASE_URL, model: config.OLLAMA_MODEL };
}

export function govAgentModel(): string {
  return bootstrapped?.model ?? "gemma4:26b";
}

export function govAgentModelInstance(): OpenAIChatCompletionsModel {
  if (!chatModel) throw new Error("AGENTS_SDK_NOT_BOOTSTRAPPED");
  return chatModel;
}

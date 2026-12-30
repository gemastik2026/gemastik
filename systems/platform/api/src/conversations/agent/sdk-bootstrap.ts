import OpenAI from "openai";
import {
  OpenAIChatCompletionsModel,
  OpenAIProvider,
  setDefaultModelProvider,
  setOpenAIAPI,
  setTracingDisabled,
} from "@openai/agents";
import type { AppConfig } from "../../config/configuration";
import { isArray } from "../../common/value";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !isArray(value);
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function hasImageInput(messages: unknown): boolean {
  if (!isArray(messages)) return false;
  return messages.some((message) => {
    if (!isRecord(message) || !isArray(message["content"])) return false;
    return message["content"].some((part) => isRecord(part) && part["type"] === "image_url");
  });
}

function hasNullableMessageContent(messages: unknown): boolean {
  if (!isArray(messages)) return false;
  return messages.some(
    (message) =>
      isRecord(message) && (message["content"] === null || message["content"] === undefined),
  );
}

function normalizeNullableMessageContent(messages: unknown): unknown {
  if (!isArray(messages)) return messages;
  const list: unknown[] = messages;
  return list.map((message) => {
    if (!isRecord(message) || (message["content"] !== null && message["content"] !== undefined)) {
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
  if (value["type"] === "json_object") return "json";
  if (value["type"] !== "json_schema" || !isRecord(value["json_schema"])) return undefined;
  return isRecord(value["json_schema"]["schema"]) ? value["json_schema"]["schema"] : undefined;
}

function nativeMessageContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!isArray(value)) return "";
  return value
    .flatMap((part) => {
      if (typeof part === "string") return [part];
      if (isRecord(part) && typeof part["text"] === "string") return [part["text"]];
      return [];
    })
    .join("");
}

function nativeMessagesFromOpenAi(value: unknown): unknown {
  if (!isArray(value)) return value;
  const list: unknown[] = value;
  const toolNamesById = new Map<string, string>();
  return list.map((message) => {
    if (!isRecord(message)) return message;
    let normalizedMessage: JsonRecord = {
      ...message,
      content: nativeMessageContent(message["content"]),
    };
    if (message["role"] === "assistant" && typeof message["reasoning"] === "string") {
      const withoutOpenAiReasoning = { ...normalizedMessage };
      delete withoutOpenAiReasoning["reasoning"];
      normalizedMessage = {
        ...withoutOpenAiReasoning,
        thinking:
          typeof message["thinking"] === "string" ? message["thinking"] : message["reasoning"],
      };
    }
    if (isArray(message["tool_calls"])) {
      const toolCallList: unknown[] = message["tool_calls"];
      const toolCalls = toolCallList.map((toolCall) => {
        if (!isRecord(toolCall) || !isRecord(toolCall["function"])) return toolCall;
        const fn = toolCall["function"];
        if (typeof toolCall["id"] === "string" && typeof fn["name"] === "string") {
          toolNamesById.set(toolCall["id"], fn["name"]);
        }
        if (typeof fn["arguments"] !== "string") return toolCall;
        try {
          return {
            ...toolCall,
            function: {
              ...fn,
              arguments: JSON.parse(fn["arguments"]) as unknown,
            },
          };
        } catch {
          return toolCall;
        }
      });
      return { ...normalizedMessage, tool_calls: toolCalls };
    }
    if (message["role"] !== "tool") return normalizedMessage;
    const toolCallId = typeof message["tool_call_id"] === "string" ? message["tool_call_id"] : null;
    const toolName =
      typeof message["tool_name"] === "string"
        ? message["tool_name"]
        : toolCallId
          ? toolNamesById.get(toolCallId)
          : undefined;
    const withoutOpenAiToolId = { ...normalizedMessage };
    delete withoutOpenAiToolId["tool_call_id"];
    return toolName ? { ...withoutOpenAiToolId, tool_name: toolName } : withoutOpenAiToolId;
  });
}

function nativeToolsFromOpenAi(value: unknown): unknown {
  if (!isArray(value)) return value;
  const list: unknown[] = value;
  return list.map((tool) => {
    if (!isRecord(tool) || !isRecord(tool["function"])) return tool;
    const fn = { ...requiredValue_(tool["function"]) };
    delete fn["strict"];
    if (!isRecord(fn["parameters"])) return { ...tool, function: fn };
    const parameters = { ...requiredValue_(fn["parameters"]) };
    delete parameters["$schema"];
    return { ...tool, function: { ...fn, parameters } };
  });
}

function toolCallsFromNative(value: unknown): JsonRecord[] {
  if (!isArray(value)) return [];
  const list: unknown[] = value;
  return list.flatMap((candidate, index) => {
    if (!isRecord(candidate) || !isRecord(candidate["function"])) return [];
    const fn = candidate["function"];
    if (typeof fn["name"] !== "string" || fn["name"].length === 0) return [];
    const rawArguments = fn["arguments"];
    const args =
      typeof rawArguments === "string" ? rawArguments : JSON.stringify(rawArguments ?? {});
    return [
      {
        id:
          typeof candidate["id"] === "string" && candidate["id"].length > 0
            ? candidate["id"]
            : `ollama-tool-call-${String(index + 1)}`,
        type: "function",

        function: { name: fn["name"], arguments: args },
      },
    ];
  });
}

function openAiResponseFromNative(body: JsonRecord, model: string): JsonRecord {
  const message = isRecord(body["message"]) ? body["message"] : {};
  const toolCalls = toolCallsFromNative(message["tool_calls"]);
  const content = typeof message["content"] === "string" ? message["content"] : null;
  const thinking = typeof message["thinking"] === "string" ? message["thinking"] : undefined;
  const finishReason =
    toolCalls.length > 0 ? "tool_calls" : body["done_reason"] === "length" ? "length" : "stop";
  const promptTokens = asFiniteNumber(body["prompt_eval_count"]) ?? 0;
  const completionTokens = asFiniteNumber(body["eval_count"]) ?? 0;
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
  const choices = isArray(response["choices"]) ? response["choices"] : [];
  const choice = choices[0];
  const choiceRecord = isRecord(choice) ? choice : {};
  const message: JsonRecord = isRecord(choiceRecord["message"]) ? choiceRecord["message"] : {};
  const toolCalls = isArray(message["tool_calls"]) ? message["tool_calls"] : [];
  const delta: JsonRecord = { role: "assistant" };
  if (typeof message["content"] === "string" && message["content"].length > 0) {
    delta["content"] = message["content"];
  }
  if (typeof message["reasoning"] === "string" && message["reasoning"].length > 0) {
    delta["reasoning"] = message["reasoning"];
  }
  if (toolCalls.length > 0) {
    delta["tool_calls"] = toolCalls.map((toolCall, index) => ({
      ...(isRecord(toolCall) ? toolCall : {}),
      index,
    }));
  }
  const chunk = {
    id: response["id"],
    object: "chat.completion.chunk",
    created: response["created"],
    model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: choiceRecord["finish_reason"] ?? "stop",
      },
    ],
    usage: response["usage"],
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

function openAiStreamChunk(input: {
  id: string;
  created: number;
  model: string;
  delta: JsonRecord;
  finishReason: string | null;
  usage?: JsonRecord | undefined;
}): string {
  const chunk: JsonRecord = {
    id: input.id,
    object: "chat.completion.chunk",
    created: input.created,
    model: input.model,
    choices: [
      {
        index: 0,
        delta: input.delta,
        finish_reason: input.finishReason,
      },
    ],
  };
  if (input.usage) chunk["usage"] = input.usage;
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

function streamToolCallsFromNative(value: unknown, nextIndex: () => number): JsonRecord[] {
  if (!isArray(value)) return [];
  const list: unknown[] = value;
  const result: JsonRecord[] = [];
  for (const candidate of list) {
    if (!isRecord(candidate) || !isRecord(candidate["function"])) continue;
    const fn = candidate["function"];
    if (typeof fn["name"] !== "string" || fn["name"].length === 0) continue;
    const rawArguments = fn["arguments"];
    const args =
      typeof rawArguments === "string" ? rawArguments : JSON.stringify(rawArguments ?? {});
    const index = nextIndex();
    const id =
      typeof candidate["id"] === "string" && candidate["id"].length > 0
        ? candidate["id"]
        : `ollama-tool-call-${String(index + 1)}`;
    result.push({
      index,
      id,
      type: "function",
      function: { name: fn["name"], arguments: args },
    });
  }
  return result;
}

function openAiStreamResponseFromOllama(response: Response, model: string): Response {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("OLLAMA_STREAM_BODY_MISSING");
  }
  const decoder = new TextDecoder("utf-8");
  const encoder = new TextEncoder();
  const id = `ollama-${String(Date.now())}-${Math.random().toString(36).slice(2)}`;
  const created = Math.floor(Date.now() / 1000);
  let buffer = "";
  let started = false;
  let finished = false;
  let toolCallIndex = 0;
  let sawToolCalls = false;
  let usage: JsonRecord | undefined;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enqueue = (chunk: string) => {
        controller.enqueue(encoder.encode(chunk));
      };
      const processLine = (rawLine: string) => {
        const line = rawLine.replace(/\r$/, "").trim();
        if (!line) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          throw new Error("OLLAMA_STREAM_INVALID_JSON");
        }
        if (!isRecord(parsed)) throw new Error("OLLAMA_STREAM_INVALID_CHUNK");
        if (typeof parsed["error"] === "string") throw new Error(parsed["error"]);
        const message = isRecord(parsed["message"]) ? parsed["message"] : {};
        const delta: JsonRecord = {};
        if (typeof message["content"] === "string" && message["content"].length > 0) {
          delta["content"] = message["content"];
        }
        const streamedToolCalls = streamToolCallsFromNative(message["tool_calls"], () => {
          const index = toolCallIndex;
          toolCallIndex += 1;
          return index;
        });
        if (streamedToolCalls.length > 0) {
          sawToolCalls = true;
          delta["tool_calls"] = streamedToolCalls;
        }
        const hasPayload = Object.keys(delta).length > 0;
        if (hasPayload) {
          if (!started) {
            delta["role"] = "assistant";
            started = true;
          }
          enqueue(
            openAiStreamChunk({
              id,
              created,
              model,
              delta,
              finishReason: null,
            }),
          );
        }
        const promptTokens = asFiniteNumber(parsed["prompt_eval_count"]);
        const completionTokens = asFiniteNumber(parsed["eval_count"]);
        if (promptTokens !== undefined || completionTokens !== undefined) {
          const prompt = promptTokens ?? 0;
          const completion = completionTokens ?? 0;
          usage = {
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt + completion,
          };
        }
        if (parsed["done"] === true) {
          const doneReason = typeof parsed["done_reason"] === "string" ? parsed["done_reason"] : "";
          const finishReason =
            doneReason === "length" ? "length" : sawToolCalls ? "tool_calls" : "stop";
          enqueue(
            openAiStreamChunk({
              id,
              created,
              model,
              delta: {},
              finishReason,
              usage,
            }),
          );
          enqueue("data: [DONE]\n\n");
          finished = true;
        }
      };

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            if (buffer.trim()) processLine(buffer);
            buffer = "";
            if (!finished) {
              throw new Error("OLLAMA_STREAM_UNEXPECTED_EOF");
            }
            controller.close();
            return;
          }
          buffer += decoder.decode(value, { stream: true });
          for (;;) {
            const newline = buffer.indexOf("\n");
            if (newline < 0) break;
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            processLine(line);
            if (finished) {
              await reader.cancel().catch(() => undefined);
              controller.close();
              return;
            }
          }
        }
      } catch (error) {
        try {
          controller.error(error instanceof Error ? error : new Error(String(error)));
        } catch {}
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => undefined);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
    },
  });
}

function createBoundedOllamaFetch(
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
    const messageBody = body["messages"];
    if (hasImageInput(messageBody)) {
      if (!hasNullableMessageContent(messageBody)) return fetchImpl(input, init);
      const normalizedMessages = normalizeNullableMessageContent(messageBody);
      return fetchImpl(input, {
        ...requiredValue(init),
        body: JSON.stringify({
          ...body,
          messages: normalizedMessages,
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

    const nativeFormat = nativeFormatFromOpenAi(body["response_format"] ?? body["format"]);
    const streamRequested = body["stream"] === true;
    const streamNative = streamRequested && nativeFormat === undefined;
    const nativeBody: JsonRecord = {
      model: body["model"],
      messages: nativeMessagesFromOpenAi(body["messages"]),
      stream: streamNative,
      keep_alive: "5m",
      options: chatOptions,
    };
    if (body["tools"] !== undefined) nativeBody["tools"] = nativeToolsFromOpenAi(body["tools"]);
    if (body["tool_choice"] !== undefined) nativeBody["tool_choice"] = body["tool_choice"];
    if (body["tools"] !== undefined) nativeBody["think"] = true;
    if (nativeFormat !== undefined) nativeBody["format"] = nativeFormat;

    const nativeResponse = await fetchImpl(`${baseUrl}/api/chat`, {
      ...requiredValue(init),
      body: JSON.stringify(nativeBody),
    });
    if (!nativeResponse.ok) {
      const nativeText = await nativeResponse.text();
      let nativeBodyResponse: JsonRecord = {};
      try {
        const parsed: unknown = JSON.parse(nativeText);
        if (isRecord(parsed)) nativeBodyResponse = parsed;
      } catch {
        nativeBodyResponse = {
          error: nativeText || "Ollama returned an invalid response",
        };
      }
      const { error: nativeError } = nativeBodyResponse;
      return new Response(
        JSON.stringify({
          error:
            typeof nativeError === "string"
              ? nativeError
              : `Ollama returned HTTP ${String(nativeResponse.status)}`,
        }),
        {
          status: nativeResponse.status,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (streamNative) {
      return openAiStreamResponseFromOllama(nativeResponse, String(body["model"]));
    }
    const nativeText = await nativeResponse.text();
    let nativeBodyResponse: JsonRecord = {};
    try {
      const parsed: unknown = JSON.parse(nativeText);
      if (isRecord(parsed)) nativeBodyResponse = parsed;
    } catch {
      nativeBodyResponse = {
        error: nativeText || "Ollama returned an invalid response",
      };
    }
    const openAiResponse = openAiResponseFromNative(nativeBodyResponse, String(body["model"]));
    if (streamRequested) {
      return new Response(openAiStreamFromNative(openAiResponse, String(body["model"])), {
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

    timeout: 600_000,
    maxRetries: 0,
    fetch: createBoundedOllamaFetch(baseUrl, config.OLLAMA_CONTEXT_LENGTH),
  });
  setDefaultModelProvider(
    new OpenAIProvider({
      openAIClient: openAiClient,
      useResponses: false,
    }),
  );
  chatModel = new OpenAIChatCompletionsModel(openAiClient, config.OLLAMA_MODEL);
  bootstrapped = {
    baseUrl: config.OLLAMA_BASE_URL,
    model: config.OLLAMA_MODEL,
  };
}

export function govAgentModelInstance(): OpenAIChatCompletionsModel {
  if (!chatModel) throw new Error("AGENTS_SDK_NOT_BOOTSTRAPPED");
  return chatModel;
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

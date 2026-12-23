import "server-only";

import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  GENERATION_MODEL,
  type AiToolCall,
  type AiToolTurnRequest,
  type AiToolTurnResult,
  type GenerateRequest,
  type GenerateResult,
} from "./types";

const REQUEST_TIMEOUT_MS = 120_000;
const TRUSTED_OLLAMA_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
  "host.docker.internal",
  "ollama",
]);

export class AiGatewayError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "AiGatewayError";
    Object.assign(this, details);
  }
}

export type AiGateway = {
  generate(request: GenerateRequest): Promise<GenerateResult>;
  embed(inputs: string[], signal?: AbortSignal): Promise<number[][]>;
  toolTurn(request: AiToolTurnRequest): Promise<AiToolTurnResult>;
};

type CreateAiGatewayOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch | undefined;
};

type JsonRecord = Record<string, unknown>;

export function normalizeOllamaBaseUrl(baseUrl: string) {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new AiGatewayError("OLLAMA_BASE_URL tidak diizinkan", "INVALID_BASE_URL");
  }

  if (
    url.protocol !== "http:" ||
    !TRUSTED_OLLAMA_HOSTS.has(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new AiGatewayError("OLLAMA_BASE_URL tidak diizinkan", "INVALID_BASE_URL");
  }

  return url.toString().replace(/\/$/, "");
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function numberField(value: JsonRecord, field: string) {
  const number = value[field];
  if (typeof number !== "number" || !Number.isFinite(number)) {
    throw new AiGatewayError(
      `Respons Ollama tidak memiliki ${field} yang valid`,
      "OLLAMA_RESPONSE",
    );
  }
  return number;
}

function timeoutSignal(signal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new Error("Ollama request timeout"));
  }, timeoutMs);
  const forwardAbort = () => {
    controller.abort(signal?.reason);
  };

  if (signal?.aborted) {
    forwardAbort();
  } else {
    signal?.addEventListener("abort", forwardAbort, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", forwardAbort);
    },
  };
}

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function responseError(response: Response, body: unknown): AiGatewayError {
  const message =
    isRecord(body) && typeof body["error"] === "string"
      ? body["error"]
      : `Ollama merespons HTTP ${String(response.status)}`;
  return new AiGatewayError(message, response.status === 404 ? "MODEL_NOT_FOUND" : "OLLAMA_HTTP", {
    status: response.status,
  });
}

function parseToolCall(entry: unknown): AiToolCall {
  if (!isRecord(entry) || !isRecord(entry["function"])) {
    throw new AiGatewayError("Tool call Ollama tidak valid", "OLLAMA_RESPONSE");
  }
  const fn = entry["function"];
  if (typeof fn["name"] !== "string" || fn["name"].length === 0) {
    throw new AiGatewayError("Tool call Ollama tidak memiliki nama", "OLLAMA_RESPONSE");
  }

  let argumentsValue: unknown;
  if (isRecord(fn["arguments"])) {
    argumentsValue = fn["arguments"];
  } else if (typeof fn["arguments"] === "string") {
    try {
      argumentsValue = JSON.parse(fn["arguments"]);
    } catch {
      throw new AiGatewayError("Argumen tool call Ollama tidak valid", "OLLAMA_RESPONSE");
    }
    if (!isRecord(argumentsValue)) {
      throw new AiGatewayError("Argumen tool call Ollama tidak valid", "OLLAMA_RESPONSE");
    }
  } else {
    throw new AiGatewayError("Argumen tool call Ollama tidak valid", "OLLAMA_RESPONSE");
  }

  return { name: fn["name"], arguments: argumentsValue };
}

function configuredBaseUrl() {
  return process.env["OLLAMA_BASE_URL"] ?? "http://127.0.0.1:21434";
}

export function createAiGateway({ baseUrl, fetchImpl = fetch }: CreateAiGatewayOptions): AiGateway {
  const normalizedBaseUrl = normalizeOllamaBaseUrl(baseUrl);

  async function post(path: string, body: object, signal?: AbortSignal) {
    const requestSignal = timeoutSignal(signal, REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${normalizedBaseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: requestSignal.signal,
      });
      const parsed = await parseJson(response);

      if (!response.ok) throw responseError(response, parsed);
      if (isRecord(parsed)) {
        const { error: parsedError } = parsed;
        if (typeof parsedError === "string") throw new AiGatewayError(parsedError, "OLLAMA_ERROR");
      }
      return parsed;
    } finally {
      requestSignal.cleanup();
    }
  }

  return {
    async generate({ prompt, system, format, signal }) {
      const response = await post(
        "/api/generate",
        { model: GENERATION_MODEL, prompt, system, format, stream: false },
        signal,
      );

      if (!isRecord(response) || typeof response["response"] !== "string") {
        throw new AiGatewayError("Respons generate Ollama tidak valid", "OLLAMA_RESPONSE");
      }

      const result: GenerateResult = {
        text: response["response"],
        totalDurationNs: numberField(response, "total_duration"),
        promptTokens: numberField(response, "prompt_eval_count"),
        completionTokens: numberField(response, "eval_count"),
      };
      if (typeof response["thinking"] === "string") result.thinking = response["thinking"];
      return result;
    },

    async embed(inputs, signal) {
      const response = await post(
        "/api/embed",
        { model: EMBEDDING_MODEL, input: inputs, truncate: false },
        signal,
      );

      if (!isRecord(response) || !isUnknownArray(response["embeddings"])) {
        throw new AiGatewayError("Respons embed Ollama tidak valid", "EMBEDDING_RESPONSE");
      }
      if (response["embeddings"].length !== inputs.length) {
        throw new AiGatewayError("Jumlah embedding tidak sesuai input", "EMBEDDING_COUNT", {
          expected: inputs.length,
          actual: response["embeddings"].length,
        });
      }

      return response["embeddings"].map((embedding, index): number[] => {
        if (!isUnknownArray(embedding)) {
          throw new AiGatewayError("Embedding Ollama tidak valid", "EMBEDDING_RESPONSE", {
            index,
          });
        }
        if (embedding.length !== EMBEDDING_DIMENSIONS) {
          throw new AiGatewayError("Dimensi embedding tidak sesuai", "EMBEDDING_DIMENSION", {
            index,
            expected: EMBEDDING_DIMENSIONS,
            actual: embedding.length,
          });
        }
        if (!embedding.every((value) => typeof value === "number" && Number.isFinite(value))) {
          throw new AiGatewayError("Embedding mengandung nilai tidak hingga", "EMBEDDING_VALUES", {
            index,
          });
        }
        return embedding.map((value) => Number(value));
      });
    },

    async toolTurn({ messages, tools, signal }: AiToolTurnRequest) {
      const response = await post(
        "/api/chat",
        {
          model: GENERATION_MODEL,
          messages,
          tools: tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
            },
          })),
          stream: false,
        },
        signal,
      );

      if (!isRecord(response) || !isRecord(response["message"])) {
        throw new AiGatewayError("Respons tool turn Ollama tidak valid", "OLLAMA_RESPONSE");
      }

      const message = response["message"];
      const content = typeof message["content"] === "string" ? message["content"] : "";

      let toolCalls: AiToolCall[] = [];
      if (message["tool_calls"] !== undefined) {
        if (!Array.isArray(message["tool_calls"])) {
          throw new AiGatewayError("Respons tool turn Ollama tidak valid", "OLLAMA_RESPONSE");
        }
        toolCalls = message["tool_calls"].map(parseToolCall);
      }

      return {
        content,
        toolCalls,
        totalDurationNs: numberField(response, "total_duration"),
        promptTokens: numberField(response, "prompt_eval_count"),
        completionTokens: numberField(response, "eval_count"),
      };
    },
  };
}

let configuredGateway: AiGateway | undefined;

function getConfiguredGateway() {
  configuredGateway ??= createAiGateway({ baseUrl: configuredBaseUrl() });
  return configuredGateway;
}

export const aiGateway: AiGateway = {
  generate(request) {
    return getConfiguredGateway().generate(request);
  },
  embed(inputs, signal) {
    return getConfiguredGateway().embed(inputs, signal);
  },
  toolTurn(request) {
    return getConfiguredGateway().toolTurn(request);
  },
};

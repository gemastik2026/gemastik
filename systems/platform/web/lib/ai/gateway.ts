import "server-only";

import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  GENERATION_MODEL,
  type GenerateRequest,
  type GenerateResult,
} from "./types";

const REQUEST_TIMEOUT_MS = 120_000;
const TRUSTED_OLLAMA_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
  "ai-plane-tunnel",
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
};

type CreateAiGatewayOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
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
    url.protocol !== "http:"
    || !TRUSTED_OLLAMA_HOSTS.has(url.hostname)
    || url.username
    || url.password
  ) {
    throw new AiGatewayError("OLLAMA_BASE_URL tidak diizinkan", "INVALID_BASE_URL");
  }

  return url.toString().replace(/\/$/, "");
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
  const timeout = setTimeout(() => controller.abort(new Error("Ollama request timeout")), timeoutMs);
  const forwardAbort = () => controller.abort(signal?.reason);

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
  const message = isRecord(body) && typeof body.error === "string"
    ? body.error
    : `Ollama merespons HTTP ${response.status}`;
  return new AiGatewayError(
    message,
    response.status === 404 ? "MODEL_NOT_FOUND" : "OLLAMA_HTTP",
    { status: response.status },
  );
}

function configuredBaseUrl() {
  return process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434";
}

export function createAiGateway({
  baseUrl,
  fetchImpl = fetch,
}: CreateAiGatewayOptions): AiGateway {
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
      if (isRecord(parsed) && typeof parsed.error === "string") {
        throw new AiGatewayError(parsed.error, "OLLAMA_ERROR");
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

      if (!isRecord(response) || typeof response.response !== "string") {
        throw new AiGatewayError("Respons generate Ollama tidak valid", "OLLAMA_RESPONSE");
      }

      const result: GenerateResult = {
        text: response.response,
        totalDurationNs: numberField(response, "total_duration"),
        promptTokens: numberField(response, "prompt_eval_count"),
        completionTokens: numberField(response, "eval_count"),
      };
      if (typeof response.thinking === "string") result.thinking = response.thinking;
      return result;
    },

    async embed(inputs, signal) {
      const response = await post(
        "/api/embed",
        { model: EMBEDDING_MODEL, input: inputs, truncate: false },
        signal,
      );

      if (!isRecord(response) || !Array.isArray(response.embeddings)) {
        throw new AiGatewayError("Respons embed Ollama tidak valid", "EMBEDDING_RESPONSE");
      }
      if (response.embeddings.length !== inputs.length) {
        throw new AiGatewayError("Jumlah embedding tidak sesuai input", "EMBEDDING_COUNT", {
          expected: inputs.length,
          actual: response.embeddings.length,
        });
      }

      return response.embeddings.map((embedding, index) => {
        if (!Array.isArray(embedding)) {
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
        return embedding;
      });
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
};

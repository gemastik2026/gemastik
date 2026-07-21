import "server-only";

import net from "node:net";

import {
  EMBEDDING_MODEL,
  GENERATION_MODEL,
  type AiHealth,
} from "./types";
import { normalizeOllamaBaseUrl } from "./gateway";

const PORT_PROBE_TIMEOUT_MS = 1_500;
const TAGS_TIMEOUT_MS = 5_000;
const REQUIRED_MODELS = [GENERATION_MODEL, EMBEDDING_MODEL] as const;

type CreateAiHealthCheckerOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  portProbe?: (host: string, port: number) => Promise<boolean>;
};

type TagsResponse = { models: Array<{ name: string }> };

function configuredBaseUrl() {
  return process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434";
}

function isTagsResponse(value: unknown): value is TagsResponse {
  return typeof value === "object" && value !== null && "models" in value
    && Array.isArray(value.models)
    && value.models.every(
      (model) => typeof model === "object" && model !== null && typeof model.name === "string",
    );
}

function withTimeout(timeoutMs: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error("Ollama health timeout")), timeoutMs);
  return { signal: controller.signal, cleanup: () => clearTimeout(timeout) };
}

function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("Ollama health timeout"));
    if (signal.aborted) {
      abort();
      return;
    }

    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function probeLoopbackPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: host === "[::1]" ? "::1" : host, port });
    const timeout = setTimeout(() => socket.destroy(), PORT_PROBE_TIMEOUT_MS);
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.destroy();
      resolve(open);
    };

    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("close", () => finish(false));
  });
}

function normalizeModelName(model: string) {
  return model.trim().replace(/@sha256:[a-f0-9]+$/i, "").replace(/:latest$/, "");
}

function hasLockedModel(models: string[], required: string) {
  return models.some((model) => normalizeModelName(model) === required);
}

export function createAiHealthChecker({
  baseUrl,
  fetchImpl = fetch,
  portProbe = probeLoopbackPort,
}: CreateAiHealthCheckerOptions) {
  const normalizedBaseUrl = normalizeOllamaBaseUrl(baseUrl);
  const url = new URL(normalizedBaseUrl);
  const port = url.port ? Number(url.port) : 80;

  return async function getAiHealth(): Promise<AiHealth> {
    let portOpen = false;
    try {
      portOpen = await portProbe(url.hostname, port);
    } catch {
      portOpen = false;
    }
    if (!portOpen) {
      return {
        status: "tunnel_unavailable",
        message: `SSH tunnel Ollama tidak tersedia di ${url.hostname}:${port}`,
      };
    }

    const request = withTimeout(TAGS_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await fetchImpl(`${normalizedBaseUrl}/api/tags`, { signal: request.signal });
      } catch {
        return { status: "ollama_unavailable", message: "Ollama tidak merespons /api/tags" };
      }

      if (!response.ok) {
        return { status: "ollama_unavailable", message: `Ollama merespons HTTP ${response.status}` };
      }

      let body: unknown;
      try {
        body = await untilAbort(response.json(), request.signal);
      } catch {
        return { status: "ollama_unavailable", message: "Respons /api/tags bukan JSON valid" };
      }
      if (!isTagsResponse(body)) {
        return { status: "ollama_unavailable", message: "Respons /api/tags bukan format Ollama" };
      }

      const models = body.models.map((model) => model.name);
      const missingModels = REQUIRED_MODELS.filter((model) => !hasLockedModel(models, model));
      if (missingModels.length > 0) {
        return { status: "model_missing", missingModels, models };
      }
      return { status: "healthy", models };
    } finally {
      request.cleanup();
    }
  };
}

let configuredHealthChecker: ReturnType<typeof createAiHealthChecker> | undefined;

export function getAiHealth(): Promise<AiHealth> {
  configuredHealthChecker ??= createAiHealthChecker({ baseUrl: configuredBaseUrl() });
  return configuredHealthChecker();
}

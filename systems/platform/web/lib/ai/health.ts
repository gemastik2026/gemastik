import "server-only";

import net from "node:net";

import { serverEnv } from "@/lib/env";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import { LightRagClient } from "@/lib/lightrag/client";
import { type AiHealth } from "./types";

const PORT_PROBE_TIMEOUT_MS = 1_500;
const TAGS_TIMEOUT_MS = 5_000;
const LIGHTRAG_TIMEOUT_MS = 10_000;

const RESERVED_AGENT_ID = "00000000-0000-4000-8000-000000000000";

type CreateAiHealthCheckerOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch | undefined;
  portProbe?: ((host: string, port: number) => Promise<boolean>) | undefined;
  lightragClient?: LightRagClient | undefined;
  workspaceKey?: string | undefined;
};

type TagsResponse = { models: Array<{ name: string }> };

function isTagsResponse(value: unknown): value is TagsResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "models" in value &&
    Array.isArray(value.models) &&
    (value.models as unknown[]).every(
      (model) =>
        typeof model === "object" &&
        model !== null &&
        "name" in model &&
        typeof model.name === "string",
    )
  );
}

function withTimeout(timeoutMs: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new Error("Ollama health timeout"));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeout);
    },
  };
}

function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      const reason: unknown = signal.reason;
      reject(reason instanceof Error ? reason : new Error("Ollama health timeout"));
    };
    if (signal.aborted) {
      abort();
      return;
    }

    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort);
    });
  });
}

function probeLoopbackPort(host: string, port: number): Promise<boolean> {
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

    socket.once("connect", () => {
      finish(true);
    });
    socket.once("error", () => {
      finish(false);
    });
    socket.once("close", () => {
      finish(false);
    });
  });
}

function normalizeModelName(model: string) {
  return model
    .trim()
    .replace(/@sha256:[a-f0-9]+$/i, "")
    .replace(/:latest$/, "");
}

function hasLockedModel(models: string[], required: string) {
  return models.some((model) => normalizeModelName(model) === required);
}

function createOllamaHealthChecker(
  baseUrl: string,
  fetchImpl: typeof fetch,
  portProbe: (host: string, port: number) => Promise<boolean>,
) {
  const normalizedBaseUrl = baseUrl.replace(/\/$/, "");
  const url = new URL(normalizedBaseUrl);
  const port = url.port ? Number(url.port) : 80;

  return async function checkOllama(): Promise<AiHealth | null> {
    let portOpen = false;
    try {
      portOpen = await portProbe(url.hostname, port);
    } catch {
      portOpen = false;
    }
    if (!portOpen) {
      return {
        status: "tunnel_unavailable",
        message: `Tunnel SSH AI-plane Ollama tidak tersedia di ${url.hostname}:${String(port)}`,
      };
    }

    const request = withTimeout(TAGS_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await fetchImpl(`${normalizedBaseUrl}/api/tags`, {
          signal: request.signal,
        });
      } catch {
        return {
          status: "ollama_unavailable",
          message: "Ollama tidak merespons /api/tags",
        };
      }

      if (!response.ok) {
        return {
          status: "ollama_unavailable",
          message: `Ollama merespons HTTP ${String(response.status)}`,
        };
      }

      let body: unknown;
      try {
        body = await untilAbort(response.json(), request.signal);
      } catch {
        return {
          status: "ollama_unavailable",
          message: "Respons /api/tags bukan JSON valid",
        };
      }
      if (!isTagsResponse(body)) {
        return {
          status: "ollama_unavailable",
          message: "Respons /api/tags bukan format Ollama",
        };
      }

      const models = body.models.map((model) => model.name);
      const env = serverEnv();
      if (!hasLockedModel(models, env.OLLAMA_MODEL)) {
        return {
          status: "model_missing",
          missingModels: [env.OLLAMA_MODEL],
          models,
        };
      }
      return null;
    } finally {
      request.cleanup();
    }
  };
}

function createLightragHealthChecker(lightragClient: LightRagClient, workspaceKey: string) {
  return async function checkLightrag(): Promise<AiHealth | null> {
    const signal = AbortSignal.timeout(LIGHTRAG_TIMEOUT_MS);
    try {
      const readiness = await lightragClient.getReadiness(workspaceKey, signal);
      if (readiness.status !== "ready") {
        return {
          status: "lightrag_not_ready",
          message: `LightRAG status: ${readiness.status}`,
        };
      }
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return { status: "lightrag_unavailable", message };
    }
  };
}

export function createAiHealthChecker({
  baseUrl,
  fetchImpl = fetch,
  portProbe = probeLoopbackPort,
  lightragClient = new LightRagClient({
    baseUrl: serverEnv().LIGHTRAG_ADAPTER_URL,
    token: serverEnv().LIGHTRAG_SERVICE_TOKEN,
    signingSecret: serverEnv().LIGHTRAG_SIGNING_SECRET,
    timeoutMs: LIGHTRAG_TIMEOUT_MS,
  }),
  workspaceKey = deriveWorkspaceKey({
    secret: serverEnv().LIGHTRAG_WORKSPACE_SECRET,
    agentId: RESERVED_AGENT_ID,
  }),
}: CreateAiHealthCheckerOptions) {
  const checkOllama = createOllamaHealthChecker(baseUrl, fetchImpl, portProbe);
  const checkLightrag = createLightragHealthChecker(lightragClient, workspaceKey);

  return async function getAiHealth(): Promise<AiHealth> {
    const ollamaResult = await checkOllama();
    if (ollamaResult) return ollamaResult;

    const lightragResult = await checkLightrag();
    if (lightragResult) return lightragResult;

    const env = serverEnv();
    return {
      status: "healthy",
      models: [env.OLLAMA_MODEL],
      dependencies: { lightrag: "ready" },
    };
  };
}

let configuredHealthChecker: ReturnType<typeof createAiHealthChecker> | undefined;

export function getAiHealth(): Promise<AiHealth> {
  try {
    if (!configuredHealthChecker) {
      configuredHealthChecker = createAiHealthChecker({
        baseUrl: serverEnv().OLLAMA_BASE_URL,
      });
    }
    return configuredHealthChecker();
  } catch {
    return Promise.resolve({
      status: "ollama_unavailable",
      message: "Konfigurasi layanan AI belum lengkap.",
    });
  }
}

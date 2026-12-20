import { describe, expect, it, vi } from "vitest";
import { LightRagClient } from "@/lib/lightrag/client";
import { readinessSchema } from "@/lib/lightrag/contracts";
import { createAiHealthChecker } from "@/lib/ai/health";
import { jsonResponse, mockFetch } from "../helpers/http";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({ OLLAMA_MODEL: "gemma4:26b" }),
}));

const readyState = readinessSchema.parse({
  status: "ready",
  apiVersion: "1",
  lightragCommit: "9a45b64c2ee25b1d806e90db926a8af37480bb16",
  schemaVersion: 1,
  pipelineHash: "a".repeat(64),
  workspace: { algorithm: "hmac-sha256-v1", cacheLimit: 10, cacheSize: 0 },
  storage: {
    kv: "PGKVStorage",
    vector: "PGVectorStorage",
    graph: "PGGraphStorage",
    documentStatus: "PGDocStatusStorage",
  },
  models: {
    extract: "extract",
    query: "query",
    keyword: "keyword",
    vlm: "vlm",
    reranker: "reranker",
  },
  embedding: {
    model: "bge-m3",
    dimensions: 1024,
    prefixPolicy: "none",
    fingerprint: "b".repeat(64),
  },
  dependencies: {},
  queue: { activeQueries: 0, waitingQueries: 0, activeIngestions: 0 },
});

function checker(modelNames: string[]) {
  const lightragClient = new LightRagClient({
    baseUrl: "http://127.0.0.1:19621",
    token: "health-test-token",
    signingSecret: Buffer.alloc(32, 1).toString("base64"),
    timeoutMs: 1_000,
  });
  vi.spyOn(lightragClient, "getReadiness").mockResolvedValue(readyState);
  return createAiHealthChecker({
    baseUrl: "http://127.0.0.1:21434",
    portProbe: vi.fn().mockResolvedValue(true),
    fetchImpl: mockFetch(() =>
      Promise.resolve(
        jsonResponse({
          models: modelNames.map((name) => ({ name })),
        }),
      ),
    ),
    lightragClient,
    workspaceKey: "health-test-workspace",
  });
}

describe("platform Ollama readiness model", () => {
  it("requires Gemma 4 26B instead of the former platform tag", async () => {
    await expect(checker(["gemma4:e2b-it-bf16"])()).resolves.toEqual({
      status: "model_missing",
      missingModels: ["gemma4:26b"],
      models: ["gemma4:e2b-it-bf16"],
    });
  });

  it("accepts the target model with an Ollama digest suffix", async () => {
    await expect(checker(["gemma4:26b@sha256:5571076f3d70"])()).resolves.toMatchObject({
      status: "healthy",
      models: ["gemma4:26b"],
    });
  });
});

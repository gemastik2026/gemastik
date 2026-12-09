import { describe, expect, it, vi } from "vitest";
import type { LightRagClient } from "@/lib/lightrag/client";
import { createAiHealthChecker } from "@/lib/ai/health";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({ OLLAMA_MODEL: "gemma4:26b" }),
}));

function checker(modelNames: string[]) {
  return createAiHealthChecker({
    baseUrl: "http://127.0.0.1:21434",
    portProbe: vi.fn().mockResolvedValue(true),
    fetchImpl: vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          models: modelNames.map((name) => ({ name })),
        }),
        { status: 200 },
      ),
    ),
    lightragClient: {
      getReadiness: vi.fn().mockResolvedValue({ status: "ready" }),
    } as unknown as LightRagClient,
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

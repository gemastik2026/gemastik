import { describe, expect, it, vi } from "vitest";
import { createAiGateway } from "@/lib/ai/gateway";
import { createAiHealthChecker } from "@/lib/ai/health";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("AI gateway", () => {
  it("uses the pinned generation model with non-streaming generation", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        response: "Jawaban",
        thinking: "Pertimbangan",
        total_duration: 4,
        prompt_eval_count: 5,
        eval_count: 6,
      }),
    );
    const gateway = createAiGateway({
      baseUrl: "http://127.0.0.1:11434/",
      fetchImpl,
    });

    await expect(
      gateway.generate({ prompt: "Apa layanan PPID?", system: "Jawab ringkas." }),
    ).resolves.toEqual({
      text: "Jawaban",
      thinking: "Pertimbangan",
      totalDurationNs: 4,
      promptTokens: 5,
      completionTokens: 6,
    });

    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:11434/api/generate");
    expect(JSON.parse(String(options?.body))).toMatchObject({
      model: "qwen3:14b",
      prompt: "Apa layanan PPID?",
      system: "Jawab ringkas.",
      stream: false,
    });
    expect(options?.headers).toMatchObject({ "Content-Type": "application/json" });
  });

  it("uses the pinned embedding model and rejects a vector with the wrong dimension", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({ embeddings: [Array.from({ length: 767 }, () => 0.25)] }),
    );
    const gateway = createAiGateway({
      baseUrl: "http://localhost:11434",
      fetchImpl,
    });

    await expect(gateway.embed(["SOP"])).rejects.toMatchObject({
      code: "EMBEDDING_DIMENSION",
      actual: 767,
    });

    const [, options] = fetchImpl.mock.calls[0];
    expect(JSON.parse(String(options?.body))).toMatchObject({
      model: "nomic-embed-text",
      input: ["SOP"],
      truncate: false,
    });
  });

  it("maps an Ollama 404 into a missing-model error", async () => {
    const gateway = createAiGateway({
      baseUrl: "http://[::1]:11434",
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ error: "model not found" }, 404),
      ),
    });

    await expect(gateway.generate({ prompt: "Halo" })).rejects.toMatchObject({
      code: "MODEL_NOT_FOUND",
      message: "model not found",
    });
  });

  it("rejects non-loopback gateway URLs", () => {
    expect(() =>
      createAiGateway({ baseUrl: "http://192.168.1.5:11434" }),
    ).toThrow("OLLAMA_BASE_URL harus loopback");
    expect(() => createAiGateway({ baseUrl: "https://127.0.0.1:11434" })).toThrow(
      "OLLAMA_BASE_URL harus loopback",
    );
  });
});

describe("classified AI health", () => {
  it("classifies a closed loopback port as tunnel_unavailable", async () => {
    const health = createAiHealthChecker({
      baseUrl: "http://127.0.0.1:11434",
      portProbe: vi.fn().mockResolvedValue(false),
    });

    await expect(health()).resolves.toMatchObject({ status: "tunnel_unavailable" });
  });

  it("classifies a failed loopback probe as tunnel_unavailable", async () => {
    const health = createAiHealthChecker({
      baseUrl: "http://127.0.0.1:11434",
      portProbe: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")),
    });

    await expect(health()).resolves.toMatchObject({ status: "tunnel_unavailable" });
  });

  it("classifies a reachable port with an unhealthy Ollama response", async () => {
    const health = createAiHealthChecker({
      baseUrl: "http://127.0.0.1:11434",
      portProbe: vi.fn().mockResolvedValue(true),
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 503)),
    });

    await expect(health()).resolves.toMatchObject({ status: "ollama_unavailable" });
  });

  it("bounds a stalled tags body parse to the five-second Ollama timeout", async () => {
    vi.useFakeTimers();
    try {
      const health = createAiHealthChecker({
        baseUrl: "http://127.0.0.1:11434",
        portProbe: vi.fn().mockResolvedValue(true),
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue({
          ok: true,
          json: () => new Promise(() => {}),
        } as Response),
      });

      const result = health();
      await vi.advanceTimersByTimeAsync(5_000);

      await expect(Promise.race([
        result,
        Promise.resolve({ status: "still_pending" }),
      ])).resolves.toMatchObject({ status: "ollama_unavailable" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports only the locked model absent from an otherwise valid Ollama catalog", async () => {
    const health = createAiHealthChecker({
      baseUrl: "http://127.0.0.1:11434",
      portProbe: vi.fn().mockResolvedValue(true),
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ models: [{ name: "qwen3:14b" }] }),
      ),
    });

    await expect(health()).resolves.toEqual({
      status: "model_missing",
      missingModels: ["nomic-embed-text"],
      models: ["qwen3:14b"],
    });
  });

  it("normalizes digest and latest-tagged copies of both locked models", async () => {
    const health = createAiHealthChecker({
      baseUrl: "http://127.0.0.1:11434",
      portProbe: vi.fn().mockResolvedValue(true),
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({
          models: [
            { name: "qwen3:14b@sha256:abc" },
            { name: " nomic-embed-text:latest " },
          ],
        }),
      ),
    });

    await expect(health()).resolves.toEqual({
      status: "healthy",
      models: ["qwen3:14b@sha256:abc", " nomic-embed-text:latest "],
    });
  });
});

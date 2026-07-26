import { describe, expect, it, vi } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";
import {
  AiGatewayError,
  createAiGateway,
  normalizeOllamaBaseUrl,
} from "@/lib/ai/gateway";

describe("AI gateway locked generation model", () => {
  it("sends qwen3:14b to Ollama /api/generate", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      response: "Jawaban resmi.",
      total_duration: 1_000,
      prompt_eval_count: 12,
      eval_count: 4,
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const gateway = createAiGateway({
      baseUrl: "http://127.0.0.1:11434",
      fetchImpl,
    });

    await gateway.generate({ prompt: "Jawab berdasarkan sumber resmi." });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:11434/api/generate");
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: GENERATION_MODEL,
      prompt: "Jawab berdasarkan sumber resmi.",
      stream: false,
    });
  });

  it("allows the internal AI-plane service name used by Compose", () => {
    expect(normalizeOllamaBaseUrl("http://ai-plane-tunnel:11434/")).toBe(
      "http://ai-plane-tunnel:11434",
    );
  });

  it("rejects arbitrary remote Ollama hosts and embedded credentials", () => {
    for (const baseUrl of [
      "https://ollama.example.test",
      "http://ollama.example.test:11434",
      "http://user:secret@ollama:11434",
    ]) {
      expect(() => normalizeOllamaBaseUrl(baseUrl)).toThrowError(
        expect.objectContaining<Partial<AiGatewayError>>({
          code: "INVALID_BASE_URL",
        }),
      );
    }
  });
});

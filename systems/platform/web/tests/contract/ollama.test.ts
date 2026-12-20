import { describe, expect, it } from "vitest";
import { z } from "zod";

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string() }),
      }),
    )
    .min(1),
});

const runOllamaContract = process.env["RUN_OLLAMA_CONTRACT"] === "true";
const contract = runOllamaContract ? describe : describe.skip;

contract("Ollama contract", () => {
  it("serves the pinned models through the LLM gateway", async () => {
    const { getAiHealth } = await import("@/lib/ai/health");
    await expect(getAiHealth()).resolves.toMatchObject({ status: "healthy" });
  }, 150_000);

  it("serves the OpenAI-compatible chat completions endpoint used by the SDK", async () => {
    const baseUrl = process.env["OLLAMA_BASE_URL"] ?? "http://127.0.0.1:21434";
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer ollama" },
      body: JSON.stringify({
        model: "gemma4:26b",
        messages: [{ role: "user", content: "Jawab hanya: ok" }],
        stream: false,
      }),
    });
    expect(response.ok).toBe(true);
    const body: unknown = await response.json();
    const json = completionSchema.parse(body);
    expect(json.choices[0]?.message.content.length).toBeGreaterThan(0);
  });
});

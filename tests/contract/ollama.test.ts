import { describe, expect, it } from "vitest";

const runOllamaContract = process.env.RUN_OLLAMA_CONTRACT === "true";
const contract = runOllamaContract ? describe : describe.skip;

contract("Ollama contract", () => {
  it("serves the pinned models over the classified gateway", async () => {
    const [{ aiGateway }, { getAiHealth }] = await Promise.all([
      import("@/lib/ai/gateway"),
      import("@/lib/ai/health"),
    ]);

    await expect(getAiHealth()).resolves.toMatchObject({ status: "healthy" });
    const embeddings = await aiGateway.embed(["Dokumen PPID"]);
    expect(embeddings).toHaveLength(1);
    expect(embeddings[0]).toHaveLength(768);
    expect(embeddings[0]?.every(Number.isFinite)).toBe(true);

    const result = await aiGateway.generate({
      prompt: "Jelaskan secara singkat layanan PPID.",
      format: {
        type: "object",
        properties: { answer: { type: "string" } },
        required: ["answer"],
        additionalProperties: false,
      },
    });
    expect(JSON.parse(result.text)).toEqual({ answer: expect.any(String) });
  }, 150_000);
});

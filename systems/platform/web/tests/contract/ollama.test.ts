import { describe, expect, it } from "vitest";

const runOllamaContract = process.env.RUN_OLLAMA_CONTRACT === "true";
const contract = runOllamaContract ? describe : describe.skip;

contract("Ollama contract", () => {
  it("serves the pinned models through LlamaIndex adapters", async () => {
    const [{ createLlamaIndexModels }, { getAiHealth }] = await Promise.all([
      import("@/lib/llamaindex/model"),
      import("@/lib/ai/health"),
    ]);

    await expect(getAiHealth()).resolves.toMatchObject({ status: "healthy" });
    const { embedModel } = createLlamaIndexModels();
    const embedding = await embedModel.getTextEmbedding("Dokumen PPID");
    expect(embedding).toHaveLength(768);
    expect(embedding.every(Number.isFinite)).toBe(true);

    const { llm } = createLlamaIndexModels();
    const result = await llm.complete({
      prompt: "Jelaskan secara singkat layanan PPID.",
    });
    expect(result.text).toEqual(expect.any(String));
  }, 150_000);
});

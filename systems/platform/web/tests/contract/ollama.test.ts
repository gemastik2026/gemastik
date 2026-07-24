import { describe, expect, it } from "vitest";

const runOllamaContract = process.env.RUN_OLLAMA_CONTRACT === "true";
const contract = runOllamaContract ? describe : describe.skip;

contract("Ollama contract", () => {
  it("serves the pinned models through the LLM gateway", async () => {
    const { getAiHealth } = await import("@/lib/ai/health");
    await expect(getAiHealth()).resolves.toMatchObject({ status: "healthy" });
  }, 150_000);
});

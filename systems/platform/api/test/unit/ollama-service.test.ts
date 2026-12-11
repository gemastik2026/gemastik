import { describe, expect, it } from "vitest";
import { estimateMessageTokens, type ChatMessage } from "../../src/conversations/ollama.service";

describe("Ollama multimodal ChatMessage helpers", () => {
  it("estimates text and image tokens for capacity checks", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "System prompt" },
      { role: "user", content: "Jelaskan gambar ini", images: ["AAAA", "BBBB"] },
    ];
    const estimate = estimateMessageTokens(messages);
    expect(estimate.imageCount).toBe(2);
    expect(estimate.totalImageBase64Bytes).toBe(8);
    expect(estimate.estimatedTokens).toBeGreaterThan(2048);
  });
});

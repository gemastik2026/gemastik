import { describe, expect, it } from "vitest";
import { createCreatorProviderOptions } from "@/lib/gov-agent/sdk-bootstrap";

describe("Creator Agents SDK provider boundary", () => {
  it("targets the AI-plane Ollama endpoint and the fixed model provider shape", () => {
    const options = createCreatorProviderOptions("http://ai-plane-tunnel:11434");

    expect(options).toEqual({
      baseURL: "http://ai-plane-tunnel:11434/v1",
      apiKey: "ollama",
      useResponses: false,
    });
  });

  it("rejects localhost as a live Creator inference endpoint", () => {
    expect(() => createCreatorProviderOptions("http://127.0.0.1:11434")).toThrow(
      "CREATOR_AI_PLANE_REQUIRED",
    );
  });
});

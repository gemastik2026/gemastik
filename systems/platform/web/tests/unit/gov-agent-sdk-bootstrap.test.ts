import { describe, expect, it } from "vitest";
import { createGovAgentProviderOptions } from "@/lib/gov-agent/sdk-bootstrap";

describe("createGovAgentProviderOptions", () => {
  it("points the OpenAI-compatible provider at the normalized Ollama /v1 endpoint", () => {
    const options = createGovAgentProviderOptions("http://127.0.0.1:11434");
    expect(options.baseURL).toBe("http://127.0.0.1:11434/v1");
    expect(options.apiKey).toBe("ollama");
    expect(options.useResponses).toBe(false);
  });

  it("rejects non-allowlisted hosts via normalizeOllamaBaseUrl", () => {
    expect(() => createGovAgentProviderOptions("https://example.com")).toThrow();
  });

  it("strips a trailing slash before appending /v1", () => {
    const options = createGovAgentProviderOptions("http://localhost:11434/");
    expect(options.baseURL).toBe("http://localhost:11434/v1");
  });
});

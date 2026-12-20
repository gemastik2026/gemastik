import OpenAI from "openai";
import { OpenAIChatCompletionsModel, setTracingDisabled, withTrace } from "@openai/agents";
import { describe, expect, it, vi } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";

const image = "data:image/png;base64,AAAA";
setTracingDisabled(true);

describe("Gov-Agent vision provider boundary", () => {
  it("converts input_image.image into Ollama image_url content", async () => {
    let requestBody: Record<string, unknown> | null = null;
    const client = new OpenAI({
      apiKey: "ollama",
      dangerouslyAllowBrowser: true,
      baseURL: "http://127.0.0.1:21434/v1",
      fetch: vi.fn(async (_input, init) => {
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            id: "vision-test",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content: "terbaca" },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }),
    });
    const model = new OpenAIChatCompletionsModel(client, GENERATION_MODEL);

    await withTrace("vision provider test", async () => {
      await model.getResponse({
        input: [
          {
            type: "message",
            role: "user",
            content: [
              { type: "input_text", text: "Baca gambar ini." },
              { type: "input_image", image, detail: "auto" },
            ],
          },
        ],
        modelSettings: {},
        tools: [],
        outputType: "text",
        handoffs: [],
        tracing: false,
      });
    });

    const messages = requestBody?.messages as Array<Record<string, unknown>>;
    const content = messages[0]?.["content"] as Array<Record<string, unknown>>;
    expect(requestBody?.model).toBe(GENERATION_MODEL);
    expect(content).toContainEqual({
      type: "image_url",
      image_url: { url: image, detail: "auto" },
    });
  });
});

import OpenAI from "openai";
import { OpenAIChatCompletionsModel, setTracingDisabled, withTrace } from "@openai/agents";
import { describe, expect, it, vi } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";

const image = "data:image/png;base64,AAAA";
setTracingDisabled(true);

describe("Gov-Agent vision provider boundary", () => {
  it("converts input_image.image into Ollama image_url content", async () => {
    const requestBody: { value: Record<string, unknown> | null } = { value: null };
    const client = new OpenAI({
      apiKey: "ollama",
      dangerouslyAllowBrowser: true,
      baseURL: "http://127.0.0.1:21434/v1",
      fetch: vi.fn((_input, init) => {
        try {
          requestBody.value = parseRecord(JSON.parse(String(init?.body)));
          return Promise.resolve(
            new Response(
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
            ),
          );
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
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

    const body = requiredValue(requestBody.value);
    const messages = parseArray(body["messages"]);
    const first = parseRecord(messages[0]);
    const content = parseArray(first["content"]);
    expect(body["model"]).toBe(GENERATION_MODEL);
    expect(content).toContainEqual({
      type: "image_url",
      image_url: { url: image, detail: "auto" },
    });
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function parseRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Objek tidak valid");
  }
  return Object.fromEntries(Object.entries(value));
}

function parseArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Array tidak valid");
  return value;
}

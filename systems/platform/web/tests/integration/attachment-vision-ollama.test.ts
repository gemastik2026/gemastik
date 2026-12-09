import OpenAI from "openai";
import {
  OpenAIChatCompletionsModel,
  setOpenAIAPI,
  setTracingDisabled,
  withTrace,
} from "@openai/agents";
import { describe, expect, it } from "vitest";
import { createGovAgentProviderOptions, GOV_AGENT_MODEL } from "@/lib/gov-agent/sdk-bootstrap";

const runVisionContract =
  process.env.OLLAMA_VISION_TEST_CONFIRMED === "true" && Boolean(process.env.OLLAMA_BASE_URL);
const contract = runVisionContract ? describe : describe.skip;
const onePixelPng =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

contract("Ollama Gemma vision contract", () => {
  it("reads a native input_image through the Agents SDK", async () => {
    setOpenAIAPI("chat_completions");
    setTracingDisabled(true);

    const options = createGovAgentProviderOptions(process.env.OLLAMA_BASE_URL!);
    const client = new OpenAI({
      apiKey: options.apiKey,
      baseURL: options.baseURL,
      dangerouslyAllowBrowser: true,
    });
    const model = new OpenAIChatCompletionsModel(client, GOV_AGENT_MODEL);

    const response = await withTrace("Ollama Gemma vision contract", async () =>
      model.getResponse({
        input: [
          {
            type: "message",
            role: "user",
            content: [
              { type: "input_text", text: "Baca gambar ini dan jawab singkat." },
              { type: "input_image", image: onePixelPng, detail: "auto" },
            ],
          },
        ],
        modelSettings: {},
        tools: [],
        outputType: "text",
        handoffs: [],
        tracing: false,
      }),
    );

    expect(response.output.length).toBeGreaterThan(0);
    expect(JSON.stringify(response.output)).toMatch(/output_text|text/i);
  }, 150_000);
});

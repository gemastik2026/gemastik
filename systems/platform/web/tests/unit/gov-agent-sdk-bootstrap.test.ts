import { describe, expect, it, vi } from "vitest";
import { OpenAIProvider, type OpenAIClient } from "@openai/agents";
import OpenAI from "openai";
import { GENERATION_MODEL } from "@/lib/ai/types";
import {
  createBoundedOllamaFetch,
  createGovAgentProviderOptions,
} from "@/lib/gov-agent/sdk-bootstrap";

describe("createGovAgentProviderOptions", () => {
  it("points the OpenAI-compatible provider at the normalized Ollama /v1 endpoint", () => {
    const options = createGovAgentProviderOptions("http://127.0.0.1:21434");
    expect(options.baseURL).toBe("http://127.0.0.1:21434/v1");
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

  it("bounds text chat context through native Ollama while preserving the OpenAI response shape", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: { role: "assistant", content: "Jawaban singkat." },
          done_reason: "stop",
          prompt_eval_count: 12,
          eval_count: 4,
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);

    const response = await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [{ role: "user", content: "Halo" }],
        stream: false,
      }),
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe("http://127.0.0.1:21434/api/chat");
    const requestBody = JSON.parse(String(init?.body));
    expect(requestBody.model).toBe("gemma4:26b");
    expect(requestBody.options.num_ctx).toBe(32768);
    expect(requestBody.options.num_predict).toBe(4096);
    expect(requestBody.stream).toBe(false);

    const responseBody = await response.json();
    expect(responseBody.choices[0].message.content).toBe("Jawaban singkat.");
    expect(responseBody.usage).toMatchObject({
      prompt_tokens: 12,
      completion_tokens: 4,
      total_tokens: 16,
    });
  });

  it("normalizes text content arrays before sending conversation history to native Ollama", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: { role: "assistant", content: "Jawaban berikutnya." },
          done_reason: "stop",
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);

    await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [
          {
            role: "user",
            content: [{ type: "input_text", text: "Pertanyaan sebelumnya" }],
          },
          {
            role: "assistant",
            content: [{ type: "output_text", text: "Jawaban sebelumnya" }],
          },
          { role: "user", content: "Pertanyaan sekarang" },
        ],
        stream: false,
      }),
    });

    const requestBody = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(requestBody.messages.map((message: { content: unknown }) => message.content)).toEqual([
      "Pertanyaan sebelumnya",
      "Jawaban sebelumnya",
      "Pertanyaan sekarang",
    ]);
  });

  it("maps OpenAI tool results to Ollama tool_name messages", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: { role: "assistant", content: "Selesai." },
          done_reason: "stop",
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);

    await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [
          { role: "user", content: "Buat skill." },
          {
            role: "assistant",
            content: null,
            reasoning: "Menentukan langkah berikutnya.",
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "exec_shell", arguments: '{"command":"pwd"}' },
              },
            ],
          },
          {
            role: "tool",
            tool_call_id: "call-1",
            content: JSON.stringify({ ok: true }),
          },
        ],
        tools: [
          {
            type: "function",
            function: { name: "exec_shell", parameters: { type: "object" } },
          },
        ],
        stream: false,
      }),
    });

    const requestBody = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(requestBody.messages[2]).toMatchObject({
      role: "tool",
      tool_name: "exec_shell",
      content: JSON.stringify({ ok: true }),
    });
    expect(requestBody.messages[2].tool_call_id).toBeUndefined();
    expect(requestBody.messages[1].thinking).toBe("Menentukan langkah berikutnya.");
    expect(requestBody.messages[1].reasoning).toBeUndefined();
  });

  it("enables native thinking for tool calls so reasoning history survives replay", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "knowledge_search", arguments: { query: "keberatan" } },
              },
            ],
          },
          done_reason: "stop",
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);

    await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [{ role: "user", content: "kapan mengajukan keberatan?" }],
        tools: [
          {
            type: "function",
            function: {
              name: "knowledge_search",
              description: "Cari sumber resmi.",
              parameters: {
                $schema: "http://json-schema.org/draft-07/schema#",
                type: "object",
                properties: { query: { type: "string" } },
                required: ["query"],
              },
              strict: true,
            },
          },
        ],
        tool_choice: "knowledge_search",
        stream: false,
      }),
    });

    const requestBody = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(requestBody.think).toBe(true);
    expect(requestBody.tool_choice).toBe("knowledge_search");
    expect(requestBody.tools[0].function.strict).toBeUndefined();
    expect(requestBody.tools[0].function.parameters.$schema).toBeUndefined();
  });

  it("can disable native thinking for tool calls", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "knowledge_search", arguments: {} },
              },
            ],
          },
          done_reason: "stop",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl, {
      thinkForToolCalls: false,
    });

    await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [{ role: "user", content: "susun kasus uji" }],
        tools: [
          {
            type: "function",
            function: { name: "define_test_cases", parameters: { type: "object" } },
          },
        ],
        tool_choice: "define_test_cases",
        stream: false,
      }),
    });

    const requestBody = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(requestBody.think).toBeUndefined();
  });

  it("canonicalizes a one-character model typo to the advertised tool name", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: {
                  name: "dukcapyl_get_application_status",
                  arguments: { nik: "3201234500000002", page: 2 },
                },
              },
            ],
          },
          done_reason: "stop",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);

    const response = await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [{ role: "user", content: "halaman berikutnya" }],
        tools: [
          {
            type: "function",
            function: { name: "dukcapil_get_application_status", parameters: { type: "object" } },
          },
        ],
        stream: false,
      }),
    });

    const responseBody = await response.json();
    expect(responseBody.choices[0].message.tool_calls[0].function.name).toBe(
      "dukcapil_get_application_status",
    );
  });

  it("strips a stray non-ASCII byte from a model tool name", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "define_test_\u00c2cases", arguments: {} },
              },
            ],
          },
          done_reason: "stop",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);

    const response = await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [{ role: "user", content: "susun kasus uji" }],
        tools: [
          {
            type: "function",
            function: { name: "define_test_cases", parameters: { type: "object" } },
          },
        ],
        stream: false,
      }),
    });

    const responseBody = await response.json();
    expect(responseBody.choices[0].message.tool_calls[0].function.name).toBe("define_test_cases");
  });

  it("keeps image requests on the OpenAI-compatible vision endpoint", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("vision-response", { status: 200 }));
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);
    const requestInit: RequestInit = {
      method: "POST",
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Apa ini?" },
              { type: "image_url", image_url: { url: "data:image/png;base64,abc" } },
            ],
          },
        ],
        stream: false,
      }),
    };

    const response = await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", requestInit);

    expect(await response.text()).toBe("vision-response");
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:21434/v1/chat/completions",
      requestInit,
    );
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).model).toBe("gemma4:26b");
  });

  it("replaces null assistant content before a vision follow-up reaches Ollama", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("vision-response", { status: 200 }));
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);

    await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: "data:image/png;base64,abc" } }],
          },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "search", arguments: '{"query":"audit"}' },
              },
            ],
          },
        ],
        stream: false,
      }),
    });

    const requestBody = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(requestBody.messages[1].content).toBe("");
    expect(requestBody.messages[0].content[0].type).toBe("image_url");
  });

  it("converts native streaming tool output into one valid OpenAI stream", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: {
            role: "assistant",
            content: "Saya cek dulu.",
            thinking: "Menentukan sumber.",
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "search", arguments: { query: "bansos" } },
              },
            ],
          },
          done_reason: "stop",
          prompt_eval_count: 20,
          eval_count: 7,
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const boundedFetch = createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl);

    const response = await boundedFetch("http://127.0.0.1:21434/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: GENERATION_MODEL,
        messages: [
          { role: "user", content: "Cari" },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call-history",
                type: "function",
                function: {
                  name: "search",
                  arguments: '{"query":"lama"}',
                },
              },
            ],
          },
          {
            role: "tool",
            tool_call_id: "call-history",
            content: "Hasil lama",
          },
        ],
        tools: [
          {
            type: "function",
            function: { name: "search", parameters: { type: "object" } },
          },
        ],
        response_format: { type: "json_object" },
        stream: true,
      }),
    });

    const requestBody = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(requestBody.options.num_ctx).toBe(32768);
    expect(requestBody.format).toBe("json");
    expect(requestBody.tools).toHaveLength(1);
    expect(requestBody.messages[1].tool_calls[0].function.arguments).toEqual({
      query: "lama",
    });

    const lines = (await response.text()).trim().split("\n\n");
    const chunk = JSON.parse(lines[0].replace(/^data: /, ""));
    expect(chunk.choices[0].delta).toMatchObject({
      role: "assistant",
      content: "Saya cek dulu.",
      reasoning: "Menentukan sumber.",
    });
    expect(chunk.choices[0].delta.tool_calls[0]).toMatchObject({
      id: "call-1",
      function: { name: "search", arguments: '{"query":"bansos"}' },
    });
    expect(lines[1]).toBe("data: [DONE]");
  });

  it("works as the Agents SDK streaming model transport", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: GENERATION_MODEL,
          message: { role: "assistant", content: "Jawaban dari model." },
          done_reason: "stop",
          prompt_eval_count: 10,
          eval_count: 5,
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const client = new OpenAI({
      apiKey: "ollama",
      baseURL: "http://127.0.0.1:21434/v1",
      dangerouslyAllowBrowser: true,
      fetch: createBoundedOllamaFetch("http://127.0.0.1:21434", fetchImpl),
    });
    const provider = new OpenAIProvider({
      openAIClient: client as unknown as OpenAIClient,
      useResponses: false,
    });
    const model = await provider.getModel(GENERATION_MODEL);
    const events = [];
    for await (const event of model.getStreamedResponse({
      input: "Halo",
      modelSettings: {},
      tools: [],
      outputType: "text",
      handoffs: [],
      tracing: false,
    })) {
      events.push(event);
    }

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(
      events.some(
        (event) => event.type === "output_text_delta" && event.delta === "Jawaban dari model.",
      ),
    ).toBe(true);
    expect(events.at(-1)?.type).toBe("response_done");
  });
});

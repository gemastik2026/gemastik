import { describe, expect, it } from "vitest";
import { z } from "zod";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { type AiGatewayError, createAiGateway, normalizeOllamaBaseUrl } from "@/lib/ai/gateway";
import { mockFetch, parseJsonValue, requiredValue } from "../helpers/http";

const toolTurnRequest = {
  messages: [{ role: "user" as const, content: "Periksa paket skill." }],
  tools: [
    {
      name: "exec_shell",
      description: "Menjalankan command pada workspace sesi.",
      inputSchema: { type: "object", properties: { command: { type: "string" } } },
    },
  ],
  signal: undefined as AbortSignal | undefined,
};

function chatResponse(message: unknown, extra: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({
      message,
      total_duration: 1_000_000,
      prompt_eval_count: 30,
      eval_count: 12,
      ...extra,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

const toolTurnFixture = {
  message: {
    role: "assistant",
    content: "Saya akan memeriksa paket.",
    thinking: "private reasoning",
    tool_calls: [
      {
        function: {
          name: "exec_shell",
          arguments: { command: "cat SKILL.md" },
        },
      },
    ],
  },
  total_duration: 1_000_000,
  prompt_eval_count: 30,
  eval_count: 12,
};

describe("AI gateway locked generation model", () => {
  it("sends Gemma vision to Ollama /api/generate", async () => {
    const fetchImpl = mockFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            response: "Jawaban resmi.",
            total_duration: 1_000,
            prompt_eval_count: 12,
            eval_count: 4,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ),
    );
    const gateway = createAiGateway({
      baseUrl: "http://127.0.0.1:21434",
      fetchImpl,
    });

    await gateway.generate({ prompt: "Jawab berdasarkan sumber resmi." });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = requiredValue(fetchImpl.mock.calls[0]);
    expect(url).toBe("http://127.0.0.1:21434/api/generate");
    const body = parseJsonValue(requiredValue(init).body);
    expect(body).toMatchObject({
      model: "gemma4:26b",
      prompt: "Jawab berdasarkan sumber resmi.",
      stream: false,
    });
    expect(z.object({ model: z.string() }).parse(body).model).toBe(GENERATION_MODEL);
  });

  it("allows the host-gateway endpoint used by Compose", () => {
    expect(normalizeOllamaBaseUrl("http://host.docker.internal:21434/")).toBe(
      "http://host.docker.internal:21434",
    );
  });

  it("rejects arbitrary remote Ollama hosts and embedded credentials", () => {
    for (const baseUrl of [
      "https://ollama.example.test",
      "http://ollama.example.test:11434",
      "http://user:secret@ollama:11434",
    ]) {
      expect(() => normalizeOllamaBaseUrl(baseUrl)).toThrow(
        expect.objectContaining<Partial<AiGatewayError>>({
          code: "INVALID_BASE_URL",
        }),
      );
    }
  });
});

describe("AI gateway tool turns", () => {
  it("posts to /api/chat, never /api/generate", async () => {
    const fetchImpl = mockFetch(() =>
      Promise.resolve(chatResponse({ role: "assistant", content: "Oke." })),
    );
    const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });

    await gateway.toolTurn(toolTurnRequest);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url] = requiredValue(fetchImpl.mock.calls[0]);
    expect(url).toBe("http://127.0.0.1:21434/api/chat");
  });

  it("sends the configured model, stream false, messages, and OpenAI-shaped function definitions", async () => {
    const fetchImpl = mockFetch(() =>
      Promise.resolve(chatResponse({ role: "assistant", content: "Oke." })),
    );
    const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });

    await gateway.toolTurn(toolTurnRequest);

    const [url, init] = requiredValue(fetchImpl.mock.calls[0]);
    expect(url).toBe("http://127.0.0.1:21434/api/chat");
    const requestBody = parseJsonValue(requiredValue(init).body);
    expect(z.object({ model: z.string() }).parse(requestBody).model).toBe("gemma4:26b");
    expect(z.object({ model: z.string() }).parse(requestBody).model).toBe(GENERATION_MODEL);
    expect(requestBody).toEqual({
      model: GENERATION_MODEL,
      messages: toolTurnRequest.messages,
      tools: [
        {
          type: "function",
          function: {
            name: "exec_shell",
            description: "Menjalankan command pada workspace sesi.",
            parameters: { type: "object", properties: { command: { type: "string" } } },
          },
        },
      ],
      stream: false,
    });
  });

  it("parses assistant content and message.tool_calls function name and arguments", async () => {
    const fetchImpl = mockFetch(() => Promise.resolve(chatResponse(toolTurnFixture.message)));
    const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });

    const result = await gateway.toolTurn(toolTurnRequest);

    expect(result.content).toBe("Saya akan memeriksa paket.");
    expect(result.toolCalls).toEqual([
      { name: "exec_shell", arguments: { command: "cat SKILL.md" } },
    ]);
    expect(result.totalDurationNs).toBe(1_000_000);
    expect(result.promptTokens).toBe(30);
    expect(result.completionTokens).toBe(12);
  });

  it("accepts tool call arguments as a JSON string", async () => {
    const fetchImpl = mockFetch(() =>
      Promise.resolve(
        chatResponse({
          role: "assistant",
          content: "Membaca.",
          tool_calls: [
            {
              function: {
                name: "exec_shell",
                arguments: JSON.stringify({ command: "cat SKILL.md" }),
              },
            },
          ],
        }),
      ),
    );
    const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });

    const result = await gateway.toolTurn(toolTurnRequest);

    expect(result.toolCalls).toEqual([
      { name: "exec_shell", arguments: { command: "cat SKILL.md" } },
    ]);
  });

  it("preserves multiple tool calls for the orchestrator to reject", async () => {
    const fetchImpl = mockFetch(() =>
      Promise.resolve(
        chatResponse({
          role: "assistant",
          content: "Dua panggilan.",
          tool_calls: [
            { function: { name: "exec_shell", arguments: { command: "cat SKILL.md" } } },
            { function: { name: "search_knowledge", arguments: { query: "PPID" } } },
          ],
        }),
      ),
    );
    const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });

    const result = await gateway.toolTurn(toolTurnRequest);

    expect(result.toolCalls).toHaveLength(2);
    expect(result.toolCalls[0]?.name).toBe("exec_shell");
    expect(result.toolCalls[1]?.name).toBe("search_knowledge");
  });

  it("forwards an external abort signal through the timeout composition", async () => {
    const controller = new AbortController();
    const fetchImpl = mockFetch((_url, init) =>
      Promise.resolve().then(() => {
        const signal = init?.signal;
        if (!signal) throw new Error("Sinyal pembatalan tidak tersedia");
        return new Promise<Response>((_resolve, reject) => {
          if (signal.aborted) {
            reject(
              signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)),
            );
            return;
          }
          signal.addEventListener(
            "abort",
            () => {
              reject(
                signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)),
              );
            },
            { once: true },
          );
        });
      }),
    );
    const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });

    const pending = gateway.toolTurn({ ...toolTurnRequest, signal: controller.signal });
    controller.abort(new DOMException("Aborted", "AbortError"));

    await expect(pending).rejects.toThrow("Aborted");
  });

  it("never returns thinking or places it in assistant content", async () => {
    const fetchImpl = mockFetch(() => Promise.resolve(chatResponse(toolTurnFixture.message)));
    const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });

    const result = await gateway.toolTurn(toolTurnRequest);

    expect(result).not.toHaveProperty("thinking");
    expect(result.content).toBe("Saya akan memeriksa paket.");
    expect(result.content).not.toContain("private reasoning");
  });

  it("rejects malformed tool arguments with OLLAMA_RESPONSE", async () => {
    const malformedArguments = [
      {
        role: "assistant",
        content: "x",
        tool_calls: [{ function: { name: "exec_shell", arguments: ["not", "object"] } }],
      },
      {
        role: "assistant",
        content: "x",
        tool_calls: [{ function: { name: "exec_shell", arguments: "{not json" } }],
      },
      {
        role: "assistant",
        content: "x",
        tool_calls: [{ function: { name: "exec_shell", arguments: "" } }],
      },
      { role: "assistant", content: "x", tool_calls: [{ function: { name: "exec_shell" } }] },
      { role: "assistant", content: "x", tool_calls: [{ function: {} }] },
    ];
    for (const message of malformedArguments) {
      const fetchImpl = mockFetch(() => Promise.resolve(chatResponse(message)));
      const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });
      await expect(gateway.toolTurn(toolTurnRequest)).rejects.toMatchObject({
        code: "OLLAMA_RESPONSE",
      });
    }
  });

  it("rejects malformed response envelopes with OLLAMA_RESPONSE", async () => {
    const malformedEnvelopes = [
      {},
      { message: 42 },
      { message: [] },
      { message: { content: "x" }, tool_calls: "not-an-array" },
      { message: null },
    ];
    for (const body of malformedEnvelopes) {
      const fetchImpl = mockFetch(() =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      );
      const gateway = createAiGateway({ baseUrl: "http://127.0.0.1:21434", fetchImpl });
      await expect(gateway.toolTurn(toolTurnRequest)).rejects.toMatchObject({
        code: "OLLAMA_RESPONSE",
      });
    }
  });
});

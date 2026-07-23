import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    OLLAMA_MODEL: "qwen3:14b",
    OLLAMA_EMBEDDING_MODEL: "nomic-embed-text",
  }),
}));

vi.mock("server-only", () => ({}));

const ollamaConstructors: Array<{ model: string; config: { host: string }; options?: unknown }> = [];
const embedConstructors: Array<{ model: string; config: { host: string } }> = [];

vi.mock("@llamaindex/ollama", () => {
  class MockOllama {
    complete: ReturnType<typeof vi.fn>;
    constructor(opts: { model: string; config: { host: string }; options?: unknown }) {
      ollamaConstructors.push({ model: opts.model, config: opts.config, options: opts.options });
      this.complete = vi.fn();
    }
  }
  class MockEmbed {
    getTextEmbedding: ReturnType<typeof vi.fn>;
    constructor(opts: { model: string; config: { host: string } }) {
      embedConstructors.push({ model: opts.model, config: opts.config });
      this.getTextEmbedding = vi.fn();
    }
  }
  return { Ollama: MockOllama, OllamaEmbedding: MockEmbed };
});

describe("LlamaIndex model construction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ollamaConstructors.length = 0;
    embedConstructors.length = 0;
  });

  it("uses the validated local URL and exact model names from env", async () => {
    const { createLlamaIndexModels } = await import("@/lib/llamaindex/model");

    const models = createLlamaIndexModels();
    expect(models).toBeDefined();
    expect(models.llm).toBeDefined();
    expect(models.embedModel).toBeDefined();

    expect(ollamaConstructors).toHaveLength(1);
    expect(ollamaConstructors[0]).toMatchObject({
      model: "qwen3:14b",
      config: { host: "http://127.0.0.1:11434" },
    });
    expect(ollamaConstructors[0]?.options).toMatchObject({
      temperature: 0.1,
      num_ctx: 16_384,
    });

    expect(embedConstructors).toHaveLength(1);
    expect(embedConstructors[0]).toMatchObject({
      model: "nomic-embed-text",
      config: { host: "http://127.0.0.1:11434" },
    });
  });

  it("returns a cached singleton on subsequent calls", async () => {
    const { createLlamaIndexModels } = await import("@/lib/llamaindex/model");
    ollamaConstructors.length = 0;
    embedConstructors.length = 0;

    const first = createLlamaIndexModels();
    const second = createLlamaIndexModels();
    expect(first).toBe(second);
    expect(ollamaConstructors).toHaveLength(0);
    expect(embedConstructors).toHaveLength(0);
  });
});

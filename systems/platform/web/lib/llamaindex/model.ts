import "server-only";

import { Ollama } from "@llamaindex/ollama";
import { OllamaEmbedding } from "@llamaindex/ollama";
import { getOllamaConfig } from "./config";

let models: { llm: Ollama; embedModel: OllamaEmbedding } | null = null;

export function createLlamaIndexModels() {
  if (models) return models;
  const config = getOllamaConfig();
  const llm = new Ollama({
    model: config.model,
    config: { host: config.baseUrl },
    options: { temperature: 0.1, num_ctx: 16_384 },
  });
  const embedModel = new OllamaEmbedding({
    model: config.embeddingModel,
    config: { host: config.baseUrl },
  });
  models = { llm, embedModel };
  return models;
}

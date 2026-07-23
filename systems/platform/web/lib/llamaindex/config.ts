import "server-only";
import { serverEnv } from "@/lib/env";

export function getOllamaConfig() {
  return {
    baseUrl: serverEnv().OLLAMA_BASE_URL,
    model: serverEnv().OLLAMA_MODEL,
    embeddingModel: serverEnv().OLLAMA_EMBEDDING_MODEL,
  };
}

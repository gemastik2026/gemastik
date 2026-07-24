export const GENERATION_MODEL = "gemma4:31b" as const;
export type GenerationModel = typeof GENERATION_MODEL;
export const EMBEDDING_MODEL = "nomic-embed-text" as const;
export const EMBEDDING_DIMENSIONS = 768 as const;

export type GenerateRequest = {
  prompt: string;
  system?: string;
  format?: object;
  signal?: AbortSignal;
};

export type GenerateResult = {
  text: string;
  thinking?: string;
  totalDurationNs: number;
  promptTokens: number;
  completionTokens: number;
};

export type AiHealth =
  | { status: "healthy"; models: string[]; dependencies: Record<string, string> }
  | { status: "tunnel_unavailable"; message: string }
  | { status: "ollama_unavailable"; message: string }
  | { status: "model_missing"; missingModels: string[]; models: string[] }
  | { status: "lightrag_unavailable"; message: string }
  | { status: "lightrag_not_ready"; message: string };

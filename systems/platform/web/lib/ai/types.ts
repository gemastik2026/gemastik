export const EMBEDDING_DIMENSIONS = 768 as const;

export type GenerateRequest = {
  prompt: string;
  system?: string;
  format?: object;
  signal?: AbortSignal;
};

export type AiHealth =
  | { status: "healthy"; models: string[] }
  | { status: "tunnel_unavailable"; message: string }
  | { status: "ollama_unavailable"; message: string }
  | { status: "model_missing"; missingModels: string[]; models: string[] };

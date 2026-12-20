export const GENERATION_MODEL = "gemma4:26b" as const;
export type GenerationModel = typeof GENERATION_MODEL;
export const EMBEDDING_MODEL = "bge-m3" as const;
export const EMBEDDING_DIMENSIONS = 1024 as const;

export type GenerateRequest = {
  prompt: string;
  system?: string | undefined;
  format?: object | undefined;
  signal?: AbortSignal | undefined;
};

export type GenerateResult = {
  text: string;
  thinking?: string | undefined;
  totalDurationNs: number;
  promptTokens: number;
  completionTokens: number;
};

export type AiToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type AiToolMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type AiToolTurnRequest = {
  messages: AiToolMessage[];
  tools: AiToolDefinition[];
  signal?: AbortSignal | undefined;
};

export type AiToolCall = {
  name: string;
  arguments: unknown;
};

export type AiToolTurnResult = {
  content: string;
  toolCalls: AiToolCall[];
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

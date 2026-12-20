import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppConfig } from "../config/configuration";
import { isRecord } from "../common/value";

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
  images?: string[] | undefined;
};

export type TokenSink = (delta: string) => void;

const TOKENS_PER_IMAGE_ESTIMATE = 1_024;
const RESERVED_OUTPUT_TOKENS = 4_096;
const MAX_IMAGES_PER_REQUEST = 24;

export function estimateMessageTokens(messages: ChatMessage[]): {
  estimatedTokens: number;
  imageCount: number;
  totalImageBase64Bytes: number;
} {
  let textChars = 0;
  let imageCount = 0;
  let totalImageBase64Bytes = 0;
  for (const message of messages) {
    textChars += message.content.length + 16;
    if (message.images && message.images.length > 0) {
      imageCount += message.images.length;
      for (const img of message.images) {
        totalImageBase64Bytes += img.length;
      }
    }
  }
  const textTokens = Math.ceil(textChars / 3);
  const imageTokens = imageCount * TOKENS_PER_IMAGE_ESTIMATE;
  return {
    estimatedTokens: textTokens + imageTokens,
    imageCount,
    totalImageBase64Bytes,
  };
}

@Injectable()
export class OllamaService {
  private readonly logger = new Logger(OllamaService.name);
  private readonly config: AppConfig;
  private cachedContextLength: number | null = null;

  constructor(configService: ConfigService) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  get available(): boolean {
    return Boolean(this.config.OLLAMA_BASE_URL);
  }

  async getContextLength(signal?: AbortSignal): Promise<number> {
    if (this.cachedContextLength !== null) return this.cachedContextLength;
    try {
      const response = await fetch(`${this.config.OLLAMA_BASE_URL}/api/show`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: this.config.OLLAMA_MODEL }),
        signal: signal ?? AbortSignal.timeout(5_000),
      });
      if (response.ok) {
        const raw: unknown = await response.json();
        const info = isRecord(raw) && isRecord(raw["model_info"]) ? raw["model_info"] : {};
        for (const [key, value] of Object.entries(info)) {
          if (key.endsWith(".context_length") && typeof value === "number" && value > 0) {
            this.cachedContextLength = value;
            return value;
          }
        }
      }
    } catch {}
    return this.config.OLLAMA_CONTEXT_LENGTH;
  }

  async checkCapacity(
    messages: ChatMessage[],
    signal?: AbortSignal,
  ): Promise<{
    fits: boolean;
    estimatedTokens: number;
    maxInputTokens: number;
    imageCount: number;
    maxImages: number;
  }> {
    const contextLength = await this.getContextLength(signal);
    const maxInputTokens = Math.max(4_096, contextLength - RESERVED_OUTPUT_TOKENS);
    const estimate = estimateMessageTokens(messages);
    const fits =
      estimate.estimatedTokens <= maxInputTokens && estimate.imageCount <= MAX_IMAGES_PER_REQUEST;
    return {
      fits,
      estimatedTokens: estimate.estimatedTokens,
      maxInputTokens,
      imageCount: estimate.imageCount,
      maxImages: MAX_IMAGES_PER_REQUEST,
    };
  }

  async *streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
  ): AsyncGenerator<string, void, unknown> {
    const serializedMessages = messages.map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.images && message.images.length > 0 ? { images: message.images } : {}),
    }));
    const response = await fetch(`${this.config.OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.config.OLLAMA_MODEL,
        messages: serializedMessages,
        stream: true,
        options: { temperature: 0.2 },
      }),
      signal,
    });
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => "");
      this.logger.warn(
        `Ollama /api/chat failed (${String(response.status)}): ${detail.slice(0, 300)}`,
      );
      throw new Error("OLLAMA_UNAVAILABLE");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          try {
            const parsed: unknown = JSON.parse(line);
            if (!isRecord(parsed)) continue;
            const message = parsed["message"];
            const delta =
              isRecord(message) && typeof message["content"] === "string"
                ? message["content"]
                : undefined;
            if (delta) yield delta;
            if (parsed["done"] === true) return;
          } catch {}
        }
        newline = buffer.indexOf("\n");
      }
    }
  }

  async complete(messages: ChatMessage[], signal: AbortSignal): Promise<string> {
    let output = "";
    for await (const delta of this.streamChat(messages, signal)) {
      output += delta;
    }
    return output.trim();
  }
}

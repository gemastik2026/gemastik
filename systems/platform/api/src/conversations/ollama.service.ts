import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppConfig } from "../config/configuration";

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type TokenSink = (delta: string) => void;

@Injectable()
export class OllamaService {
  private readonly logger = new Logger(OllamaService.name);
  private readonly config: AppConfig;

  constructor(configService: ConfigService) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  get available(): boolean {
    return Boolean(this.config.OLLAMA_BASE_URL);
  }

  async *streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
  ): AsyncGenerator<string, void, unknown> {
    const response = await fetch(`${this.config.OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.config.OLLAMA_MODEL,
        messages,
        stream: true,
        options: { temperature: 0.2 },
      }),
      signal,
    });
    if (!response.ok || !response.body) {
      throw new Error("OLLAMA_UNAVAILABLE");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          try {
            const parsed = JSON.parse(line) as {
              message?: { content?: string };
              done?: boolean;
            };
            const delta = parsed.message?.content;
            if (delta) yield delta;
            if (parsed.done) return;
          } catch {
            // Ignore malformed partial lines; Ollama emits one JSON per line.
          }
        }
        newline = buffer.indexOf("\n");
      }
    }
  }

  async complete(
    messages: ChatMessage[],
    signal: AbortSignal,
  ): Promise<string> {
    let output = "";
    for await (const delta of this.streamChat(messages, signal)) {
      output += delta;
    }
    return output.trim();
  }
}

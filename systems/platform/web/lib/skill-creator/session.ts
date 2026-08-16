import "server-only";

import type { AgentInputItem, Session } from "@openai/agents";

/**
 * @openai/agents@0.14 exposes the Session interface but not the newer
 * MemorySession helper. Keep the Creator history process-local while using the
 * SDK contract directly so the runner can pass it to `run()`.
 */
export class CreatorMemorySession implements Session {
  private readonly sessionId: string;
  private items: AgentInputItem[] = [];

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  async getSessionId(): Promise<string> {
    return this.sessionId;
  }

  async getItems(limit?: number): Promise<AgentInputItem[]> {
    if (limit === undefined) return [...this.items];
    if (limit <= 0) return [];
    return this.items.slice(Math.max(this.items.length - limit, 0));
  }

  async addItems(items: AgentInputItem[]): Promise<void> {
    this.items.push(...items);
  }

  async popItem(): Promise<AgentInputItem | undefined> {
    return this.items.pop();
  }

  async clearSession(): Promise<void> {
    this.items = [];
  }

  dispose(): void {
    this.items = [];
  }
}

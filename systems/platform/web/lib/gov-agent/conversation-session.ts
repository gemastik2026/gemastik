import "server-only";

import type { AgentInputItem, Session } from "@openai/agents";

export type StoredConversationMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
};

function toInputItem(message: StoredConversationMessage): AgentInputItem {
  if (message.role === "user") {
    return {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: message.content }],
    };
  }
  return {
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: message.content }],
  };
}

export class GovConversationSession implements Session {
  private readonly sessionId: string;
  private readonly load: () => Promise<StoredConversationMessage[]>;
  private items: AgentInputItem[] | null = null;

  constructor(input: { sessionId: string; load: () => Promise<StoredConversationMessage[]> }) {
    this.sessionId = input.sessionId;
    this.load = input.load;
  }

  getSessionId(): Promise<string> {
    return Promise.resolve(this.sessionId);
  }

  async getItems(limit?: number): Promise<AgentInputItem[]> {
    if (this.items === null) {
      const messages = await this.load();
      this.items = messages.map(toInputItem);
    }
    if (limit === undefined) return [...this.items];
    if (limit <= 0) return [];
    return this.items.slice(Math.max(this.items.length - limit, 0));
  }

  async addItems(_items: AgentInputItem[]): Promise<void> {
    // No-op by design: the service layer persists user/assistant messages.
  }

  popItem(): Promise<AgentInputItem | undefined> {
    if (this.items === null || this.items.length === 0) return Promise.resolve(undefined);
    return Promise.resolve(this.items.pop());
  }

  clearSession(): Promise<void> {
    this.items = [];
    return Promise.resolve();
  }
}

/** In-memory session seeded from evaluation history ({ role, content } pairs). */
export function seededConversationSession(
  sessionId: string,
  history: Array<{ role: string; content: string }>,
): GovConversationSession {
  const messages: StoredConversationMessage[] = history
    .filter((entry) => entry.role === "user" || entry.role === "assistant")
    .map((entry, index) => ({
      id: `seed-${String(index)}`,
      role: entry.role as "user" | "assistant",
      content: entry.content,
    }));
  return new GovConversationSession({ sessionId, load: () => Promise.resolve(messages) });
}

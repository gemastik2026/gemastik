import { describe, expect, it } from "vitest";
import {
  GovConversationSession,
  seededConversationSession,
} from "@/lib/gov-agent/conversation-session";

describe("GovConversationSession", () => {
  it("maps committed messages to SDK input items, oldest first", async () => {
    const session = new GovConversationSession({
      sessionId: "conv-1",
      load: async () => [
        { id: "m1", role: "user", content: "Halo" },
        { id: "m2", role: "assistant", content: "Selamat datang" },
      ],
    });
    expect(await session.getSessionId()).toBe("conv-1");
    const items = await session.getItems();
    expect(items).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "Halo" }] },
      {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Selamat datang" }],
      },
    ]);
  });

  it("honours the limit by keeping the most recent messages", async () => {
    const session = new GovConversationSession({
      sessionId: "conv-1",
      load: async () => [
        { id: "m1", role: "user", content: "satu" },
        { id: "m2", role: "assistant", content: "dua" },
        { id: "m3", role: "user", content: "tiga" },
      ],
    });
    const items = await session.getItems(2);
    expect(items).toHaveLength(2);
    expect(JSON.stringify(items[0])).toContain("dua");
  });

  it("addItems is a deliberate no-op (service layer owns persistence)", async () => {
    const session = new GovConversationSession({ sessionId: "conv-1", load: async () => [] });
    await session.addItems([
      { type: "message", role: "user", content: [{ type: "input_text", text: "x" }] },
    ] as never);
    expect(await session.getItems()).toEqual([]);
  });

  it("popItem and clearSession only affect the in-memory view", async () => {
    let loadCalls = 0;
    const session = new GovConversationSession({
      sessionId: "conv-1",
      load: async () => {
        loadCalls += 1;
        return [{ id: "m1", role: "user", content: "satu" }];
      },
    });
    expect(await session.popItem()).toBeUndefined();
    await session.getItems();
    expect(await session.popItem()).not.toBeUndefined();
    await session.clearSession();
    expect(await session.getItems()).toEqual([]);
    expect(loadCalls).toBe(1);
  });
});

describe("seededConversationSession (evaluation mode)", () => {
  it("seeds history from role/content pairs", async () => {
    const session = seededConversationSession("eval-1", [
      { role: "user", content: "Halo" },
      { role: "assistant", content: "Ya?" },
    ]);
    const items = await session.getItems();
    expect(items).toHaveLength(2);
    expect(JSON.stringify(items[1])).toContain("Ya?");
  });
});

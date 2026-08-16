import { describe, expect, it } from "vitest";
import type { AgentInputItem } from "@openai/agents";
import { CreatorMemorySession } from "@/lib/skill-creator/session";

function message(text: string): AgentInputItem {
  return {
    type: "message",
    role: "user",
    content: [{ type: "input_text", text }],
  } as AgentInputItem;
}

describe("CreatorMemorySession", () => {
  it("stores and returns SDK items in insertion order", async () => {
    const session = new CreatorMemorySession("creator-session-test");

    await session.addItems([message("pertama"), message("kedua")]);

    expect(await session.getSessionId()).toBe("creator-session-test");
    expect(await session.getItems()).toHaveLength(2);
    expect(await session.getItems(1)).toEqual([message("kedua")]);
  });

  it("pops the newest item and clears all state", async () => {
    const session = new CreatorMemorySession("creator-session-test");
    await session.addItems([message("pertama"), message("kedua")]);

    expect(await session.popItem()).toEqual(message("kedua"));
    await session.clearSession();
    expect(await session.getItems()).toEqual([]);
  });
});

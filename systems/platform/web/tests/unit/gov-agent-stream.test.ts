import { describe, expect, it } from "vitest";
import { encodeStreamEvent, createEventStream } from "@/lib/gov-agent/stream";
import type { StreamEvent } from "@/lib/gov-agent/contracts";

describe("encodeStreamEvent", () => {
  it("encodes a valid StreamEvent as JSON with trailing newline", () => {
    const event: StreamEvent = {
      version: 1,
      type: "session",
      conversationId: "00000000-0000-4000-8000-000000000001",
      snapshotVersion: 0,
    };
    const encoded = encodeStreamEvent(event);
    const decoded = new TextDecoder().decode(encoded);
    expect(decoded.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(decoded.trim());
    expect(parsed).toEqual({
      version: 1,
      type: "session",
      conversationId: "00000000-0000-4000-8000-000000000001",
      snapshotVersion: 0,
    });
  });

  it("validates the event through streamEventSchema", () => {
    const invalid = {
      version: 1,
      type: "session",
      conversationId: "not-a-uuid",
      snapshotVersion: 0,
    };
    expect(() => encodeStreamEvent(invalid as StreamEvent)).toThrow();
  });

  it("encodes a done event correctly", () => {
    const event: StreamEvent = {
      version: 1,
      type: "done",
      messageId: null,
      finalState: "completed",
      snapshotVersion: 2,
    };
    const encoded = encodeStreamEvent(event);
    const decoded = new TextDecoder().decode(encoded);
    const parsed = JSON.parse(decoded.trim());
    expect(parsed).toEqual({
      version: 1,
      type: "done",
      messageId: null,
      finalState: "completed",
      snapshotVersion: 2,
    });
  });

  it("encodes a token event", () => {
    const event: StreamEvent = {
      version: 1,
      type: "token",
      delta: "Hello",
    };
    const encoded = encodeStreamEvent(event);
    const decoded = new TextDecoder().decode(encoded);
    const parsed = JSON.parse(decoded.trim());
    expect(parsed).toEqual({ version: 1, type: "token", delta: "Hello" });
  });

  it("encodes a state event", () => {
    const event: StreamEvent = {
      version: 1,
      type: "state",
      state: "awaiting_consent",
    };
    const encoded = encodeStreamEvent(event);
    const decoded = new TextDecoder().decode(encoded);
    const parsed = JSON.parse(decoded.trim());
    expect(parsed).toEqual({ version: 1, type: "state", state: "awaiting_consent" });
  });
});

describe("createEventStream", () => {
  async function collectStream(stream: ReadableStream<Uint8Array>): Promise<string[]> {
    const reader = stream.getReader();
    const results: string[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      results.push(new TextDecoder().decode(value));
    }
    return results;
  }

  it("wraps an async iterable of events into a ReadableStream", async () => {
    async function* source() {
      yield { version: 1, type: "state", state: "active" } as StreamEvent;
      yield { version: 1, type: "state", state: "awaiting_consent" } as StreamEvent;
      yield {
        version: 1,
        type: "done",
        messageId: null,
        finalState: "completed",
        snapshotVersion: 2,
      } as StreamEvent;
    }

    const stream = createEventStream(source());
    const lines = await collectStream(stream);
    expect(lines).toHaveLength(3);

    const parsed = lines.map((l) => JSON.parse(l.trim()));
    expect(parsed[0].type).toBe("state");
    expect(parsed[0].state).toBe("active");
    expect(parsed[1].state).toBe("awaiting_consent");
    expect(parsed[2].type).toBe("done");
  });

  it("produces an empty stream from an empty source", async () => {
    async function* empty() {}

    const stream = createEventStream(empty());
    const lines = await collectStream(stream);
    expect(lines).toHaveLength(0);
  });

  it("handles cancellation gracefully", async () => {
    async function* source() {
      yield { version: 1, type: "state", state: "active" } as StreamEvent;
      await new Promise(() => {}); // never resolves
    }

    const stream = createEventStream(source());
    const reader = stream.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel();
  });
});

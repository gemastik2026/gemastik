import { describe, expect, it } from "vitest";
import {
  consumeCreatorEventStream,
  encodeCreatorEvent,
} from "@/lib/skill-creator/ndjson";
import type { CreatorEventEnvelope } from "@/lib/skill-creator/contracts";

const operationId = "00000000-0000-4000-8000-0000000000a2";

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

function envelope(overrides: Record<string, unknown> = {}): CreatorEventEnvelope {
  return {
    type: "assistant_message",
    eventId: uuid(),
    sequence: 0,
    operationId,
    createdAt: "2026-08-01T00:00:00.000Z",
    messageId: uuid(),
    content: "Halo",
    ...overrides,
  } as unknown as CreatorEventEnvelope;
}

function line(event: CreatorEventEnvelope) {
  return `${JSON.stringify(event)}\n`;
}

function streamFrom(parts: Array<string | Uint8Array>) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(typeof part === "string" ? new TextEncoder().encode(part) : part);
      }
      controller.close();
    },
  });
}

async function consume(parts: Array<string | Uint8Array>, forOperationId: string = operationId) {
  const events: CreatorEventEnvelope[] = [];
  await consumeCreatorEventStream({
    stream: streamFrom(parts),
    operationId: forOperationId,
    onEvent: (event) => {
      events.push(event);
    },
  });
  return events;
}

describe("Skill Creator NDJSON codec", () => {
  it("encodes one JSON object plus newline per event", () => {
    const event = envelope();
    expect(encodeCreatorEvent(event)).toEqual(new TextEncoder().encode(`${JSON.stringify(event)}\n`));
    expect(new TextDecoder().decode(encodeCreatorEvent(event))).toBe(`${JSON.stringify(event)}\n`);
  });

  it("parses arbitrary chunk boundaries and multiple lines in one chunk", async () => {
    const first = envelope({ sequence: 0 });
    const second = envelope({ sequence: 1 });
    const third: CreatorEventEnvelope = {
      type: "assumption",
      eventId: uuid(),
      sequence: 2,
      operationId,
      createdAt: "2026-08-01T00:00:00.000Z",
      summary: "Asumsi dipertanyakan.",
    } as unknown as CreatorEventEnvelope;
    const encoded = line(first);
    const events = await consume([
      encoded.slice(0, 3),
      encoded.slice(3, 10),
      encoded.slice(10),
      line(second) + line(third),
    ]);
    expect(events).toEqual([first, second, third]);
  });

  it("rejects a line over 256 KiB counted in UTF-8 bytes", async () => {
    const oversized: CreatorEventEnvelope = {
      type: "working_files_changed",
      eventId: uuid(),
      sequence: 0,
      operationId,
      createdAt: "2026-08-01T00:00:00.000Z",
      operations: [{
        id: uuid(),
        kind: "create",
        path: "big.txt",
        text: "x".repeat(256 * 1024),
        mimeType: "text/plain",
      }],
      rootChecksum: "0".repeat(64),
      changedPaths: ["big.txt"],
    } as unknown as CreatorEventEnvelope;
    await expect(consume([line(oversized)])).rejects.toThrow(/256 KiB/);
  });

  it("rejects malformed JSON", async () => {
    await expect(consume(["not json at all\n"])).rejects.toThrow(/JSON/);
  });

  it("rejects invalid envelopes", async () => {
    const bad = envelope({ type: "mystery_event" });
    await expect(consume([line(bad as CreatorEventEnvelope)])).rejects.toThrow(/envelope/);
  });

  it("rejects an unterminated final line", async () => {
    await expect(consume([JSON.stringify(envelope())])).rejects.toThrow(/unterminated/i);
  });

  it("rejects duplicate event IDs", async () => {
    const eventId = uuid();
    const first = envelope({ eventId });
    const second = envelope({ eventId, sequence: 1 });
    await expect(consume([line(first), line(second)])).rejects.toThrow(/event id/i);
  });

  it("rejects sequence regression", async () => {
    const first = envelope({ sequence: 1 });
    const second = envelope({ sequence: 0 });
    await expect(consume([line(first), line(second)])).rejects.toThrow(/sequence/);
  });

  it("rejects an event for another operation", async () => {
    const foreign = envelope({ operationId: "00000000-0000-4000-8000-0000000000f1" });
    await expect(consume([line(foreign)])).rejects.toThrow(/operation/);
  });

  it("never invokes the consumer for a partial line", async () => {
    let invoked = 0;
    await expect(consumeCreatorEventStream({
      stream: streamFrom([JSON.stringify(envelope({ sequence: 0 })).slice(0, -8)]),
      operationId,
      onEvent: () => {
        invoked += 1;
      },
    })).rejects.toThrow();
    expect(invoked).toBe(0);
  });

  it("tolerates a blank line between events", async () => {
    const first = envelope({ sequence: 0 });
    const second = envelope({ sequence: 1 });
    const events = await consume([line(first), "\n", line(second)]);
    expect(events).toEqual([first, second]);
  });
});

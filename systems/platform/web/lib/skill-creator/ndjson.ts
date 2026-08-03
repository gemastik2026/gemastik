import {
  creatorEventEnvelopeSchema,
  type CreatorEventEnvelope,
} from "./contracts";

const MAX_EVENT_LINE_BYTES = 256 * 1024;

export function encodeCreatorEvent(event: CreatorEventEnvelope) {
  return new TextEncoder().encode(`${JSON.stringify(creatorEventEnvelopeSchema.parse(event))}\n`);
}

export async function consumeCreatorEventStream(input: {
  stream: ReadableStream<Uint8Array>;
  operationId: string;
  sessionId?: string;
  onEvent(event: CreatorEventEnvelope): void | Promise<void>;
}): Promise<void> {
  const decoder = new TextDecoder("utf-8", { stream: true } as TextDecoderOptions);
  const reader = input.stream.getReader();
  let buffer = "";
  let bufferBytes = 0;
  let lastSequence = -1;
  const seenEventIds = new Set<string>();

  const processLine = async (line: string): Promise<void> => {
    if (line.trim() === "") return;
    if (new TextEncoder().encode(line).byteLength > MAX_EVENT_LINE_BYTES) {
      throw new Error("Event line exceeds 256 KiB");
    }
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error("Malformed JSON event line");
    }
    const parsed = creatorEventEnvelopeSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error("Invalid creator event envelope");
    }
    if (parsed.data.operationId !== input.operationId) {
      throw new Error("Event belongs to a different operation");
    }
    if (input.sessionId !== undefined && parsed.data.sessionId !== input.sessionId) {
      throw new Error("Event belongs to a different session");
    }
    if (parsed.data.sequence <= lastSequence) {
      throw new Error("Event sequence must be strictly increasing");
    }
    lastSequence = parsed.data.sequence;
    if (seenEventIds.has(parsed.data.eventId)) {
      throw new Error(`Duplicate event ID: ${parsed.data.eventId}`);
    }
    seenEventIds.add(parsed.data.eventId);
    await input.onEvent(parsed.data);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bufferBytes += value.byteLength;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        await processLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        bufferBytes = new TextEncoder().encode(buffer).byteLength;
        newline = buffer.indexOf("\n");
      }
      if (bufferBytes > MAX_EVENT_LINE_BYTES) {
        throw new Error("Event line exceeds 256 KiB");
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      throw new Error("Unterminated final line");
    }
  } finally {
    reader.releaseLock();
  }
}

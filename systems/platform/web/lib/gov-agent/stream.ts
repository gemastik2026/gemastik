import { streamEventSchema, type StreamEvent } from "./contracts";

const encoder = new TextEncoder();

export function encodeStreamEvent(event: StreamEvent): Uint8Array {
  return encoder.encode(`${JSON.stringify(streamEventSchema.parse(event))}\n`);
}

export function createEventStream(source: AsyncIterable<StreamEvent>): ReadableStream<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const result = await iterator.next();
      if (result.done) {
        controller.close();
      } else {
        controller.enqueue(encodeStreamEvent(result.value));
      }
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

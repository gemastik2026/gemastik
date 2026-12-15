import { describe, expect, it, vi } from "vitest";
import { buildRetryPendingTurn, sendTurn } from "@/components/gov-agent/client";
import type { PendingTurn } from "@/lib/gov-agent/errors";

const pending: PendingTurn = {
  expectedVersion: 0,
  idempotencyKey: "00000000-0000-4000-8000-000000000001",
  input: { type: "message", text: "Halo", attachmentIds: [] },
};

describe("sendTurn", () => {
  it("keeps a streamed error visible instead of reloading the conversation", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            '{"version":1,"type":"error","code":"INTERNAL_ERROR","retryable":true}\n' +
              '{"version":1,"type":"done","messageId":null,"finalState":"failed","snapshotVersion":0}\n',
          ),
        );
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));
    const dispatch = vi.fn();

    await expect(sendTurn("00000000-0000-4000-8000-000000000002", pending, dispatch)).resolves.toBe(
      "failed",
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "error",
      code: "INTERNAL_ERROR",
      retryable: true,
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "done",
      messageId: null,
      snapshotVersion: 0,
      finalState: "failed",
    });

    vi.unstubAllGlobals();
  });

  it("rotates only safe Ollama retries to the current conversation version", () => {
    const retry = buildRetryPendingTurn(pending, "OLLAMA_UNAVAILABLE", 4);

    expect(retry).toMatchObject({
      expectedVersion: 4,
      input: pending.input,
    });
    expect(retry.idempotencyKey).not.toBe(pending.idempotencyKey);

    expect(buildRetryPendingTurn(pending, "NETWORK_ERROR", 4)).toBe(pending);
    expect(buildRetryPendingTurn(pending, "MUTATION_UNKNOWN", 4)).toBe(pending);
  });
});

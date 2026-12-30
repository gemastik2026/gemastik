import { describe, expect, it, vi } from "vitest";
import { sendTurn } from "@/components/gov-agent/client";
import type { PendingTurn } from "@/lib/gov-agent/errors";

const pending: PendingTurn = {
  expectedVersion: 0,
  idempotencyKey: "00000000-0000-4000-8000-000000000001",
  input: { type: "message", text: "Halo", attachmentIds: [] },
};

describe("sendTurn stream termination", () => {
  it("marks an EOF without a terminal done event as interrupted", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            '{"version":1,"type":"session","conversationId":"00000000-0000-4000-8000-000000000002","snapshotVersion":0}\n' +
              '{"version":1,"type":"token","delta":"Sebagian"}\n',
          ),
        );
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));
    const dispatch = vi.fn();
    await expect(sendTurn("00000000-0000-4000-8000-000000000002", pending, dispatch)).resolves.toBe(
      "interrupted",
    );
    expect(dispatch).toHaveBeenCalledWith({ type: "token", delta: "Sebagian" });
    expect(dispatch).toHaveBeenCalledWith({ type: "stream_interrupted", code: "STREAM_ERROR" });
    vi.unstubAllGlobals();
  });

  it("marks a user abort as stopped instead of failed", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new DOMException("Aborted", "AbortError"))),
    );
    const dispatch = vi.fn();
    controller.abort();
    await expect(
      sendTurn("00000000-0000-4000-8000-000000000002", pending, dispatch, controller.signal),
    ).resolves.toBe("stopped");
    expect(dispatch).toHaveBeenCalledWith({ type: "stream_stopped" });
    vi.unstubAllGlobals();
  });
});

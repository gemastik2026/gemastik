import { afterEach, describe, expect, it, vi } from "vitest";
import { finalizeUpload, waitUntilContextSettled } from "@/components/gov-agent/attachment-client";

const readyStatus = {
  transportState: "ready",
  contextState: "ready",
  failureCode: null,
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("attachment client context polling", () => {
  it("waits through pending context until it is ready", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            transportState: "ready",
            contextState: "pending",
            failureCode: null,
          }),
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(readyStatus)));
    vi.stubGlobal("fetch", fetchMock);

    const promise = waitUntilContextSettled("conv-1", "att-1");
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(promise).resolves.toEqual(readyStatus);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns the transport-ready status from finalize without waiting for parser completion", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            transportState: "ready",
            contextState: "pending",
            failureCode: null,
          }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(finalizeUpload("conv-1", "att-1", "key-1")).resolves.toMatchObject({
      transportState: "ready",
      contextState: "pending",
    });
  });
});

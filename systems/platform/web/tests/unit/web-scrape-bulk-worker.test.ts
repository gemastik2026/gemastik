import { describe, expect, it, vi } from "vitest";
import { processBulkItem, type BulkItemPorts } from "@/lib/web-scraping/bulk-worker";

const REVISION_ID = "00000000-0000-4000-8000-000000000001";
const INSTITUTION_ID = "00000000-0000-4000-8000-000000000002";

function bulkPorts(): BulkItemPorts & { _mocks: Record<string, ReturnType<typeof vi.fn>> } {
  const mocks: Record<string, ReturnType<typeof vi.fn>> = {};
  const f = <T extends (...args: unknown[]) => unknown>(key: string): T => {
    const mock = vi.fn<T>();
    mocks[key] = mock;
    return mock as T;
  };
  return {
    _mocks: mocks,
    transitionRevision: f("transitionRevision"),
    updateBulkItemState: f("updateBulkItemState"),
    updateBulkProgress: f("updateBulkProgress"),
  } as unknown as BulkItemPorts & { _mocks: Record<string, ReturnType<typeof vi.fn>> };
}

describe("processBulkItem", () => {
  it.each(["keep", "discard", "reprocess"] as const)(
    "transitions ready_for_review to appropriate state for %s",
    async (action) => {
      const ports = bulkPorts();
      ports.transitionRevision = vi.fn().mockResolvedValue(undefined);
      ports.updateBulkItemState = vi.fn().mockResolvedValue(undefined);
      ports.updateBulkProgress = vi.fn().mockResolvedValue(undefined);

      await processBulkItem({
        operationId: "op-1",
        itemId: "item-1",
        revisionId: REVISION_ID,
        institutionId: INSTITUTION_ID,
        action,
      }, ports, new AbortController().signal);

      const expectedState = action === "keep" ? "kept"
        : action === "discard" ? "discarded"
        : "processing";

      expect(ports.transitionRevision).toHaveBeenCalledWith(
        expect.objectContaining({
          revisionId: REVISION_ID,
          expectedState: "ready_for_review",
          nextState: expectedState,
        }),
      );
      expect(ports.updateBulkItemState).toHaveBeenCalledWith(
        expect.objectContaining({ itemId: "item-1", state: "succeeded" }),
      );
      expect(ports.updateBulkProgress).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: "op-1" }),
      );
    },
  );

  it("transitions failed to retrying for retry action", async () => {
    const ports = bulkPorts();
    ports.transitionRevision = vi.fn().mockResolvedValue(undefined);
    ports.updateBulkItemState = vi.fn().mockResolvedValue(undefined);
    ports.updateBulkProgress = vi.fn().mockResolvedValue(undefined);

    await processBulkItem({
      operationId: "op-1",
      itemId: "item-1",
      revisionId: REVISION_ID,
      institutionId: INSTITUTION_ID,
      action: "retry",
    }, ports, new AbortController().signal);

    expect(ports.transitionRevision).toHaveBeenCalledWith(
      expect.objectContaining({
        revisionId: REVISION_ID,
        expectedState: "failed",
        nextState: "retrying",
      }),
    );
  });

  it("marks item failed when transition errors", async () => {
    const ports = bulkPorts();
    ports.transitionRevision = vi.fn().mockRejectedValue(new Error("WEB_SCRAPE_TRANSITION_INVALID"));
    ports.updateBulkItemState = vi.fn().mockResolvedValue(undefined);
    ports.updateBulkProgress = vi.fn().mockResolvedValue(undefined);

    await processBulkItem({
      operationId: "op-1",
      itemId: "item-1",
      revisionId: REVISION_ID,
      institutionId: INSTITUTION_ID,
      action: "keep",
    }, ports, new AbortController().signal);

    expect(ports.updateBulkItemState).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: "item-1", state: "failed" }),
    );
    expect(ports.updateBulkProgress).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: "op-1", failed: true }),
    );
  });
});

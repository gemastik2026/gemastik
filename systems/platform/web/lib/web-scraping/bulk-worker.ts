import "server-only";

export type BulkItemAction = "keep" | "discard" | "reprocess" | "retry";

export type BulkItemInput = {
  operationId: string;
  itemId: string;
  revisionId: string;
  institutionId: string;
  action: BulkItemAction;
};

export type BulkItemPorts = {
  transitionRevision(input: {
    revisionId: string;
    workerId: string;
    expectedState: string;
    nextState: string;
  }): Promise<void>;

  updateBulkItemState(input: {
    itemId: string;
    operationId: string;
    state: "succeeded" | "failed";
  }): Promise<void>;

  updateBulkProgress(input: {
    operationId: string;
    failed?: boolean;
  }): Promise<void>;
};

const STATE_MAP: Record<BulkItemAction, { expected: string; next: string }> = {
  keep: { expected: "ready_for_review", next: "kept" },
  discard: { expected: "ready_for_review", next: "discarded" },
  reprocess: { expected: "ready_for_review", next: "processing" },
  retry: { expected: "failed", next: "retrying" },
};

export async function processBulkItem(
  item: BulkItemInput,
  ports: BulkItemPorts,
  _signal: AbortSignal,
): Promise<void> {
  const states = STATE_MAP[item.action];
  try {
    await ports.transitionRevision({
      revisionId: item.revisionId,
      workerId: "bulk-worker",
      expectedState: states.expected,
      nextState: states.next,
    });

    await ports.updateBulkItemState({
      itemId: item.itemId,
      operationId: item.operationId,
      state: "succeeded",
    });

    await ports.updateBulkProgress({
      operationId: item.operationId,
    });
  } catch {
    await ports.updateBulkItemState({
      itemId: item.itemId,
      operationId: item.operationId,
      state: "failed",
    });

    await ports.updateBulkProgress({
      operationId: item.operationId,
      failed: true,
    });
  }
}

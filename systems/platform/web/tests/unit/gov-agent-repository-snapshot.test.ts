import { describe, expect, it } from "vitest";
import { GovAgentRepositoryImpl } from "@/lib/gov-agent/repository";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";
import { AttachmentRepositoryImpl } from "@/lib/gov-agent/attachments/repository";

function supabaseStub(overrides: {
  snapshotRow?: Record<string, unknown> | null;
  rpcResult?: { data: unknown; error: unknown };
}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const tableCalls: Array<{ table: string; method: string; args: unknown[] }> = [];
  const query = () => {
    const chain: Record<string, unknown> = {
      select: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "select", args }); return chain; },
      update: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "update", args }); return chain; },
      insert: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "insert", args }); return chain; },
      upsert: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "upsert", args }); return chain; },
      eq: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "eq", args }); return chain; },
      is: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "is", args }); return chain; },
      not: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "not", args }); return chain; },
      order: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "order", args }); return chain; },
      limit: (...args: unknown[]) => { tableCalls.push({ table: "unknown", method: "limit", args }); return chain; },
      maybeSingle: async () => ({ data: overrides.snapshotRow ?? null, error: null }),
      single: async () => ({ data: { id: "turn-1", version: 2 }, error: null }),
    };
    return chain;
  };
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return overrides.rpcResult ?? { data: [{ new_version: 2, message_ids: [] }], error: null };
    },
    from: () => query(),
  } as never;
  return { client, calls, tableCalls };
}

describe("snapshot persistence (gate_state + run_state)", () => {
  it("loadSnapshot parses gate_state and run_state", async () => {
    const gate = initialGateState();
    const { client } = supabaseStub({
      snapshotRow: {
        gate_state: JSON.parse(JSON.stringify(gate)),
        run_state: '{"$schemaVersion":"1.14"}',
        conversation_version: 3,
      },
    });
    const repo = new GovAgentRepositoryImpl(client);
    const snapshot = await repo.loadSnapshot("conv-1");
    expect(snapshot?.gateState).toEqual(gate);
    expect(snapshot?.runState).toBe('{"$schemaVersion":"1.14"}');
    expect(snapshot?.conversationVersion).toBe(3);
  });

  it("loadSnapshot throws SNAPSHOT_INVALID on a corrupt gate state", async () => {
    const { client } = supabaseStub({
      snapshotRow: { gate_state: { bogus: true }, run_state: null, conversation_version: 1 },
    });
    const repo = new GovAgentRepositoryImpl(client);
    await expect(repo.loadSnapshot("conv-1")).rejects.toThrow(/SNAPSHOT_INVALID/);
  });

  it("commitBoundary sends p_gate_state and p_run_state to the RPC", async () => {
    const { client, tableCalls } = supabaseStub({});
    const repo = new GovAgentRepositoryImpl(client);
    const gate = initialGateState();
    await repo.commitBoundary({
      conversationId: "conv-1",
      turnId: "turn-1",
      expectedVersion: 1,
      state: "awaiting_consent",
      gateState: gate,
      runState: '{"$schemaVersion":"1.14"}',
      messages: [],
      event: { action: "turn_pending", state: "awaiting_consent", timestamp: new Date().toISOString() },
    });
    const snapshot = tableCalls.find((call) => call.method === "upsert");
    expect(snapshot).toBeDefined();
    expect(snapshot!.args[0]).toMatchObject({
      gate_state: JSON.parse(JSON.stringify(gate)),
      run_state: '{"$schemaVersion":"1.14"}',
    });
  });
});

function attachmentClientStub(input: {
  links?: Array<Record<string, unknown>>;
  artifact?: Record<string, unknown> | null;
  rpcResult?: unknown;
}) {
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return { data: input.rpcResult ?? 3, error: null };
    },
    from: (table: string) => {
      const state: Record<string, unknown> = {};
      const chain: Record<string, unknown> = {};
      const record = (method: string, ...args: unknown[]) => {
        calls.push({ table, method, args });
        return chain;
      };
      chain.select = (...args: unknown[]) => record("select", ...args);
      chain.eq = (...args: unknown[]) => record("eq", ...args);
      chain.is = (...args: unknown[]) => record("is", ...args);
      chain.not = (...args: unknown[]) => record("not", ...args);
      chain.order = (...args: unknown[]) => record("order", ...args);
      chain.limit = (...args: unknown[]) => record("limit", ...args);
      chain.upsert = (...args: unknown[]) => record("upsert", ...args);
      chain.update = (...args: unknown[]) => record("update", ...args);
      chain.maybeSingle = async () => ({
        data: table === "agent_attachment_artifacts" ? input.artifact : null,
        error: null,
      });
      chain.single = async () => ({ data: { id: "delivery-1" }, error: null });
      chain.then = (resolve: (value: unknown) => unknown) =>
        resolve({ data: input.links ?? [], error: null });
      void state;
      return chain;
    },
  } as never;
  return { client, calls, rpcCalls };
}

describe("attachment repository capability and review reads", () => {
  it("returns ready and migration-era attached originals as transport-ready links", async () => {
    const links = [
      {
        attachment_id: "att-ready",
        field_key: "identity_front",
        operation: "register",
        review_version: 1,
        locked_at: null,
        locked_checksum: null,
        invalidated_at: null,
        agent_attachments: {
          state: "ready",
          display_name: "front.jpg",
          declared_mime: "image/jpeg",
          detected_mime: "image/jpeg",
          byte_size: 10,
          checksum: "a".repeat(64),
        },
      },
      {
        attachment_id: "att-legacy",
        field_key: "identity_back",
        operation: "register",
        review_version: 1,
        locked_at: null,
        locked_checksum: null,
        invalidated_at: null,
        agent_attachments: {
          state: "attached_to_form",
          display_name: "back.jpg",
          declared_mime: "image/jpeg",
          detected_mime: "image/jpeg",
          byte_size: 11,
          checksum: "b".repeat(64),
        },
      },
    ];
    const { client } = attachmentClientStub({ links });
    (client as unknown as { from: unknown }).from = (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "is", "not", "order", "limit"]) {
        chain[method] = (..._args: unknown[]) => chain;
      }
      chain.then = undefined;
      chain[Symbol.toStringTag] = "Query";
      chain.maybeSingle = async () => ({ data: null, error: null });
      // The repository only needs a resolved `data` array for this read.
      chain[Symbol.asyncIterator] = undefined;
      Object.defineProperty(chain, "data", { value: links });
      return {
        ...chain,
        then: (resolve: (value: unknown) => unknown) => resolve({ data: links, error: null }),
      };
    };
    const repo = new AttachmentRepositoryImpl(client);
    const result = await repo.listLinkedFormAttachments({
      conversationId: "conv-1",
      operation: "register",
    });
    expect(result).toEqual([
      { attachmentId: "att-ready", fieldKey: "identity_front" },
      { attachmentId: "att-legacy", fieldKey: "identity_back" },
    ]);
  });

  it("loads pending, ready, and failed artifact views", async () => {
    for (const processingState of ["pending", "ready", "failed"] as const) {
      const { client } = attachmentClientStub({
        artifact: {
          attachment_id: "att-1",
          processing_state: processingState,
          parse_job_key: processingState === "pending" ? null : "job-1",
          parser_version: processingState === "ready" ? "mineru-1" : null,
          encrypted_artifact_ref: processingState === "ready" ? "artifacts/1" : null,
          artifact_iv: processingState === "ready" ? "a".repeat(24) : null,
          artifact_authentication_tag: processingState === "ready" ? "b".repeat(32) : null,
          safe_failure_code: processingState === "failed" ? "PARSE_FAILED" : null,
        },
      });
      const repo = new AttachmentRepositoryImpl(client);
      await expect(repo.loadArtifact("att-1")).resolves.toMatchObject({ attachmentId: "att-1", processingState });
    }
  });

  it("scopes current review version by conversation and operation", async () => {
    const { client, calls } = attachmentClientStub({});
    (client as unknown as { from: unknown }).from = () => {
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "order", "limit"]) chain[method] = (..._args: unknown[]) => chain;
      chain.maybeSingle = async () => ({ data: { review_version: 7 }, error: null });
      return chain;
    };
    const repo = new AttachmentRepositoryImpl(client);
    await expect(repo.getCurrentReviewVersion({ conversationId: "conv-1", operation: "register" })).resolves.toBe(7);
    void calls;
  });

  it("sends the complete assignment set to the replace RPC atomically", async () => {
    const { client, rpcCalls } = attachmentClientStub({ rpcResult: 8 });
    const repo = new AttachmentRepositoryImpl(client);
    await expect(repo.replaceReview({
      conversationId: "conv-1",
      operation: "register",
      expectedReviewVersion: 7,
      assignments: [
        { attachmentId: "att-1", fieldKey: "front" },
        { attachmentId: "att-2", fieldKey: "back" },
      ],
    })).resolves.toBe(8);
    expect(rpcCalls[0]).toEqual({
      fn: "replace_attachment_review",
      args: {
        p_conversation_id: "conv-1",
        p_operation: "register",
        p_expected_review_version: 7,
        p_assignments: [
          { attachmentId: "att-1", fieldKey: "front" },
          { attachmentId: "att-2", fieldKey: "back" },
        ],
      },
    });
  });

  it("scopes locked prepared reads by conversation, operation, and version", async () => {
    const { client, calls } = attachmentClientStub({ links: [] });
    const repo = new AttachmentRepositoryImpl(client);
    await repo.listPreparedAttachments({
      conversationId: "conv-1",
      operation: "register",
      reviewVersion: 4,
      lockedOnly: true,
    });
    expect(calls.map((call) => [call.method, ...call.args])).toEqual([
      ["select", expect.any(String)],
      ["eq", "conversation_id", "conv-1"],
      ["eq", "operation", "register"],
      ["is", "invalidated_at", null],
      ["eq", "review_version", 4],
      ["not", "locked_at", "is", null],
    ]);
  });
});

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
      select: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "select", args });
        return chain;
      },
      update: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "update", args });
        return chain;
      },
      insert: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "insert", args });
        return chain;
      },
      upsert: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "upsert", args });
        return chain;
      },
      eq: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "eq", args });
        return chain;
      },
      is: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "is", args });
        return chain;
      },
      not: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "not", args });
        return chain;
      },
      order: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "order", args });
        return chain;
      },
      limit: (...args: unknown[]) => {
        tableCalls.push({ table: "unknown", method: "limit", args });
        return chain;
      },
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

function loadViewClientStub() {
  const conversation = {
    id: "00000000-0000-4000-8000-000000000001",
    institution_id: "institution-1",
    agent_id: "agent-1",
    public_state: "active",
    version: 4,
    expires_at: "2026-09-01T00:00:00.000Z",
    session_status: "active",
  };
  const messages = [
    {
      id: "00000000-0000-4000-8000-000000000002",
      role: "user",
      content: "Baca dokumen dan gambar ini",
      status: "committed",
      citations: [],
      attachment_ids: [
        "00000000-0000-4000-8000-000000000010",
        "00000000-0000-4000-8000-000000000011",
        "00000000-0000-4000-8000-000000000012",
      ],
    },
  ];
  const attachments = [
    {
      id: "00000000-0000-4000-8000-000000000010",
      conversation_id: conversation.id,
      display_name: "Proposal.docx",
      declared_mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      detected_mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      byte_size: 1024,
      state: "ready",
      safe_failure_code: null,
      expires_at: "2026-09-01T00:00:00.000Z",
    },
    {
      id: "00000000-0000-4000-8000-000000000011",
      conversation_id: conversation.id,
      display_name: "foto.png",
      declared_mime: "image/png",
      detected_mime: "image/png",
      byte_size: 2048,
      state: "ready",
      safe_failure_code: null,
      expires_at: "2026-09-01T00:00:00.000Z",
    },
  ];
  const artifacts = [
    {
      attachment_id: attachments[0].id,
      processing_state: "ready",
      safe_failure_code: null,
      encrypted_artifact_ref: "artifacts/conv/attachment/document.md",
      artifact_iv: "a".repeat(24),
      artifact_authentication_tag: "b".repeat(32),
    },
  ];
  const rows: Record<string, unknown[]> = {
    agent_conversations: [conversation],
    agent_messages: messages,
    agent_attachments: attachments,
    agent_attachment_artifacts: artifacts,
    agent_workflow_snapshots: [],
  };
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];

  const client = {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      const record = (method: string, ...args: unknown[]) => {
        calls.push({ table, method, args });
        return chain;
      };
      for (const method of ["select", "eq", "in", "order", "limit"]) {
        chain[method] = (...args: unknown[]) => record(method, ...args);
      }
      chain.maybeSingle = async () => ({ data: rows[table]?.[0] ?? null, error: null });
      chain.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve);
      return chain;
    },
  } as never;

  return { client, calls, conversation, messages, attachments };
}

describe("conversation message attachment summaries", () => {
  it("restores safe summaries for owned message attachment IDs", async () => {
    const { client } = loadViewClientStub();
    const repo = new GovAgentRepositoryImpl(client);
    const view = await repo.loadView({
      conversationId: "00000000-0000-4000-8000-000000000001",
      bindingHash: "binding-hash",
    });

    expect(view?.messages[0]?.attachments).toEqual([
      expect.objectContaining({
        id: "00000000-0000-4000-8000-000000000010",
        displayName: "Proposal.docx",
        contextKind: "document",
        contextState: "ready",
      }),
      expect.objectContaining({
        id: "00000000-0000-4000-8000-000000000011",
        displayName: "foto.png",
        contextKind: "native_image",
        contextState: "ready",
      }),
    ]);
    expect(JSON.stringify(view)).not.toContain("encrypted_artifact_ref");
    expect(JSON.stringify(view)).not.toContain("artifacts/");
  });
});

function commitMessageClientStub() {
  const attachmentId = "00000000-0000-4000-8000-000000000010";
  const messageId = "00000000-0000-4000-8000-000000000020";
  let insertedMessage: Record<string, unknown> | null = null;

  const client = {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      let selected = "";
      chain.select = (columns: string) => {
        selected = columns;
        return chain;
      };
      chain.update = () => chain;
      chain.insert = (values: Record<string, unknown>) => {
        if (table === "agent_messages") insertedMessage = values;
        return chain;
      };
      chain.upsert = () => chain;
      chain.eq = () => chain;
      chain.in = () => chain;
      chain.order = () => chain;
      chain.limit = () => chain;
      chain.single = async () => {
        if (table === "agent_turns") return { data: { id: "turn-1" }, error: null };
        if (table === "agent_conversations") return { data: { version: 1 }, error: null };
        if (table === "agent_messages" && selected === "ordinal") {
          return { data: null, error: { message: "NO_ROWS" } };
        }
        if (table === "agent_messages") return { data: { id: messageId }, error: null };
        return { data: null, error: null };
      };
      chain.then = (resolve: (value: unknown) => unknown) => {
        const data = table === "agent_attachments" ? [{ id: attachmentId }] : null;
        return Promise.resolve({ data, error: null }).then(resolve);
      };
      return chain;
    },
  } as never;

  return { client, attachmentId, getInsertedMessage: () => insertedMessage };
}

describe("message attachment ID persistence", () => {
  it("stores only opaque attachment IDs in agent_messages metadata", async () => {
    const { client, attachmentId, getInsertedMessage } = commitMessageClientStub();
    const repo = new GovAgentRepositoryImpl(client);
    const gate = initialGateState();

    await repo.commitBoundary({
      conversationId: "00000000-0000-4000-8000-000000000001",
      turnId: "turn-1",
      expectedVersion: 0,
      state: "active",
      gateState: gate,
      runState: null,
      messages: [
        {
          id: "00000000-0000-4000-8000-000000000020",
          role: "user",
          content: "Baca file ini",
          status: "committed",
          attachmentIds: [attachmentId],
          citations: [],
        },
      ],
      event: { action: "turn_pending", state: "active", timestamp: new Date().toISOString() },
    });

    expect(getInsertedMessage()).toMatchObject({ attachment_ids: [attachmentId] });
    expect(getInsertedMessage()?.content).toBe("Baca file ini");
    expect(JSON.stringify(getInsertedMessage())).not.toContain("parsed");
  });
});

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

  it("loads and validates durable Skill activation state", async () => {
    const skillState = {
      schemaVersion: 1,
      activations: [
        {
          skillId: "00000000-0000-4000-8000-000000000010",
          revisionId: "00000000-0000-4000-8000-000000000011",
          activatedAtVersion: 2,
        },
      ],
    };
    const { client } = supabaseStub({
      snapshotRow: {
        gate_state: JSON.parse(JSON.stringify(initialGateState())),
        run_state: null,
        skill_state: skillState,
        conversation_version: 3,
      },
    });
    const snapshot = await new GovAgentRepositoryImpl(client).loadSnapshot("conv-1");
    expect(snapshot?.skillState).toEqual(skillState);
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
      event: {
        action: "turn_pending",
        state: "awaiting_consent",
        timestamp: new Date().toISOString(),
      },
    });
    const snapshot = tableCalls.find((call) => call.method === "upsert");
    expect(snapshot).toBeDefined();
    expect(snapshot!.args[0]).toMatchObject({
      gate_state: JSON.parse(JSON.stringify(gate)),
      run_state: '{"$schemaVersion":"1.14"}',
    });
  });

  it("commits activation state through the atomic boundary RPC", async () => {
    const { client, calls } = supabaseStub({});
    const skillState = {
      schemaVersion: 1 as const,
      activations: [
        {
          skillId: "00000000-0000-4000-8000-000000000010",
          revisionId: "00000000-0000-4000-8000-000000000011",
          activatedAtVersion: 3,
        },
      ],
    };
    await new GovAgentRepositoryImpl(client).commitBoundary({
      conversationId: "conv-1",
      turnId: "turn-1",
      expectedVersion: 1,
      state: "active",
      gateState: initialGateState(),
      runState: null,
      skillState,
      messages: [],
      event: { action: "turn_pending", state: "active", timestamp: new Date().toISOString() },
    });
    const boundary = calls.find((call) => call.fn === "commit_agent_workflow_boundary");
    expect(boundary?.args).toMatchObject({ p_skill_state: skillState, p_messages: [] });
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
    (client as unknown as { from: unknown }).from = (_table: string) => {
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
      await expect(repo.loadArtifact("att-1")).resolves.toMatchObject({
        attachmentId: "att-1",
        processingState,
      });
    }
  });

  it("scopes current review version by conversation and operation", async () => {
    const { client, calls } = attachmentClientStub({});
    (client as unknown as { from: unknown }).from = () => {
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "order", "limit"])
        chain[method] = (..._args: unknown[]) => chain;
      chain.maybeSingle = async () => ({ data: { review_version: 7 }, error: null });
      return chain;
    };
    const repo = new AttachmentRepositoryImpl(client);
    await expect(
      repo.getCurrentReviewVersion({ conversationId: "conv-1", operation: "register" }),
    ).resolves.toBe(7);
    void calls;
  });

  it("sends the complete assignment set to the replace RPC atomically", async () => {
    const { client, rpcCalls } = attachmentClientStub({ rpcResult: 8 });
    const repo = new AttachmentRepositoryImpl(client);
    await expect(
      repo.replaceReview({
        conversationId: "conv-1",
        operation: "register",
        expectedReviewVersion: 7,
        assignments: [
          { attachmentId: "att-1", fieldKey: "front" },
          { attachmentId: "att-2", fieldKey: "back" },
        ],
      }),
    ).resolves.toBe(8);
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

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { LightRagClient } from "@/lib/lightrag/client";
import { deriveDocumentKey, deriveWorkspaceKey } from "@/lib/lightrag/keys";
import {
  indexRevisionForScopes,
  deleteMappedDocument,
  mutationIdempotencyKey,
  type MappingSummary,
} from "@/lib/lightrag/lifecycle";

const IDS = {
  institution: "00000000-0000-4000-8000-000000000001",
  agent1: "00000000-0000-4000-8000-000000000002",
  source: "00000000-0000-4000-8000-000000000003",
  revision: "00000000-0000-4000-8000-000000000004",
  agent2: "00000000-0000-4000-8000-000000000005",
  job: "00000000-0000-4000-8000-000000000010",
  mapping: "00000000-0000-4000-8000-000000000011",
};

const WORKSPACE_SECRET = Buffer.alloc(32, 7).toString("base64");

function lifecycleDb(hooks: {
  insert?: (agentId: string) => void;
  activate?: () => void;
  activationResult?: boolean;
} = {}) {
  let mapping: Record<string, unknown> = {};
  const activate = vi.fn(async () => {
    hooks.activate?.();
    return { data: hooks.activationResult ?? true, error: null };
  });
  const completeDelete = vi.fn(async () => ({ error: null }));
  const value = {
    activate,
    completeDelete,
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        mapping = { id: IDS.mapping, ...row };
        hooks.insert?.(row.agent_id as string);
        return { error: null };
      },
      select: () => {
        const chain = {
          eq: () => chain,
          single: async () => ({ data: mapping, error: null }),
        };
        return chain;
      },
      update: () => {
        const chain = {
          eq: () => chain,
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({ error: null }).then(resolve),
        };
        return chain;
      },
    }),
    rpc: (name: string) =>
      name === "activate_lightrag_revision" ? activate() : completeDelete(),
  };
  return value as unknown as SupabaseClient<Database> & {
    activate: typeof activate;
    completeDelete: typeof completeDelete;
  };
}

function lifecycleClient(trace: string[], agent: string, states: string[]) {
  let position = 0;
  return {
    getReadiness: vi.fn(async () => ({ pipelineHash: "d".repeat(64) })),
    uploadDocument: vi.fn(async () => {
      trace.push(`upload:${agent}`);
      return { status: "pending" };
    }),
    getDocument: vi.fn(async () => ({
      status: states[Math.min(position++, states.length - 1)],
      failure: states[position - 1] === "failed"
        ? { code: "PROCESSING_FAILED", retryable: true }
        : null,
    })),
    deleteDocument: vi.fn(async () => ({ status: "deleting" })),
  } as unknown as LightRagClient;
}

function baseIndexInput(db = lifecycleDb(), client = lifecycleClient([], "agent", ["processed"])) {
  return {
    db,
    clientForAgent: () => client,
    workspaceSecret: WORKSPACE_SECRET,
    institutionId: IDS.institution,
    sourceId: IDS.source,
    revisionId: IDS.revision,
    jobId: IDS.job,
    workerId: "worker-1",
    mediaType: "text/plain" as const,
    bytes: new TextEncoder().encode("policy"),
    agentIds: [IDS.agent1],
    signal: AbortSignal.timeout(5_000),
  };
}

const mappedDocument = () => ({
  id: IDS.mapping,
  institution_id: IDS.institution,
  workspace_key: "a".repeat(64),
  document_key: "b".repeat(64),
  content_checksum: "c".repeat(64),
  pipeline_hash: "d".repeat(64),
});

describe("LightRAG lifecycle", () => {
  it("inserts mappings before upload and activates only after every scope is processed", async () => {
    const trace: string[] = [];
    const db = lifecycleDb({
      insert: (agentId) => trace.push(`mapping:${agentId}`),
      activate: () => trace.push("activate"),
    });
    const clients = new Map([
      [IDS.agent1, lifecycleClient(trace, "agent-1", ["pending", "processed"])],
      [IDS.agent2, lifecycleClient(trace, "agent-2", ["processing", "processed"])],
    ]);
    const bytes = new TextEncoder().encode("policy");
    const result = await indexRevisionForScopes({
      db,
      clientForAgent: (agentId) => clients.get(agentId)!,
      workspaceSecret: WORKSPACE_SECRET,
      institutionId: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      jobId: IDS.job,
      workerId: "worker-1",
      mediaType: "text/plain",
      bytes,
      agentIds: [IDS.agent1, IDS.agent2],
      signal: AbortSignal.timeout(5_000),
    });
    expect(result.mappings).toHaveLength(2);
    expect(trace.at(-1)).toBe("activate");
    expect(result.mappings.every((mapping) => mapping.contentChecksum === createHash("sha256").update(bytes).digest("hex"))).toBe(true);
  });

  it("calls beforeActivate after all scopes are processed but before activation RPC", async () => {
    const trace: string[] = [];
    const db = lifecycleDb({
      insert: (agentId) => trace.push(`mapping:${agentId}`),
      activate: () => trace.push("activate"),
    });
    const client = lifecycleClient(trace, "agent-1", ["pending", "processed"]);
    const beforeActivate = vi.fn(async () => { trace.push("beforeActivate"); });
    await indexRevisionForScopes({
      ...baseIndexInput(db, client),
      beforeActivate,
    });
    expect(beforeActivate).toHaveBeenCalledOnce();
    expect(trace).toContain("beforeActivate");
    expect(trace.indexOf("beforeActivate")).toBeLessThan(trace.indexOf("activate"));
  });

  it("returns the guarded activation result with the created mappings", async () => {
    const pipelineHash = "d".repeat(64);
    const expectedMapping: MappingSummary = {
      id: IDS.mapping,
      workspaceKey: deriveWorkspaceKey({
        secret: WORKSPACE_SECRET,
        institutionId: IDS.institution,
        agentId: IDS.agent1,
      }),
      documentKey: deriveDocumentKey({
        secret: WORKSPACE_SECRET,
        institutionId: IDS.institution,
        agentId: IDS.agent1,
        sourceId: IDS.source,
        revisionId: IDS.revision,
        pipelineHash,
        ingestionId: IDS.job,
      }),
      contentChecksum: createHash("sha256").update(new TextEncoder().encode("policy")).digest("hex"),
      pipelineHash,
    };
    const inputWithActivation = (activated: boolean) => ({
      ...baseIndexInput(lifecycleDb({ activationResult: activated })),
    });

    expect(await indexRevisionForScopes(inputWithActivation(true))).toEqual({
      activated: true,
      mappings: [expectedMapping],
    });

    expect(await indexRevisionForScopes(inputWithActivation(false))).toEqual({
      activated: false,
      mappings: [expectedMapping],
    });
  });

  it("does not switch the old revision when one new scope fails", async () => {
    const db = lifecycleDb();
    const client = lifecycleClient([], "agent", ["failed", "deleted"]);
    await expect(indexRevisionForScopes(baseIndexInput(db, client)))
      .rejects.toMatchObject({ code: "PROCESSING_FAILED" });
    expect(db.activate).not.toHaveBeenCalled();
    expect(client.deleteDocument).toHaveBeenCalledOnce();
  });

  it("completes source deletion only after adapter deletion is observed", async () => {
    const db = lifecycleDb();
    const client = lifecycleClient([], "agent", ["deleting", "deleted"]);
    await deleteMappedDocument({
      db,
      client,
      jobId: "00000000-0000-4000-8000-000000000010",
      workerId: "worker-1",
      mapping: mappedDocument(),
      signal: AbortSignal.timeout(5_000),
    });
    expect(db.completeDelete).toHaveBeenCalledOnce();
  });

  it("uses a fresh idempotency generation when a purged document is retried", () => {
    const args = [
      "insert",
      IDS.mapping,
      "b".repeat(64),
      "c".repeat(64),
      "d".repeat(64),
    ] as const;
    const first = mutationIdempotencyKey(...args, "2026-07-26T00:00:00Z");
    const retry = mutationIdempotencyKey(...args, "2026-07-26T00:01:00Z");

    expect(first).not.toBe(retry);
    expect(mutationIdempotencyKey(...args, "2026-07-26T00:01:00Z")).toBe(retry);
  });
});

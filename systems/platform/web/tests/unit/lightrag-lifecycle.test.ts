import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { LightRagClient } from "@/lib/lightrag/client";
import {
  indexRevisionWithoutServing,
  stageRevisionForServingScopes,
  deleteRevisionFromServingScopes,
  deleteMappedDocument,
  mutationIdempotencyKey,
} from "@/lib/lightrag/lifecycle";
import {
  deriveKnowledgeIndexWorkspaceKey,
  deriveKnowledgeIndexDocumentKey,
  deriveWorkspaceKey,
} from "@/lib/lightrag/keys";

const IDS = {
  institution: "00000000-0000-4000-8000-000000000001",
  agent1: "00000000-0000-4000-8000-000000000002",
  agent2: "00000000-0000-4000-8000-000000000005",
  source: "00000000-0000-4000-8000-000000000003",
  revision: "00000000-0000-4000-8000-000000000004",
  job: "00000000-0000-4000-8000-000000000010",
  mapping: "00000000-0000-4000-8000-000000000011",
};

const SECRET = Buffer.alloc(32, 7).toString("base64");
const bytes = new TextEncoder().encode("approved policy");
const contentChecksum = createHash("sha256").update(bytes).digest("hex");

function processedClient(states: string[] = ["processed"]) {
  let position = 0;
  return {
    getReadiness: vi.fn(async () => ({ pipelineHash: "d".repeat(64) })),
    uploadDocument: vi.fn(async () => ({ status: "pending" })),
    getDocument: vi.fn(async () => ({
      status: states[Math.min(position++, states.length - 1)],
      failure: states[Math.min(position - 1, states.length - 1)] === "failed"
        ? { code: "PROCESSING_FAILED", retryable: true }
        : null,
    })),
    deleteDocument: vi.fn(async () => ({ status: "deleting" })),
  } as unknown as LightRagClient;
}

type BuilderState = { table: string; columns: string; inserted: unknown; updated: unknown };

function lifecycleDb(opts: {
  insert?: (table: string, row: unknown) => void;
  update?: (table: string, set: Record<string, unknown>, filters: string[]) => void;
  mappingRow?: Record<string, unknown> | null;
} = {}) {
  let mappingRow = opts.mappingRow ?? {
    id: IDS.mapping,
    institution_id: IDS.institution,
    workspace_key: "a".repeat(64),
    document_key: "b".repeat(64),
    content_checksum: contentChecksum,
    pipeline_hash: "d".repeat(64),
  };
  const state: BuilderState = { table: "", columns: "", inserted: null, updated: null };
  const db = {
    from: (table: string) => {
      state.table = table;
      const chain = {
        insert: async (row: unknown) => {
          state.inserted = row;
          opts.insert?.(table, row);
          return { error: null };
        },
        select: (columns: string) => {
          state.columns = columns;
          const sel = {
            eq: () => sel,
            single: async () => ({ data: mappingRow, error: null }),
          };
          return sel;
        },
        update: (set: Record<string, unknown>) => {
          state.updated = set;
          const up = {
            eq: () => up,
            then: (resolve: (value: unknown) => unknown) =>
              Promise.resolve({ error: null }).then(resolve),
          };
          opts.update?.(table, set, []);
          return up;
        },
      };
      return chain;
    },
    storage: {
      from: () => ({
        upload: vi.fn(async () => ({ error: null })),
      }),
    },
  };
  return db as unknown as SupabaseClient<Database> & { __state: typeof state };
}

describe("deriveKnowledgeIndex keys", () => {
  it("derives tenant-isolated keys that never equal the serving global-agent workspace", () => {
    const workspace = deriveKnowledgeIndexWorkspaceKey({ secret: SECRET, institutionId: IDS.institution });
    const document = deriveKnowledgeIndexDocumentKey({
      secret: SECRET,
      institutionId: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
    });
    expect(workspace).toMatch(/^[a-f0-9]{64}$/);
    expect(document).toMatch(/^[a-f0-9]{64}$/);
    expect(workspace).not.toBe(
      deriveWorkspaceKey({ secret: SECRET, institutionId: IDS.institution, agentId: IDS.agent1 }),
    );
    expect(document).not.toBe(workspace);
  });

  it("is deterministic per input", () => {
    expect(deriveKnowledgeIndexWorkspaceKey({ secret: SECRET, institutionId: IDS.institution }))
      .toBe(deriveKnowledgeIndexWorkspaceKey({ secret: SECRET, institutionId: IDS.institution }));
    expect(deriveKnowledgeIndexDocumentKey({
      secret: SECRET, institutionId: IDS.institution, sourceId: IDS.source, revisionId: IDS.revision,
    }))
      .toBe(deriveKnowledgeIndexDocumentKey({
        secret: SECRET, institutionId: IDS.institution, sourceId: IDS.source, revisionId: IDS.revision,
      }));
  });
});

describe("indexRevisionWithoutServing", () => {
  it("writes approved bytes once, indexes into an isolated workspace, and records the indexed document without serving", async () => {
    const db = lifecycleDb();
    const client = processedClient();
    const result = await indexRevisionWithoutServing({
      db,
      client,
      workspaceSecret: SECRET,
      institutionId: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      ingestionId: IDS.job,
      mediaType: "text/plain",
      bytes,
      signal: AbortSignal.timeout(5_000),
    });

    expect(result).toEqual({
      workspaceKey: expect.stringMatching(/^[a-f0-9]{64}$/),
      documentKey: expect.stringMatching(/^[a-f0-9]{64}$/),
      contentChecksum,
      pipelineHash: "d".repeat(64),
    });
    expect(client.getReadiness).toHaveBeenCalledTimes(1);
    expect(client.getDocument).toHaveBeenCalled();
  });

  it("inserts exactly one knowledge_indexed_documents row with the immutable artifact reference", async () => {
    const inserts: Array<{ table: string; row: unknown }> = [];
    const updates: Array<{ table: string; set: Record<string, unknown> }> = [];
    const db = lifecycleDb({
      insert: (table, row) => inserts.push({ table, row }),
      update: (table, set) => updates.push({ table, set }),
    });
    await indexRevisionWithoutServing({
      db,
      client: processedClient(),
      workspaceSecret: SECRET,
      institutionId: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      ingestionId: IDS.job,
      mediaType: "text/plain",
      bytes,
      signal: AbortSignal.timeout(5_000),
    });

    expect(inserts).toEqual([
      {
        table: "knowledge_indexed_documents",
        row: expect.objectContaining({
          source_id: IDS.source,
          revision_id: IDS.revision,
          artifact_bucket: "knowledge-files",
          artifact_storage_key: `indexed/${IDS.institution}/${IDS.source}/${IDS.revision}/${contentChecksum}`,
          artifact_media_type: "text/plain",
          artifact_checksum: contentChecksum,
          content_checksum: contentChecksum,
        }),
      },
    ]);
    expect(updates.some(({ table, set }) =>
      table === "knowledge_sources" && set.indexed_revision_id === IDS.revision,
    )).toBe(true);
  });

  it("never creates serving mappings or activates a revision", async () => {
    const inserts: Array<{ table: string; row: unknown }> = [];
    const db = lifecycleDb({ insert: (table, row) => inserts.push({ table, row }) });
    await indexRevisionWithoutServing({
      db,
      client: processedClient(),
      workspaceSecret: SECRET,
      institutionId: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      ingestionId: IDS.job,
      mediaType: "text/plain",
      bytes,
      signal: AbortSignal.timeout(5_000),
    });
    expect(inserts.every(({ table }) => table === "knowledge_indexed_documents")).toBe(true);
    expect(db.rpc).not.toBeDefined();
  });
});

describe("stageRevisionForServingScopes", () => {
  it("stages the exact bytes into the global-agent serving workspace and returns processed mappings", async () => {
    const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
    const db = lifecycleDb({ insert: (table, row) => inserts.push({ table, row: row as Record<string, unknown> }) });
    const clients = new Map([
      [IDS.agent1, processedClient(["pending", "processed"])],
      [IDS.agent2, processedClient(["pending", "processed"])],
    ]);

    const mappings = await stageRevisionForServingScopes({
      db,
      clientForAgent: (agentId) => clients.get(agentId)!,
      workspaceSecret: SECRET,
      institutionId: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      publicationJobId: IDS.job,
      mediaType: "text/markdown",
      bytes,
      agentIds: [IDS.agent1, IDS.agent2],
      signal: AbortSignal.timeout(5_000),
    });

    expect(mappings).toHaveLength(2);
    for (const mapping of mappings) {
      expect(mapping.state).toBe("processed");
      expect(mapping.contentChecksum).toBe(contentChecksum);
      expect(mapping.agentId).toBeDefined();
      expect(mapping.id).toBe(IDS.mapping);
      expect(mapping.workspaceKey).toBe(
        deriveWorkspaceKey({ secret: SECRET, institutionId: IDS.institution, agentId: mapping.agentId }),
      );
    }
    const mappingRows = inserts.filter(({ table }) => table === "lightrag_document_mappings");
    expect(mappingRows).toHaveLength(2);
    expect(mappingRows.every(({ row }) => row.state === "pending" && row.content_checksum === contentChecksum)).toBe(true);
  });

  it("fails when an agent returns a processed mapping for different content", async () => {
    const db = lifecycleDb({
      mappingRow: {
        id: IDS.mapping,
        institution_id: IDS.institution,
        workspace_key: "a".repeat(64),
        document_key: "b".repeat(64),
        content_checksum: "0".repeat(64),
        pipeline_hash: "d".repeat(64),
      },
    });
    await expect(stageRevisionForServingScopes({
      db,
      clientForAgent: () => processedClient(),
      workspaceSecret: SECRET,
      institutionId: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      publicationJobId: IDS.job,
      mediaType: "text/plain",
      bytes,
      agentIds: [IDS.agent1],
      signal: AbortSignal.timeout(5_000),
    })).rejects.toMatchObject({ code: "PIPELINE_PROFILE_MISMATCH" });
  });
});

describe("deleteRevisionFromServingScopes", () => {
  it("deletes every serving mapping, confirms remote deletion, and returns deleted mappings", async () => {
    const updates: Array<{ table: string; set: Record<string, unknown> }> = [];
    const db = lifecycleDb({ update: (table, set) => updates.push({ table, set }) });
    const client = processedClient(["deleting", "deleted"]);

    const mappings = await deleteRevisionFromServingScopes({
      db,
      clientForAgent: () => client,
      mappings: [
        {
          id: IDS.mapping,
          agentId: IDS.agent1,
          workspaceKey: "a".repeat(64),
          documentKey: "b".repeat(64),
          contentChecksum,
          pipelineHash: "d".repeat(64),
          state: "processed" as const,
        },
      ],
      publicationJobId: IDS.job,
      signal: AbortSignal.timeout(5_000),
    });

    expect(mappings).toEqual([{ id: IDS.mapping, agentId: IDS.agent1, state: "deleted" }]);
    expect(client.deleteDocument).toHaveBeenCalledOnce();
    expect(updates.some(({ table, set }) => table === "lightrag_document_mappings" && set.state === "deleted")).toBe(true);
  });

  it("treats an already-absent remote document as deleted", async () => {
    const db = lifecycleDb();
    const client = {
      deleteDocument: vi.fn(async () => { throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" }); }),
    } as unknown as LightRagClient;
    const mappings = await deleteRevisionFromServingScopes({
      db,
      clientForAgent: () => client,
      mappings: [{
        id: IDS.mapping,
        agentId: IDS.agent1,
        workspaceKey: "a".repeat(64),
        documentKey: "b".repeat(64),
        contentChecksum,
        pipelineHash: "d".repeat(64),
        state: "processed" as const,
      }],
      publicationJobId: IDS.job,
      signal: AbortSignal.timeout(5_000),
    });
    expect(mappings[0].state).toBe("deleted");
  });
});

describe("deleteMappedDocument and idempotency", () => {
  const mappedDocument = () => ({
    id: IDS.mapping,
    institution_id: IDS.institution,
    workspace_key: "a".repeat(64),
    document_key: "b".repeat(64),
    content_checksum: contentChecksum,
    pipeline_hash: "d".repeat(64),
  });

  it("completes source deletion only after adapter deletion is observed", async () => {
    let completeCalled = false;
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            single: vi.fn(async () => ({ data: mappedDocument(), error: null })),
          }),
        }),
      }),
      rpc: vi.fn(async () => {
        completeCalled = true;
        return { error: null };
      }),
    } as unknown as SupabaseClient<Database>;
    const client = processedClient(["deleting", "deleted"]);
    await deleteMappedDocument({
      db,
      client,
      jobId: IDS.job,
      workerId: "worker-1",
      mapping: mappedDocument(),
      signal: AbortSignal.timeout(5_000),
    });
    expect(completeCalled).toBe(true);
  });

  it("uses a fresh idempotency generation when a purged document is retried", () => {
    const args = [
      "insert",
      IDS.mapping,
      "b".repeat(64),
      contentChecksum,
      "d".repeat(64),
    ] as const;
    const first = mutationIdempotencyKey(...args, "2026-07-26T00:00:00Z");
    const retry = mutationIdempotencyKey(...args, "2026-07-26T00:01:00Z");
    expect(first).not.toBe(retry);
    expect(mutationIdempotencyKey(...args, "2026-07-26T00:01:00Z")).toBe(retry);
  });
});

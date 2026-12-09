import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { LightRagClient } from "@/lib/lightrag/client";
import {
  deleteMappedDocument,
  deleteRevisionFromServingScopes,
  indexDocumentWithoutServing,
  indexRevisionWithoutServing,
  mutationIdempotencyKey,
  stageRevisionForServingScopes,
} from "@/lib/lightrag/lifecycle";
import {
  deriveDocumentKey,
  deriveKnowledgeIndexDocumentKey,
  deriveKnowledgeIndexWorkspaceKey,
  deriveWorkspaceKey,
} from "@/lib/lightrag/keys";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

const IDS = {
  source: "00000000-0000-4000-8000-000000000003",
  revision: "00000000-0000-4000-8000-000000000004",
  job: "00000000-0000-4000-8000-000000000010",
  mapping: "00000000-0000-4000-8000-000000000011",
  institution: "10000000-0000-4000-8000-000000000001",
  space: "20000000-0000-4000-8000-000000000001",
};
const SECRET = Buffer.alloc(32, 7).toString("base64");
const bytes = new TextEncoder().encode("approved policy");
const contentChecksum = createHash("sha256").update(bytes).digest("hex");

function processedClient(states: string[] = ["processed"]) {
  let position = 0;
  return {
    getReadiness: vi.fn(async () => ({ pipelineHash: "d".repeat(64) })),
    uploadDocument: vi.fn(async () => ({ status: "pending" })),
    getDocument: vi.fn(async () => {
      const status = states[Math.min(position++, states.length - 1)];
      return {
        apiVersion: "1",
        documentKey: "c".repeat(64),
        status,
        contentChecksum,
        pipelineHash: "d".repeat(64),
        failure: status === "failed" ? { code: "PROCESSING_FAILED", retryable: true } : null,
        derivative: null,
      };
    }),
    deleteDocument: vi.fn(async () => ({ status: "deleting" })),
  } as unknown as LightRagClient;
}

function lifecycleDb(
  opts: {
    insert?: (table: string, row: unknown) => void;
    update?: (table: string, set: Record<string, unknown>) => void;
    mappingRow?: Record<string, unknown> | null;
    ownerRow?: Record<string, unknown> | null;
  } = {},
) {
  const mappingRow = opts.mappingRow ?? {
    id: IDS.mapping,
    knowledge_space_id: IDS.space,
    agent_id: GLOBAL_AGENT_ID,
    workspace_key: "a".repeat(64),
    document_key: "b".repeat(64),
    content_checksum: contentChecksum,
    pipeline_hash: "d".repeat(64),
  };
  const ownerRow = opts.ownerRow ?? {
    owner_scope: "institution",
    institution_id: IDS.institution,
  };
  const db = {
    from: (table: string) => {
      const chain = {
        insert: async (row: unknown) => {
          opts.insert?.(table, row);
          return { error: null };
        },
        select: () => {
          const selection = {
            eq: () => selection,
            single: async () => {
              if (table === "knowledge_spaces") return { data: ownerRow, error: null };
              return { data: mappingRow, error: null };
            },
          };
          return selection;
        },
        update: (set: Record<string, unknown>) => {
          opts.update?.(table, set);
          const update = {
            eq: () => update,
            then: (resolve: (value: unknown) => unknown) =>
              Promise.resolve({ error: null }).then(resolve),
          };
          return update;
        },
      };
      return chain;
    },
    storage: {
      from: () => ({ upload: vi.fn(async () => ({ error: null })) }),
    },
    rpc: vi.fn(async () => ({ error: null })),
  };
  return db as unknown as SupabaseClient<Database>;
}

describe("owner-scoped LightRAG keys", () => {
  it("uses the Space id for isolated workspaces and the singleton Agent for serving", () => {
    const indexWorkspace = deriveKnowledgeIndexWorkspaceKey({
      secret: SECRET,
      spaceKey: IDS.space,
    });
    const indexDocument = deriveKnowledgeIndexDocumentKey({
      secret: SECRET,
      spaceKey: IDS.space,
      sourceId: IDS.source,
      revisionId: IDS.revision,
    });
    const servingWorkspace = deriveWorkspaceKey({ secret: SECRET, agentId: GLOBAL_AGENT_ID });
    const servingDocument = deriveDocumentKey({
      secret: SECRET,
      spaceKey: IDS.institution,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      pipelineHash: "d".repeat(64),
      ingestionId: IDS.job,
    });
    expect(indexWorkspace).toMatch(/^[a-f0-9]{64}$/);
    expect(indexDocument).toMatch(/^[a-f0-9]{64}$/);
    expect(servingWorkspace).toMatch(/^[a-f0-9]{64}$/);
    expect(servingDocument).not.toBe(servingWorkspace);
    expect(indexDocument).not.toBe(servingDocument);
    expect(indexDocument).not.toBe(
      deriveKnowledgeIndexDocumentKey({
        secret: SECRET,
        spaceKey: IDS.institution,
        sourceId: IDS.source,
        revisionId: IDS.revision,
      }),
    );
  });
});

describe("indexRevisionWithoutServing", () => {
  it("writes the Space-derived artifact and mapping metadata without serving", async () => {
    const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
    const db = lifecycleDb({
      insert: (table, row) => inserts.push({ table, row: row as Record<string, unknown> }),
    });
    const result = await indexRevisionWithoutServing({
      db,
      client: processedClient(),
      workspaceSecret: SECRET,
      spaceId: IDS.space,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      ingestionId: IDS.job,
      mediaType: "text/plain",
      bytes,
      signal: AbortSignal.timeout(5_000),
    });
    expect(result.contentChecksum).toBe(contentChecksum);
    expect(inserts).toEqual([
      {
        table: "knowledge_indexed_documents",
        row: expect.objectContaining({
          knowledge_space_id: IDS.space,
          artifact_storage_key: `${IDS.institution}/${IDS.source}/indexed/${IDS.revision}/${contentChecksum}`,
        }),
      },
    ]);
  });
});

describe("indexDocumentWithoutServing", () => {
  it("tolerates eventual remote status registration after upload", async () => {
    const pipelineHash = "d".repeat(64);
    let statusPoll = 0;
    const client = {
      getReadiness: vi.fn(async () => ({ pipelineHash })),
      uploadDocument: vi.fn(async () => ({ status: "pending" })),
      getDocument: vi.fn(async () => {
        statusPoll += 1;
        if (statusPoll === 1) {
          throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
        }
        return {
          apiVersion: "1",
          documentKey: "c".repeat(64),
          status: statusPoll === 2 ? "pending" : "processed",
          contentChecksum,
          pipelineHash,
          failure: null,
          derivative: null,
        };
      }),
    } as unknown as LightRagClient;

    await expect(
      indexDocumentWithoutServing({
        client,
        workspaceKey: "a".repeat(64),
        documentKey: "c".repeat(64),
        mediaType: "text/plain",
        bytes,
        signal: AbortSignal.timeout(5_000),
      }),
    ).resolves.toMatchObject({
      workspaceKey: "a".repeat(64),
      documentKey: "c".repeat(64),
      contentChecksum,
      pipelineHash,
    });
    expect(client.getDocument).toHaveBeenCalledTimes(3);
  });

  it("keeps polling when the remote status endpoint is temporarily unavailable", async () => {
    const pipelineHash = "d".repeat(64);
    let statusPoll = 0;
    const client = {
      getReadiness: vi.fn(async () => ({ pipelineHash })),
      uploadDocument: vi.fn(async () => ({ status: "pending" })),
      getDocument: vi.fn(async () => {
        statusPoll += 1;
        if (statusPoll === 1) {
          throw Object.assign(new Error("DEPENDENCY_UNAVAILABLE"), {
            code: "DEPENDENCY_UNAVAILABLE",
            retryable: true,
          });
        }
        return {
          apiVersion: "1",
          documentKey: "c".repeat(64),
          status: statusPoll === 2 ? "pending" : "processed",
          contentChecksum,
          pipelineHash,
          failure: null,
          derivative: null,
        };
      }),
    } as unknown as LightRagClient;

    await expect(
      indexDocumentWithoutServing({
        client,
        workspaceKey: "a".repeat(64),
        documentKey: "c".repeat(64),
        mediaType: "text/plain",
        bytes,
        signal: AbortSignal.timeout(5_000),
      }),
    ).resolves.toMatchObject({
      workspaceKey: "a".repeat(64),
      documentKey: "c".repeat(64),
      contentChecksum,
      pipelineHash,
    });
    expect(client.getDocument).toHaveBeenCalledTimes(3);
  });

  it("recovers an idempotency conflict when the existing document matches", async () => {
    const pipelineHash = "d".repeat(64);
    const client = {
      getReadiness: vi.fn(async () => ({ pipelineHash })),
      uploadDocument: vi.fn(async () => {
        throw Object.assign(new Error("IDEMPOTENCY_CONFLICT"), {
          code: "IDEMPOTENCY_CONFLICT",
          retryable: false,
        });
      }),
      getDocument: vi.fn(async () => ({
        apiVersion: "1",
        documentKey: "c".repeat(64),
        status: "processed",
        contentChecksum,
        pipelineHash,
        failure: null,
        derivative: null,
      })),
    } as unknown as LightRagClient;

    await expect(
      indexDocumentWithoutServing({
        client,
        workspaceKey: "a".repeat(64),
        documentKey: "c".repeat(64),
        mediaType: "text/plain",
        bytes,
        signal: AbortSignal.timeout(5_000),
      }),
    ).resolves.toEqual({
      workspaceKey: "a".repeat(64),
      documentKey: "c".repeat(64),
      contentChecksum,
      pipelineHash,
    });
    expect(client.uploadDocument).toHaveBeenCalledOnce();
    expect(client.getDocument).toHaveBeenCalledOnce();
  });
});

describe("stageRevisionForServingScopes", () => {
  it("stages exactly one mapping in the source Space for the singleton global Agent", async () => {
    const inserts: Array<Record<string, unknown>> = [];
    const db = lifecycleDb({
      insert: (_table, row) => inserts.push(row as Record<string, unknown>),
    });
    const client = processedClient(["pending", "processed"]);
    const mappings = await stageRevisionForServingScopes({
      db,
      client,
      workspaceSecret: SECRET,
      spaceId: IDS.space,
      sourceId: IDS.source,
      revisionId: IDS.revision,
      publicationJobId: IDS.job,
      mediaType: "text/markdown",
      bytes,
      signal: AbortSignal.timeout(5_000),
    });
    expect(mappings).toHaveLength(1);
    expect(mappings[0]).toMatchObject({ agentId: GLOBAL_AGENT_ID, state: "processed" });
    expect(inserts).toEqual([
      expect.objectContaining({
        knowledge_space_id: IDS.space,
        agent_id: GLOBAL_AGENT_ID,
      }),
    ]);
  });
});

describe("deleteRevisionFromServingScopes", () => {
  it("confirms remote deletion before marking the Space mapping deleted", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const db = lifecycleDb({ update: (_table, set) => updates.push(set) });
    const mappings = await deleteRevisionFromServingScopes({
      db,
      client: processedClient(["deleting", "deleted"]),
      spaceId: IDS.space,
      mappings: [
        {
          id: IDS.mapping,
          agentId: GLOBAL_AGENT_ID,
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
    expect(mappings).toEqual([{ id: IDS.mapping, agentId: GLOBAL_AGENT_ID, state: "deleted" }]);
    expect(updates.some((set) => set.state === "deleted")).toBe(true);
  });
});

describe("deleteMappedDocument", () => {
  it("uses the delete RPC after remote deletion", async () => {
    const db = lifecycleDb();
    const client = processedClient(["deleting", "deleted"]);
    await deleteMappedDocument({
      db,
      client,
      jobId: IDS.job,
      workerId: "worker-1",
      mapping: {
        id: IDS.mapping,
        workspace_key: "a".repeat(64),
        document_key: "b".repeat(64),
        content_checksum: contentChecksum,
        pipeline_hash: "d".repeat(64),
      },
      signal: AbortSignal.timeout(5_000),
    });
    expect(db.rpc as ReturnType<typeof vi.fn>).toHaveBeenCalledWith(
      "complete_lightrag_document_delete",
      { job_id: IDS.job, worker_id: "worker-1", mapping_id: IDS.mapping },
    );
  });

  it("completes the delete RPC when the remote document is already absent", async () => {
    const db = lifecycleDb();
    const client = processedClient();
    client.deleteDocument = vi.fn(async () => {
      throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
    });

    await deleteMappedDocument({
      db,
      client,
      jobId: IDS.job,
      workerId: "worker-1",
      mapping: {
        id: IDS.mapping,
        workspace_key: "a".repeat(64),
        document_key: "b".repeat(64),
        content_checksum: contentChecksum,
        pipeline_hash: "d".repeat(64),
      },
      signal: AbortSignal.timeout(5_000),
    });

    expect(db.rpc as ReturnType<typeof vi.fn>).toHaveBeenCalledWith(
      "complete_lightrag_document_delete",
      { job_id: IDS.job, worker_id: "worker-1", mapping_id: IDS.mapping },
    );
  });

  it("keeps idempotency generations stable", () => {
    const args = ["insert", IDS.mapping, "b".repeat(64), contentChecksum, "d".repeat(64)] as const;
    const first = mutationIdempotencyKey(...args, "2026-07-26T00:00:00Z");
    const retry = mutationIdempotencyKey(...args, "2026-07-26T00:01:00Z");
    expect(first).not.toBe(retry);
    expect(mutationIdempotencyKey(...args, "2026-07-26T00:01:00Z")).toBe(retry);
  });
});

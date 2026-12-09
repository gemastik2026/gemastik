import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import {
  KnowledgeWorker,
  claimKnowledgeJob,
  type ClaimedPublicationJob,
} from "@/worker/knowledge-worker";

vi.mock("@/lib/lightrag/lifecycle", () => ({
  stageRevisionForServingScopes: vi.fn(),
  deleteRevisionFromServingScopes: vi.fn(),
  indexRevisionWithoutServing: vi.fn(),
  deleteMappedDocument: vi.fn(),
}));

import {
  stageRevisionForServingScopes,
  deleteRevisionFromServingScopes,
} from "@/lib/lightrag/lifecycle";

const IDS = {
  institution: "00000000-0000-4000-8000-000000000001",
  agent: "00000000-0000-4000-8000-000000000001",
  source: "00000000-0000-4000-8000-000000000003",
  revision: "00000000-0000-4000-8000-000000000004",
  job: "00000000-0000-4000-8000-000000000005",
  mapping: "00000000-0000-4000-8000-000000000006",
};

const SECRET = Buffer.alloc(32, 7).toString("base64");
const content = "approved normalized markdown";
const contentChecksum = createHash("sha256").update(content).digest("hex");

function claimedJob(overrides: Partial<ClaimedPublicationJob> = {}): ClaimedPublicationJob {
  return {
    id: IDS.job,
    spaceId: "global",
    sourceId: IDS.source,
    revisionId: IDS.revision,
    action: "publish",
    artifactBucket: "web-scrape-files",
    artifactStorageKey: "global/job/result/normalized.md",
    artifactMediaType: "text/markdown",
    artifactChecksum: contentChecksum,
    expectedMappingIds: [],
    attempt: 1,
    maxAttempts: 3,
    leaseOwner: "worker-1",
    remoteMutationStartedAt: null,
    ...overrides,
  };
}

function fakeDb(options: { rejectOn?: string[] } = {}) {
  const rpcCalls: string[] = [];
  const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => {
    rpcCalls.push(name);
    if (options.rejectOn?.includes(name)) throw new Error("response lost");
    if (name === "renew_knowledge_publication_lease") return { data: true, error: null };
    return { data: null, error: null };
  });
  const db = {
    rpc,
    storage: {
      from: () => ({
        download: vi.fn(async () => ({
          data: new Blob([Buffer.from(content)]),
          error: null,
        })),
      }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          in: () =>
            Promise.resolve({
              data: [
                {
                  id: IDS.mapping,
                  agent_id: IDS.agent,
                  workspace_key: "a".repeat(64),
                  document_key: "b".repeat(64),
                  content_checksum: contentChecksum,
                  pipeline_hash: "d".repeat(64),
                },
              ],
              error: null,
            }),
        }),
      }),
    }),
  };
  return { db: db as unknown as SupabaseClient<Database>, rpcCalls };
}

describe("Knowledge worker publication scheduling", () => {
  it("claims a knowledge ingestion job through the ingestion RPC", async () => {
    const db = {
      rpc: vi.fn(async () => ({
        data: [{ id: IDS.job, knowledge_space_id: "global", operation: "index_revision" }],
        error: null,
      })),
    } as unknown as SupabaseClient<Database>;
    const job = await claimKnowledgeJob(db, "worker-1");
    expect(job?.id).toBe(IDS.job);
    expect(db.rpc).toHaveBeenCalledWith(
      "claim_knowledge_job",
      expect.objectContaining({ worker_id: "worker-1" }),
    );
  });

  it("prefers one claimed publication job before fallback ingestion", async () => {
    const publication = claimedJob();
    const claimPublicationJob = vi.fn(async () => publication);
    const claimKnowledgeJob = vi.fn(async () => null);
    const processPublication = vi.fn(async () => {});
    const processIngestion = vi.fn(async () => {});
    const worker = new KnowledgeWorker("worker-1", {
      createDb: () => fakeDb().db,
      claimPublicationJob,
      claimKnowledgeJob,
      processPublication,
      processIngestion,
    });
    await worker.runOne();
    expect(claimPublicationJob).toHaveBeenCalledOnce();
    expect(processPublication).toHaveBeenCalledWith(
      publication,
      expect.anything(),
      expect.anything(),
    );
    expect(claimKnowledgeJob).not.toHaveBeenCalled();
    expect(processIngestion).not.toHaveBeenCalled();
  });

  it("falls back to ingestion when no publication job is available", async () => {
    const claimPublicationJob = vi.fn(async () => null);
    const claimKnowledgeJob = vi.fn(async () => ({
      id: IDS.job,
      knowledge_space_id: "global",
      source_id: IDS.source,
      revision_id: IDS.revision,
      draft_id: null,
      operation: "index_revision" as const,
      mapping_id: null,
    }));
    const processIngestion = vi.fn(async () => {});
    const worker = new KnowledgeWorker("worker-1", {
      createDb: () => fakeDb().db,
      claimPublicationJob,
      claimKnowledgeJob,
      processIngestion,
    });
    await worker.runOne();
    expect(claimPublicationJob).toHaveBeenCalledOnce();
    expect(claimKnowledgeJob).toHaveBeenCalledOnce();
    expect(processIngestion).toHaveBeenCalledOnce();
  });
});

describe("Knowledge worker publication processing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks remote mutation started before staging and completes publish only after processing", async () => {
    vi.mocked(stageRevisionForServingScopes).mockResolvedValue([
      {
        id: IDS.mapping,
        agentId: IDS.agent,
        workspaceKey: "a".repeat(64),
        documentKey: "b".repeat(64),
        contentChecksum,
        pipelineHash: "d".repeat(64),
        state: "processed",
      },
    ]);
    const { db, rpcCalls } = fakeDb();
    const worker = new KnowledgeWorker("worker-1", {
      createDb: () => db,
      workspaceSecret: SECRET,
      clientFor: () => ({}) as never,
    });
    await worker.processPublication(claimedJob(), db, AbortSignal.timeout(5_000));

    expect(stageRevisionForServingScopes).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: IDS.source,
        revisionId: IDS.revision,
        publicationJobId: IDS.job,
        mediaType: "text/markdown",
      }),
    );
    expect(rpcCalls).toEqual([
      "mark_knowledge_publication_remote_started",
      "complete_knowledge_publish",
    ]);
  });

  it("deletes serving mappings and confirms deletion before unpublish completion", async () => {
    vi.mocked(deleteRevisionFromServingScopes).mockResolvedValue([
      { id: IDS.mapping, agentId: IDS.agent, state: "deleted" },
    ]);
    const { db, rpcCalls } = fakeDb();
    const worker = new KnowledgeWorker("worker-1", {
      createDb: () => db,
      workspaceSecret: SECRET,
      clientFor: () => ({}) as never,
    });
    await worker.processPublication(
      claimedJob({ action: "unpublish", expectedMappingIds: [IDS.mapping] }),
      db,
      AbortSignal.timeout(5_000),
    );

    expect(deleteRevisionFromServingScopes).toHaveBeenCalledWith(
      expect.objectContaining({
        mappings: [expect.objectContaining({ id: IDS.mapping })],
        publicationJobId: IDS.job,
      }),
    );
    expect(rpcCalls).toEqual([
      "mark_knowledge_publication_remote_started",
      "complete_knowledge_unpublish",
    ]);
  });

  it("preserves staged serving mappings and requeues when publish completion response is lost", async () => {
    vi.mocked(stageRevisionForServingScopes).mockResolvedValue([
      {
        id: IDS.mapping,
        agentId: IDS.agent,
        workspaceKey: "a".repeat(64),
        documentKey: "b".repeat(64),
        contentChecksum,
        pipelineHash: "d".repeat(64),
        state: "processed",
      },
    ]);
    const { db, rpcCalls } = fakeDb({ rejectOn: ["complete_knowledge_publish"] });
    const worker = new KnowledgeWorker("worker-1", {
      createDb: () => db,
      workspaceSecret: SECRET,
      clientFor: () => ({}) as never,
    });
    await worker.processPublication(claimedJob(), db, AbortSignal.timeout(5_000));

    expect(deleteRevisionFromServingScopes).not.toHaveBeenCalled();
    expect(rpcCalls).toEqual([
      "mark_knowledge_publication_remote_started",
      "complete_knowledge_publish",
      "fail_knowledge_publication",
    ]);
  });
});

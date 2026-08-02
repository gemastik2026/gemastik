import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { LightRagClient } from "@/lib/lightrag/client";
import { KnowledgeWorker } from "@/worker/knowledge-worker";

const IDS = {
  institution: "00000000-0000-4000-8000-000000000001",
  source: "00000000-0000-4000-8000-000000000002",
  revision: "00000000-0000-4000-8000-000000000003",
  job: "00000000-0000-4000-8000-000000000004",
  draft: "00000000-0000-4000-8000-000000000005",
};

type ClaimedJob = {
  id: string;
  institution_id: string;
  source_id: string;
  revision_id: string | null;
  draft_id: string | null;
  operation: "parse_document" | "index_revision" | "delete_document";
  mapping_id: string | null;
};

type Source = {
  id: string;
  institution_id: string;
  kind: "file" | "text" | "url" | "web";
  title: string;
  storage_path: string | null;
  content_text: string | null;
  source_url: string | null;
  mime_type: string | null;
  active_revision_id: string | null;
  latest_revision_id: string | null;
  is_active: boolean;
};

type Revision = {
  id: string;
  institution_id: string;
  source_id: string;
  title_snapshot: string | null;
  content_storage_bucket: string | null;
  content_storage_path: string | null;
  content_checksum: string | null;
  superseded_at: string | null;
};

const SNAPSHOT_BYTES = new Uint8Array(new TextEncoder().encode("# Canonical\n"));
const SNAPSHOT_CHECKSUM = createHash("sha256").update(SNAPSHOT_BYTES).digest("hex");

const indexJob: ClaimedJob = {
  id: IDS.job,
  institution_id: IDS.institution,
  source_id: IDS.source,
  revision_id: IDS.revision,
  draft_id: null,
  operation: "index_revision",
  mapping_id: null,
};

const snapshotRevision: Revision = {
  id: IDS.revision,
  institution_id: IDS.institution,
  source_id: IDS.source,
  title_snapshot: "Canonical",
  content_storage_bucket: "knowledge-files",
  content_storage_path: `${IDS.institution}/${IDS.source}/revisions/${IDS.revision}/${SNAPSHOT_CHECKSUM}.md`,
  content_checksum: SNAPSHOT_CHECKSUM,
  superseded_at: null,
};

const activeSource: Source = {
  id: IDS.source,
  institution_id: IDS.institution,
  kind: "file",
  title: "Policy",
  storage_path: `${IDS.institution}/${IDS.source}/original.pdf`,
  content_text: null,
  source_url: null,
  mime_type: "application/pdf",
  active_revision_id: null,
  latest_revision_id: IDS.revision,
  is_active: true,
};

type ProcessContext = {
  source?: Source;
  revision?: Revision | null;
  snapshotBytes?: Uint8Array;
  originalBytes?: Uint8Array;
};

type RpcCall = { name: string; args: Record<string, unknown> };

export function createKnowledgeWorkerHarness(overrides: {
  renewResult?: boolean;
  activationResult?: boolean;
  latestResults?: boolean[];
  states?: string[];
  renewalIntervalMs?: number;
} = {}) {
  const rpcCalls: RpcCall[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const signals: AbortSignal[] = [];
  const state: { source: Source; revision: Revision | null; mappings: Array<Record<string, unknown>> } = {
    source: activeSource,
    revision: null,
    mappings: [],
  };
  const latestResults = [...(overrides.latestResults ?? [true, true])];
  let renewResult = overrides.renewResult ?? true;
  let activationResult = overrides.activationResult ?? true;

  const storage = {
    downloads: [] as Array<{ bucket: string; path: string }>,
    files: new Map<string, Uint8Array>(),
    async download(bucket: string, path: string): Promise<{ data: Blob; error: null } | { data: null; error: { message: string } }> {
      storage.downloads.push({ bucket, path });
      const bytes = storage.files.get(path);
      if (!bytes) return { data: null, error: { message: "Object not found" } };
      return { data: new Blob([bytes.buffer as ArrayBuffer]), error: null };
    },
    async upload(_bucket: string, _path: string, _bytes: Uint8Array, _options: { contentType: string; upsert: boolean }) {
      return { error: null as { message: string } | null };
    },
  };

  const fetchPublicDocument = vi.fn(async () => ({
    finalUrl: "https://example.invalid/legacy",
    contentType: "text/plain" as const,
    bytes: new TextEncoder().encode("legacy"),
  }));

  const uploadDocument = vi.fn(async (..._args: unknown[]) => ({ status: "pending" }));

  const db = {
    from: (table: string) => {
      let filters: Record<string, unknown> = {};
      const chain = {
        select: () => chain,
        eq: (column: string, value: unknown) => { filters[column] = value; return chain; },
        in: () => chain,
        order: () => chain,
        single: async () => {
          const rows = rowsFor(table, filters);
          return rows.length
            ? { data: rows[0], error: null }
            : { data: null, error: { code: "PGRST116", message: "not found" } };
        },
        maybeSingle: async () => {
          const rows = rowsFor(table, filters);
          return { data: rows.length ? rows[0] : null, error: null };
        },
        insert: async (row: Record<string, unknown>) => {
          state.mappings.push(row);
          return { error: null };
        },
        update: () => {
          const updateChain = {
            eq: () => updateChain,
            then: (resolve: (value: unknown) => unknown) =>
              Promise.resolve({ error: null }).then(resolve),
          };
          return updateChain;
        },
      };
      const rowsFor = (name: string, filters: Record<string, unknown>) => {
        if (name === "knowledge_sources") return state.source ? [state.source] : [];
        if (name === "knowledge_source_revisions") return state.revision ? [state.revision] : [];
        if (name === "lightrag_document_mappings") {
          return state.mappings.filter((row) =>
            Object.entries(filters).every(([column, value]) => row[column] === value),
          );
        }
        return [];
      };
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      if (name === "renew_knowledge_job_lease") return { data: renewResult, error: null };
      if (name === "is_knowledge_job_latest") {
        return { data: latestResults.shift() ?? true, error: null };
      }
      if (name === "activate_lightrag_revision") return { data: activationResult, error: null };
      if (["fail_knowledge_job", "finalize_superseded_knowledge_job", "complete_lightrag_document_delete"].includes(name)) {
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
  };

  let position = 0;
  const lightRagClient = {
    getReadiness: vi.fn(async (_workspaceKey: string, signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      return { pipelineHash: "d".repeat(64) };
    }),
    uploadDocument: vi.fn(async (
      workspaceKey: string,
      metadata: { documentKey: string },
      bytes: Uint8Array,
      idempotencyKey: string,
      signal?: AbortSignal,
    ) => {
      if (signal) signals.push(signal);
      return uploadDocument(workspaceKey, metadata.documentKey, bytes, metadata, idempotencyKey, signal);
    }),
    getDocument: vi.fn(async (_workspaceKey: string, _documentKey: string, signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      const states = overrides.states ?? ["processed"];
      const status = states[Math.min(position++, states.length - 1)];
      return {
        status,
        failure: status === "failed" ? { code: "PROCESSING_FAILED", retryable: true } : null,
      };
    }),
    deleteDocument: vi.fn(async (_workspaceKey: string, _documentKey: string, _key: string, signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      return { status: "deleting" };
    }),
  } as unknown as LightRagClient;

  const worker = new KnowledgeWorker({
    workerId: "contract-worker",
    env: {
      LIGHTRAG_WORKSPACE_SECRET: Buffer.alloc(32, 7).toString("base64"),
    },
    db: () => db as never,
    storage,
    fetchPublicDocument,
    lightRagClient: () => lightRagClient,
    parseClient: () => {
      throw new Error("parse client not wired in harness");
    },
    downloadSnapshot: async (input: { bucket: string; path: string; expectedChecksum: string }) => {
      const result = await storage.download(input.bucket, input.path);
      if (!result.data) throw new Error("SNAPSHOT_DOWNLOAD_FAILED");
      const bytes = new Uint8Array(await result.data.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== input.expectedChecksum) {
        throw Object.assign(new Error("SNAPSHOT_CHECKSUM_MISMATCH"), { code: "SNAPSHOT_CHECKSUM_MISMATCH" });
      }
      return new TextDecoder().decode(bytes);
    },
    log: (entry) => logs.push(entry),
    renewalIntervalMs: overrides.renewalIntervalMs,
  });

  return {
    process: async (job: ClaimedJob, context: ProcessContext) => {
      state.source = context.source ?? activeSource;
      state.revision = context.revision ?? null;
      state.mappings.length = 0;
      storage.downloads.length = 0;
      if (context.snapshotBytes && state.revision?.content_storage_path) {
        storage.files.set(state.revision.content_storage_path, context.snapshotBytes);
      }
      if (context.originalBytes && state.source.storage_path) {
        storage.files.set(state.source.storage_path, context.originalBytes);
      }
      return worker.process(job);
    },
    storage,
    fetchPublicDocument,
    uploadDocument,
    rpcCalls,
    logs,
    lightRagClient,
    signalAborted: () => signals.some((signal) => signal.aborted),
    setRenewResult: (value: boolean) => { renewResult = value; },
    setActivationResult: (value: boolean) => { activationResult = value; },
    state,
  };
}

describe("Knowledge worker snapshot-first indexing", () => {
  it("indexes the revision snapshot instead of file, text, or URL source fields", async () => {
    const harness = createKnowledgeWorkerHarness();
    await harness.process(indexJob, {
      revision: snapshotRevision,
      snapshotBytes: SNAPSHOT_BYTES,
    });

    expect(harness.storage.downloads).toEqual([{
      bucket: "knowledge-files",
      path: snapshotRevision.content_storage_path,
    }]);
    expect(harness.fetchPublicDocument).not.toHaveBeenCalled();
    expect(harness.uploadDocument).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      SNAPSHOT_BYTES,
      expect.any(Object),
      expect.any(String),
      expect.any(AbortSignal),
    );
    expect(harness.uploadDocument.mock.calls[0]?.[3]).toMatchObject({
      mediaType: "text/markdown",
      contentChecksum: SNAPSHOT_CHECKSUM,
    });
  });

  it("rejects a checksum mismatch before touching LightRAG", async () => {
    const harness = createKnowledgeWorkerHarness();
    await harness.process(indexJob, {
      revision: { ...snapshotRevision, content_checksum: "0".repeat(64) },
      snapshotBytes: SNAPSHOT_BYTES,
    });

    expect(harness.uploadDocument).not.toHaveBeenCalled();
    const failCall = harness.rpcCalls.find((call) => call.name === "fail_knowledge_job");
    expect(failCall?.args).toMatchObject({ failure: { code: "SNAPSHOT_CHECKSUM_MISMATCH" } });
  });

  it("rejects edit/index jobs with an incomplete payload instead of falling back", async () => {
    const harness = createKnowledgeWorkerHarness();
    await harness.process(indexJob, {
      revision: { ...snapshotRevision, content_storage_path: null },
      snapshotBytes: SNAPSHOT_BYTES,
    });

    expect(harness.fetchPublicDocument).not.toHaveBeenCalled();
    const failCall = harness.rpcCalls.find((call) => call.name === "fail_knowledge_job");
    expect(failCall?.args).toMatchObject({ failure: { code: "REVISION_SNAPSHOT_MISSING" } });
  });

  it("allows a flagged legacy ingestion job to read the original source path", async () => {
    const harness = createKnowledgeWorkerHarness();
    const originalBytes = new Uint8Array(new TextEncoder().encode("%PDF-1.4 legacy"));
    await harness.process(indexJob, {
      source: activeSource,
      revision: {
        id: IDS.revision,
        institution_id: IDS.institution,
        source_id: IDS.source,
        title_snapshot: null,
        content_storage_bucket: null,
        content_storage_path: null,
        content_checksum: null,
        superseded_at: null,
      },
      originalBytes,
    });

    expect(harness.storage.downloads).toEqual([{ bucket: "knowledge-files", path: activeSource.storage_path }]);
    expect(harness.fetchPublicDocument).not.toHaveBeenCalled();
    expect(harness.uploadDocument).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      originalBytes,
      expect.any(Object),
      expect.any(String),
      expect.any(AbortSignal),
    );
  });

  it("checks latest eligibility before any Storage or LightRAG work", async () => {
    const harness = createKnowledgeWorkerHarness({ latestResults: [false, false] });
    await harness.process(indexJob, {
      revision: snapshotRevision,
      snapshotBytes: SNAPSHOT_BYTES,
    });

    expect(harness.storage.downloads).toEqual([]);
    expect(harness.uploadDocument).not.toHaveBeenCalled();
    expect(harness.rpcCalls.some((call) => call.name === "fail_knowledge_job")).toBe(false);
    expect(harness.rpcCalls.some((call) => call.name === "finalize_superseded_knowledge_job")).toBe(true);
    expect(harness.logs.at(-1)).toMatchObject({ code: "JOB_SUPERSEDED", retryable: false });
  });

  it("checks latest eligibility again after LightRAG reports processed", async () => {
    const harness = createKnowledgeWorkerHarness({ latestResults: [true, false] });
    await harness.process(indexJob, {
      revision: snapshotRevision,
      snapshotBytes: SNAPSHOT_BYTES,
    });

    expect(harness.uploadDocument).toHaveBeenCalled();
    expect(harness.rpcCalls.some((call) => call.name === "fail_knowledge_job")).toBe(false);
    expect(harness.rpcCalls.some((call) => call.name === "finalize_superseded_knowledge_job")).toBe(true);
    expect(harness.logs.at(-1)).toMatchObject({ code: "JOB_SUPERSEDED", retryable: false });
  });

  it("aborts the process when lease renewal returns false", async () => {
    const harness = createKnowledgeWorkerHarness({
      renewResult: false,
      states: ["processing"],
      renewalIntervalMs: 5,
    });
    const pending = harness.process(indexJob, {
      revision: snapshotRevision,
      snapshotBytes: SNAPSHOT_BYTES,
    });
    await vi.waitFor(() => expect(harness.signalAborted()).toBe(true));
    await pending;

    expect(harness.signalAborted()).toBe(true);
    expect(harness.rpcCalls.some((call) => call.name === "fail_knowledge_job")).toBe(false);
  });

  it("finalizes superseded mappings without calling fail_knowledge_job", async () => {
    const harness = createKnowledgeWorkerHarness({ activationResult: false });
    await harness.process(indexJob, {
      revision: snapshotRevision,
      snapshotBytes: SNAPSHOT_BYTES,
    });

    expect(harness.rpcCalls.some((call) => call.name === "fail_knowledge_job")).toBe(false);
    const finalizeCalls = harness.rpcCalls.filter((call) => call.name === "finalize_superseded_knowledge_job");
    expect(finalizeCalls.length).toBeGreaterThan(0);
    expect(finalizeCalls.at(-1)?.args).toMatchObject({ job_id: indexJob.id });
    expect(harness.logs.at(-1)).toMatchObject({ code: "JOB_SUPERSEDED", retryable: false });
  });

  it("keeps the active revision and mapping on a genuine newest-job failure", async () => {
    const harness = createKnowledgeWorkerHarness({ states: ["failed", "deleted"] });
    await harness.process(indexJob, {
      revision: snapshotRevision,
      snapshotBytes: SNAPSHOT_BYTES,
    });

    expect(harness.rpcCalls.some((call) => call.name === "activate_lightrag_revision")).toBe(false);
    const failCall = harness.rpcCalls.find((call) => call.name === "fail_knowledge_job");
    expect(failCall?.args).toMatchObject({ retryable: true, failure: { code: "PROCESSING_FAILED" } });
  });

  it("supports Source.kind = web and nullable revision_id only for parse jobs", async () => {
    const webSource: Source = { ...activeSource, kind: "web", storage_path: null };
    const webHarness = createKnowledgeWorkerHarness();
    await webHarness.process(indexJob, {
      source: webSource,
      revision: snapshotRevision,
      snapshotBytes: SNAPSHOT_BYTES,
    });
    expect(webHarness.uploadDocument).toHaveBeenCalled();

    const missingRevision = createKnowledgeWorkerHarness();
    await missingRevision.process({
      ...indexJob,
      revision_id: null,
    }, { source: activeSource, revision: null });
    const failCall = missingRevision.rpcCalls.find((call) => call.name === "fail_knowledge_job");
    expect(failCall?.args).toMatchObject({ failure: { code: "REVISION_REQUIRED" } });

    const parseJob = createKnowledgeWorkerHarness();
    await parseJob.process({
      ...indexJob,
      revision_id: null,
      draft_id: null,
      operation: "parse_document",
    }, { source: activeSource, revision: null });
    const parseFailCall = parseJob.rpcCalls.find((call) => call.name === "fail_knowledge_job");
    expect(parseFailCall?.args).toMatchObject({ failure: { code: "DRAFT_REQUIRED" } });
  });

  it("logs only stable failure codes and IDs, never raw messages, Markdown, URLs, or paths", async () => {
    const harness = createKnowledgeWorkerHarness({ states: ["failed", "deleted"] });
    await harness.process(indexJob, {
      revision: snapshotRevision,
      snapshotBytes: SNAPSHOT_BYTES,
    });

    expect(harness.logs.length).toBeGreaterThan(0);
    for (const entry of harness.logs) {
      expect(Object.keys(entry).sort()).toEqual(["code", "jobId", "retryable", "revisionId", "sourceId"]);
      const serialized = JSON.stringify(entry);
      expect(serialized).not.toContain("# Canonical");
      expect(serialized).not.toContain("Exception");
      expect(serialized).not.toContain("http");
      expect(serialized).not.toContain("/revisions/");
      expect(serialized).not.toContain("knowledge-files");
    }
  });
});

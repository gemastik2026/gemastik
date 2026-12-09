import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { type claimKnowledgeJob, KnowledgeWorker } from "@/worker/knowledge-worker";

type ParseJob = NonNullable<Awaited<ReturnType<typeof claimKnowledgeJob>>>;

const createAdminSupabaseMock = vi.hoisted(() => vi.fn());
const serverEnvMock = vi.hoisted(() => vi.fn());
const ParseClientClassMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/admin-node", () => ({ createAdminSupabase: createAdminSupabaseMock }));
vi.mock("@/lib/env", () => ({ serverEnv: serverEnvMock }));
vi.mock("@/lib/knowledge/parse-client", () => ({ LightRagParseClient: ParseClientClassMock }));

const IDS = {
  institution: "10000000-0000-4000-8000-000000000001",
  source: "20000000-0000-4000-8000-000000000001",
  revision: "30000000-0000-4000-8000-000000000001",
  draft: "40000000-0000-4000-8000-000000000001",
  job: "50000000-0000-4000-8000-000000000001",
  space: "60000000-0000-4000-8000-000000000001",
};

const sourceBytes = new TextEncoder().encode("# Konten sumber\n");
const sourceChecksum = createHash("sha256").update(sourceBytes).digest("hex");
const markdownBytes = new TextEncoder().encode("# Hasil parsing\n");
const markdownChecksum = createHash("sha256").update(markdownBytes).digest("hex");
const derivativeBytes = new TextEncoder().encode('{"pages":1}');

function parseJob(overrides: Partial<ParseJob> = {}): ParseJob {
  return {
    id: IDS.job,
    knowledge_space_id: IDS.space,
    source_id: IDS.source,
    revision_id: IDS.revision,
    draft_id: IDS.draft,
    operation: "parse_document",
    mapping_id: null,
    ...overrides,
  };
}

function parseClientStub(options: { deleteError?: boolean } = {}) {
  return {
    createParseJob: vi.fn(async () => ({ status: "processed", replayed: false })),
    getParseJob: vi.fn(async () => ({ status: "processed" })),
    getParseManifest: vi.fn(async () => ({
      inputChecksum: sourceChecksum,
      markdownChecksum,
      parserVersion: "parser-v1",
      pipelineVersion: "pipeline-v1",
      canonicalMediaType: "text/markdown",
      statistics: { pages: 1 },
      warnings: [],
      artifacts: { derivative: true },
    })),
    downloadParseArtifact: vi.fn(async (_ws: string, _key: string, kind: string) =>
      kind === "markdown" ? markdownBytes : derivativeBytes,
    ),
    deleteParseJob: vi.fn(async () => {
      if (options.deleteError) throw new Error("IDEMPOTENCY_CONFLICT");
      return { ok: true };
    }),
  };
}

function fakeSupabase(opts: {
  source: Record<string, unknown>;
  revision: Record<string, unknown> | null;
  draft: Record<string, unknown>;
  space: Record<string, unknown>;
  institution: Record<string, unknown>;
  fileBytes: Uint8Array;
  spaceMissing?: boolean;
}) {
  const uploads: Array<{ path: string; contentType: string }> = [];
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const spaceResult = opts.spaceMissing
    ? { data: null, error: { message: "missing" } }
    : { data: opts.space, error: null };
  const db = {
    from(table: string) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => {
          if (table === "knowledge_sources") return { data: opts.source, error: null };
          if (table === "knowledge_source_revisions") return { data: opts.revision, error: null };
          if (table === "knowledge_spaces") return spaceResult;
          if (table === "institutions") return { data: opts.institution, error: null };
          if (table === "knowledge_parse_drafts") return { data: opts.draft, error: null };
          return { data: null, error: null };
        },
        single: async () => {
          if (table === "knowledge_parse_drafts") return { data: opts.draft, error: null };
          if (table === "knowledge_spaces") return spaceResult;
          return { data: null, error: null };
        },
      };
      return chain;
    },
    storage: {
      from: () => ({
        download: async () => ({
          data: new Blob([opts.fileBytes as unknown as BlobPart]),
          error: null,
        }),
        upload: async (path: string, _bytes: unknown, rest: { contentType: string }) => {
          uploads.push({ path, contentType: rest.contentType });
          return { error: null };
        },
      }),
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return { data: true, error: null };
    },
  };
  return { db: db as unknown as SupabaseClient<Database>, uploads, rpcCalls };
}

function fixture(
  spaceMissing = false,
  revision: Record<string, unknown> | null = {
    id: IDS.revision,
    knowledge_space_id: IDS.space,
    source_id: IDS.source,
  },
) {
  const source = {
    id: IDS.source,
    knowledge_space_id: IDS.space,
    kind: "file",
    title: "Dokumen",
    storage_path: `${IDS.institution}/${IDS.source}/original/dokumen.pdf`,
    content_text: null,
    source_url: null,
    mime_type: "application/pdf",
    active_revision_id: null,
    is_active: true,
  };
  const draft = { id: IDS.draft, knowledge_space_id: IDS.space, original_checksum: sourceChecksum };
  const space = { id: IDS.space, owner_scope: "institution", institution_id: IDS.institution };
  const institution = { id: IDS.institution, slug: "tenant-a", name: "Tenant A", status: "active" };
  return fakeSupabase({
    source,
    revision,
    draft,
    space,
    institution,
    fileBytes: sourceBytes,
    spaceMissing,
  });
}

describe("KnowledgeWorker parse upload path", () => {
  beforeEach(() => {
    createAdminSupabaseMock.mockReset();
    serverEnvMock.mockReset();
    ParseClientClassMock.mockReset();
    serverEnvMock.mockReturnValue({
      LIGHTRAG_ADAPTER_URL: "http://127.0.0.1:19621",
      LIGHTRAG_SERVICE_TOKEN: "x".repeat(32),
      LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 3).toString("base64"),
      LIGHTRAG_WORKSPACE_SECRET: Buffer.alloc(32, 4).toString("base64"),
    });
  });

  it("uploads parser and derivative artifacts under the Space owner prefix and completes the parse in that Space", async () => {
    const { db, uploads, rpcCalls } = fixture();
    const parseClient = parseClientStub();
    ParseClientClassMock.mockImplementation(function () {
      return parseClient;
    });
    createAdminSupabaseMock.mockReturnValue(db);

    const worker = new KnowledgeWorker("worker-1", {
      claimKnowledgeJob: async () => parseJob(),
    });
    await worker.runOne();

    const complete = rpcCalls.find((call) => call.name === "complete_knowledge_parse");
    expect(complete).toBeDefined();
    const completeArgs = complete!.args;
    expect(completeArgs.p_parser_markdown_path).toBe(
      `${IDS.institution}/${IDS.source}/${IDS.revision}/parser-markdown.md`,
    );
    expect(completeArgs.p_derivative_path).toBe(
      `${IDS.institution}/${IDS.source}/${IDS.revision}/derivative`,
    );
    expect(String(completeArgs.p_parser_markdown_path)).not.toContain("global/");
    expect(uploads.map((entry) => entry.path)).toEqual([
      `${IDS.institution}/${IDS.source}/${IDS.revision}/parser-markdown.md`,
      `${IDS.institution}/${IDS.source}/${IDS.revision}/derivative`,
    ]);
  });

  it("uses the draft identity when a parse job has no revision yet", async () => {
    const { db, uploads, rpcCalls } = fixture(false, null);
    const parseClient = parseClientStub();
    ParseClientClassMock.mockImplementation(function () {
      return parseClient;
    });
    createAdminSupabaseMock.mockReturnValue(db);

    const worker = new KnowledgeWorker("worker-1", {
      claimKnowledgeJob: async () => parseJob({ revision_id: null as unknown as string }),
    });
    await worker.runOne();

    const complete = rpcCalls.find((call) => call.name === "complete_knowledge_parse");
    expect(complete).toBeDefined();
    const parserPath = `${IDS.institution}/${IDS.source}/${IDS.draft}/parser-markdown.md`;
    expect(complete!.args.p_parser_markdown_path).toBe(parserPath);
    expect(uploads[0]?.path).toBe(parserPath);
  });

  it("keeps a completed parse ready when parse-artifact cleanup fails", async () => {
    const { db, rpcCalls } = fixture();
    const parseClient = parseClientStub({ deleteError: true });
    ParseClientClassMock.mockImplementation(function () {
      return parseClient;
    });
    createAdminSupabaseMock.mockReturnValue(db);

    const worker = new KnowledgeWorker("worker-1", {
      claimKnowledgeJob: async () => parseJob(),
    });
    await worker.runOne();

    expect(rpcCalls.find((call) => call.name === "complete_knowledge_parse")).toBeDefined();
    expect(rpcCalls.find((call) => call.name === "fail_knowledge_job")).toBeUndefined();
  });

  it("rejects a parse job whose Space cannot be resolved", async () => {
    const { db, rpcCalls } = fixture(true);
    const parseClient = parseClientStub();
    ParseClientClassMock.mockImplementation(function () {
      return parseClient;
    });
    createAdminSupabaseMock.mockReturnValue(db);

    const worker = new KnowledgeWorker("worker-1", {
      claimKnowledgeJob: async () => parseJob(),
    });
    await worker.runOne();

    const complete = rpcCalls.find((call) => call.name === "complete_knowledge_parse");
    const fail = rpcCalls.find((call) => call.name === "fail_knowledge_job");
    expect(complete).toBeUndefined();
    expect(fail).toBeDefined();
  });
});

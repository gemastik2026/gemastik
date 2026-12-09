import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { requestKnowledgePublication } from "@/lib/knowledge/service";
import { claimPublicationJob } from "@/worker/knowledge-worker";
import { createSystemKnowledgeContext } from "@/lib/knowledge/context";

const institutionId = "00000000-0000-4000-8000-000000000010";
const spaceId = "20000000-0000-4000-8000-000000000010";
const sourceId = "00000000-0000-4000-8000-000000000011";
const revisionId = "00000000-0000-4000-8000-000000000012";
const actorId = "00000000-0000-4000-8000-000000000001";
const jobId = "00000000-0000-4000-8000-000000000013";
const context = createSystemKnowledgeContext({ actorId, institutionId, institutionSlug: "ppid" });

const { createAdminSupabaseMock } = vi.hoisted(() => ({ createAdminSupabaseMock: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: createAdminSupabaseMock }));
vi.mock("@/lib/auth/access", () => ({
  requireInstitutionAdmin: vi.fn(async () => ({
    actor: { id: actorId },
    membership: {
      institutionId,
      institutionSlug: "ppid",
      institutionName: "PPID",
      institutionLogoUrl: null,
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  })),
}));

beforeEach(() => {
  createAdminSupabaseMock.mockReset();
});

type Row = Record<string, unknown>;

function rpcDb(
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
  tables: {
    source: Row;
    space?: Row | null;
    institution?: Row | null;
    refreshed: Row;
  },
) {
  let sourceCalls = 0;
  const chainFor = (table: string) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => {
        if (table === "knowledge_sources") {
          sourceCalls += 1;
          return { data: sourceCalls === 1 ? tables.source : tables.refreshed, error: null };
        }
        if (table === "knowledge_spaces") return { data: tables.space ?? null, error: null };
        if (table === "institutions") return { data: tables.institution ?? null, error: null };
        return { data: null, error: null };
      },
    };
    return chain;
  };
  return { rpc, from: (t: string) => chainFor(t) } as unknown as SupabaseClient<Database>;
}

function tables(overrides: Partial<{ source: Row; refreshed: Row }> = {}) {
  return {
    source: {
      id: sourceId,
      knowledge_space_id: spaceId,
      is_active: true,
      kind: "text",
      edit_version: 3,
      ...overrides.source,
    },
    space: {
      id: spaceId,
      owner_scope: "institution",
      institution_id: institutionId,
    },
    institution: { id: institutionId, slug: "ppid", name: "PPID", status: "active" },
    refreshed: { active_revision_id: null, publication_action: "publish", ...overrides.refreshed },
  };
}

describe("requestKnowledgePublication", () => {
  it("issues the exact RPC arguments and maps the safe output", async () => {
    const rpc = vi.fn(async () => ({ data: "40000000-0000-4000-8000-000000000001", error: null }));
    createAdminSupabaseMock.mockReturnValue(rpcDb(rpc, tables()));

    const result = await requestKnowledgePublication({
      context,
      sourceId,
      action: "publish",
      idempotencyKey: "50000000-0000-4000-8000-000000000001",
    });

    expect(rpc).toHaveBeenCalledWith("request_knowledge_publication", {
      p_actor_id: actorId,
      p_portal: "workspace",
      p_context_institution_id: institutionId,
      p_context_institution_slug: "ppid",
      p_source_id: sourceId,
      p_expected_version: 3,
      p_idempotency_key: "50000000-0000-4000-8000-000000000001",
    });
    expect(result).toEqual({
      sourceId,
      publicationState: "unpublished",
      pendingAction: "publish",
    });
  });

  it("routes an unpublish request to the dedicated unpublish RPC", async () => {
    const rpc = vi.fn(async () => ({ data: "40000000-0000-4000-8000-000000000009", error: null }));
    createAdminSupabaseMock.mockReturnValue(
      rpcDb(
        rpc,
        tables({
          refreshed: { active_revision_id: null, publication_action: "unpublish" },
        }),
      ),
    );

    const result = await requestKnowledgePublication({
      context,
      sourceId,
      action: "unpublish",
      idempotencyKey: "50000000-0000-4000-8000-000000000009",
    });

    expect(rpc).toHaveBeenCalledWith("request_knowledge_unpublication", {
      p_actor_id: actorId,
      p_portal: "workspace",
      p_context_institution_id: institutionId,
      p_context_institution_slug: "ppid",
      p_source_id: sourceId,
      p_expected_version: 3,
      p_idempotency_key: "50000000-0000-4000-8000-000000000009",
    });
    expect(result).toEqual({
      sourceId,
      publicationState: "unpublished",
      pendingAction: "unpublish",
    });
  });

  it("reports a null pending action when the item is already at the target state", async () => {
    const rpc = vi.fn(async () => ({ data: "40000000-0000-4000-8000-000000000002", error: null }));
    createAdminSupabaseMock.mockReturnValue(
      rpcDb(
        rpc,
        tables({
          refreshed: { active_revision_id: revisionId, publication_action: null },
        }),
      ),
    );

    const result = await requestKnowledgePublication({
      context,
      sourceId,
      action: "publish",
      idempotencyKey: "50000000-0000-4000-8000-000000000002",
    });
    expect(result).toEqual({ sourceId, publicationState: "published", pendingAction: null });
  });

  it("rejects an unsupported action", async () => {
    createAdminSupabaseMock.mockReturnValue(rpcDb(vi.fn(), tables()));
    await expect(
      requestKnowledgePublication({
        context,
        sourceId,
        action: "replace" as never,
        idempotencyKey: "50000000-0000-4000-8000-000000000003",
      }),
    ).rejects.toThrow();
    expect(createAdminSupabaseMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed idempotency key", async () => {
    createAdminSupabaseMock.mockReturnValue(rpcDb(vi.fn(), tables()));
    await expect(
      requestKnowledgePublication({
        context,
        sourceId,
        action: "unpublish",
        idempotencyKey: "not-a-uuid",
      }),
    ).rejects.toThrow();
  });

  it("rejects an untrusted browser-supplied context", async () => {
    createAdminSupabaseMock.mockReturnValue(rpcDb(vi.fn(), tables()));
    await expect(
      requestKnowledgePublication({
        context: {
          actorId,
          portal: "workspace",
          contextInstitutionId: institutionId,
          contextInstitutionSlug: "ppid",
        } as never,
        sourceId,
        action: "publish",
        idempotencyKey: "50000000-0000-4000-8000-000000000004",
      }),
    ).rejects.toThrow("Knowledge authorization context invalid");
  });

  it("rejects a foreign source before the publication RPC", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    createAdminSupabaseMock.mockReturnValue(
      rpcDb(rpc, {
        ...tables(),
        space: {
          id: "20000000-0000-4000-8000-0000000000ff",
          owner_scope: "platform",
          institution_id: null,
        },
        institution: null,
      }),
    );
    await expect(
      requestKnowledgePublication({
        context,
        sourceId,
        action: "publish",
        idempotencyKey: "50000000-0000-4000-8000-000000000005",
      }),
    ).rejects.toThrow("Sumber tidak ditemukan.");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("propagates a database RPC failure", async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: new Error("KNOWLEDGE_PUBLICATION_UNINDEXED"),
    }));
    createAdminSupabaseMock.mockReturnValue(rpcDb(rpc, tables()));
    await expect(
      requestKnowledgePublication({
        context,
        sourceId,
        action: "publish",
        idempotencyKey: "50000000-0000-4000-8000-000000000006",
      }),
    ).rejects.toThrow("KNOWLEDGE_PUBLICATION_UNINDEXED");
  });
});

describe("claimPublicationJob", () => {
  it("returns null when no publication job is available", async () => {
    const db = rpcDb(
      vi.fn(async () => ({ data: [], error: null })),
      {
        source: {},
        refreshed: {},
        space: null,
        institution: null,
      },
    );
    expect(await claimPublicationJob(db, "worker-1")).toBeNull();
  });

  it("maps the claimed row to the server-only ClaimedPublicationJob shape", async () => {
    const db = rpcDb(
      vi.fn(async () => ({
        data: [
          {
            id: jobId,
            knowledge_space_id: spaceId,
            institution_id: institutionId,
            source_id: sourceId,
            revision_id: revisionId,
            action: "publish",
            artifact_bucket: "knowledge-files",
            artifact_storage_key: `indexed/${institutionId}/${sourceId}/${revisionId}/a`,
            artifact_media_type: "text/markdown",
            artifact_checksum: "a".repeat(64),
            expected_mapping_ids: [],
            attempt: 2,
            max_attempts: 3,
            lease_owner: "worker-1",
            remote_mutation_started_at: null,
          },
        ],
        error: null,
      })),
      { source: {}, refreshed: {}, space: null, institution: null },
    );
    const claimed = await claimPublicationJob(db, "worker-1");
    expect(claimed).toEqual({
      id: jobId,
      spaceId,
      sourceId,
      revisionId,
      action: "publish",
      artifactBucket: "knowledge-files",
      artifactStorageKey: `indexed/${institutionId}/${sourceId}/${revisionId}/a`,
      artifactMediaType: "text/markdown",
      artifactChecksum: "a".repeat(64),
      expectedMappingIds: [],
      attempt: 2,
      maxAttempts: 3,
      leaseOwner: "worker-1",
      remoteMutationStartedAt: null,
    });
  });

  it("resolves the owner Space when the legacy claim RPC omits it", async () => {
    const db = rpcDb(
      vi.fn(async () => ({
        data: [
          {
            id: jobId,
            source_id: sourceId,
            revision_id: revisionId,
            action: "publish",
            artifact_bucket: "web-scrape-files",
            artifact_storage_key: "scrape/indexed.md",
            artifact_media_type: "text/markdown",
            artifact_checksum: "a".repeat(64),
            expected_mapping_ids: [],
            attempt: 1,
            max_attempts: 3,
            lease_owner: "worker-1",
            remote_mutation_started_at: null,
          },
        ],
        error: null,
      })),
      tables(),
    );
    const claimed = await claimPublicationJob(db, "worker-1");
    expect(claimed?.spaceId).toBe(spaceId);
  });

  it("preserves serving mapping ids for an unpublish job", async () => {
    const db = rpcDb(
      vi.fn(async () => ({
        data: [
          {
            id: jobId,
            knowledge_space_id: spaceId,
            source_id: sourceId,
            revision_id: revisionId,
            action: "unpublish",
            artifact_bucket: "knowledge-files",
            artifact_storage_key: "indexed/a",
            artifact_media_type: "text/plain",
            artifact_checksum: "a".repeat(64),
            expected_mapping_ids: [
              "70000000-0000-4000-8000-000000000001",
              "70000000-0000-4000-8000-000000000002",
            ],
            attempt: 1,
            max_attempts: 3,
            lease_owner: "worker-1",
            remote_mutation_started_at: "2026-08-02T00:00:00Z",
          },
        ],
        error: null,
      })),
      { source: {}, refreshed: {}, space: null, institution: null },
    );
    const claimed = await claimPublicationJob(db, "worker-1");
    expect(claimed?.action).toBe("unpublish");
    expect(claimed?.expectedMappingIds).toEqual([
      "70000000-0000-4000-8000-000000000001",
      "70000000-0000-4000-8000-000000000002",
    ]);
    expect(claimed?.remoteMutationStartedAt).toBe("2026-08-02T00:00:00Z");
  });

  it("propagates a claim RPC failure", async () => {
    const db = rpcDb(
      vi.fn(async () => ({ data: null, error: new Error("claim failed") })),
      {
        source: {},
        refreshed: {},
        space: null,
        institution: null,
      },
    );
    await expect(claimPublicationJob(db, "worker-1")).rejects.toThrow("claim failed");
  });
});

describe("publication migration boundary", () => {
  it("keeps publication jobs and indexed documents service-role-only with no authenticated select policy", async () => {
    const migration = await readFile(
      path.resolve(
        __dirname,
        "../../supabase/migrations/20260801100000_knowledge_item_publication.sql",
      ),
      "utf8",
    );
    expect(migration).toContain(
      "revoke all on public.knowledge_publication_jobs from anon, authenticated",
    );
    expect(migration).toContain(
      "grant select, insert, update, delete on public.knowledge_publication_jobs to service_role",
    );
    expect(migration).toMatch(
      /alter table public\.knowledge_publication_jobs enable row level security/,
    );
    expect(migration).toContain(
      "revoke all on function public.request_knowledge_publication(uuid, uuid, uuid, public.knowledge_publication_action, uuid, text) from public, anon, authenticated",
    );
    expect(migration).toContain(
      "grant execute on function public.request_knowledge_publication(uuid, uuid, uuid, public.knowledge_publication_action, uuid, text) to service_role",
    );
  });
});

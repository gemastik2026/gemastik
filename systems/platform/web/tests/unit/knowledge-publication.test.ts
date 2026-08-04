import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { requestKnowledgePublication } from "@/lib/knowledge/service";
import { claimPublicationJob } from "@/worker/knowledge-worker";
import { createSystemKnowledgeContext } from "@/lib/knowledge/context";

const institutionId = "00000000-0000-4000-8000-000000000010";
const sourceId = "00000000-0000-4000-8000-000000000011";
const revisionId = "00000000-0000-4000-8000-000000000012";
const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-0000000000ff";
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

function rpcDb(rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: { id: sourceId, knowledge_space_id: "global", is_active: true, kind: "text" }, error: null }),
  };
  return { rpc, from: () => chain } as unknown as SupabaseClient<Database>;
}

describe("requestKnowledgePublication", () => {
  it("issues the exact RPC arguments and maps the safe output", async () => {
    const rpc = vi.fn(async () => ({
      data: [{ source_id: sourceId, publication_state: "unpublished", pending_action: "publish", job_id: jobId }],
      error: null,
    }));
    createAdminSupabaseMock.mockReturnValue(rpcDb(rpc));

    const result = await requestKnowledgePublication({
      context,
      sourceId,
      action: "publish",
      idempotencyKey: "50000000-0000-4000-8000-000000000001",
    });

    expect(rpc).toHaveBeenCalledWith("request_knowledge_publication", {
      p_actor_id: actorId,
      p_portal: "workspace",
      p_ctx_id: institutionId,
      p_ctx_slug: "ppid",
      p_source_id: sourceId,
      p_action: "publish",
      p_key: "50000000-0000-4000-8000-000000000001",
      p_checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(result).toEqual({
      sourceId,
      publicationState: "unpublished",
      pendingAction: "publish",
    });
  });

  it("returns a null pending action when the item is already at the target state", async () => {
    const rpc = vi.fn(async () => ({
      data: [{ source_id: sourceId, publication_state: "published", pending_action: null, job_id: null }],
      error: null,
    }));
    createAdminSupabaseMock.mockReturnValue(rpcDb(rpc));

    const result = await requestKnowledgePublication({
      context,
      sourceId,
      action: "publish",
      idempotencyKey: "50000000-0000-4000-8000-000000000002",
    });
    expect(result).toEqual({ sourceId, publicationState: "published", pendingAction: null });
  });

  it("maps a null pending action on replay of a terminal job that still returns the job id", async () => {
    const rpc = vi.fn(async () => ({
      data: [{ source_id: sourceId, publication_state: "unpublished", pending_action: null, job_id: jobId }],
      error: null,
    }));
    createAdminSupabaseMock.mockReturnValue(rpcDb(rpc));

    const result = await requestKnowledgePublication({
      context,
      sourceId,
      action: "publish",
      idempotencyKey: "50000000-0000-4000-8000-000000000006",
    });
    expect(rpc).toHaveBeenCalledWith("request_knowledge_publication", expect.objectContaining({
      p_key: "50000000-0000-4000-8000-000000000006",
    }));
    expect(result).toEqual({ sourceId, publicationState: "unpublished", pendingAction: null });
  });

  it("rejects an unsupported action", async () => {
    createAdminSupabaseMock.mockReturnValue(rpcDb(vi.fn()));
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
    createAdminSupabaseMock.mockReturnValue(rpcDb(vi.fn()));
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
    createAdminSupabaseMock.mockReturnValue(rpcDb(vi.fn()));
    await expect(
      requestKnowledgePublication({
        context: { actorId, portal: "workspace", spaceId: "global", contextInstitutionId: institutionId, contextInstitutionSlug: "ppid" } as never,
        sourceId,
        action: "publish",
        idempotencyKey: "50000000-0000-4000-8000-000000000004",
      }),
    ).rejects.toThrow("Knowledge authorization context invalid");
  });

  it("propagates a database RPC failure", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: new Error("KNOWLEDGE_PUBLICATION_UNINDEXED") }));
    createAdminSupabaseMock.mockReturnValue(rpcDb(rpc));
    await expect(
      requestKnowledgePublication({
        context,
        sourceId,
        action: "publish",
        idempotencyKey: "50000000-0000-4000-8000-000000000005",
      }),
    ).rejects.toThrow("KNOWLEDGE_PUBLICATION_UNINDEXED");
  });
});

describe("claimPublicationJob", () => {
  it("returns null when no publication job is available", async () => {
    const db = rpcDb(vi.fn(async () => ({ data: [], error: null })));
    expect(await claimPublicationJob(db, "worker-1")).toBeNull();
  });

  it("maps the claimed row to the server-only ClaimedPublicationJob shape", async () => {
    const db = rpcDb(vi.fn(async () => ({
      data: [{
        id: jobId,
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
      }],
      error: null,
    })));
    const claimed = await claimPublicationJob(db, "worker-1");
    expect(claimed).toEqual({
      id: jobId,
      spaceId: "global",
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

  it("preserves serving mapping ids for an unpublish job", async () => {
    const db = rpcDb(vi.fn(async () => ({
      data: [{
        id: jobId,
        knowledge_space_id: "global",
        source_id: sourceId,
        revision_id: revisionId,
        action: "unpublish",
        artifact_bucket: "knowledge-files",
        artifact_storage_key: "indexed/a",
        artifact_media_type: "text/plain",
        artifact_checksum: "a".repeat(64),
        expected_mapping_ids: ["70000000-0000-4000-8000-000000000001", "70000000-0000-4000-8000-000000000002"],
        attempt: 1,
        max_attempts: 3,
        lease_owner: "worker-1",
        remote_mutation_started_at: "2026-08-02T00:00:00Z",
      }],
      error: null,
    })));
    const claimed = await claimPublicationJob(db, "worker-1");
    expect(claimed?.action).toBe("unpublish");
    expect(claimed?.expectedMappingIds).toEqual([
      "70000000-0000-4000-8000-000000000001",
      "70000000-0000-4000-8000-000000000002",
    ]);
    expect(claimed?.remoteMutationStartedAt).toBe("2026-08-02T00:00:00Z");
  });

  it("propagates a claim RPC failure", async () => {
    const db = rpcDb(vi.fn(async () => ({ data: null, error: new Error("claim failed") })));
    await expect(claimPublicationJob(db, "worker-1")).rejects.toThrow("claim failed");
  });
});

describe("publication migration boundary", () => {
  it("keeps publication jobs and indexed documents service-role-only with no authenticated select policy", async () => {
    const migration = await readFile(
      path.resolve(__dirname, "../../supabase/migrations/20260801100000_knowledge_item_publication.sql"),
      "utf8",
    );
    expect(migration).toContain("revoke all on public.knowledge_publication_jobs from anon, authenticated");
    expect(migration).toContain("grant select, insert, update, delete on public.knowledge_publication_jobs to service_role");
    expect(migration).toMatch(/alter table public\.knowledge_publication_jobs enable row level security/);
    expect(migration).toContain("revoke all on function public.request_knowledge_publication(uuid, uuid, uuid, public.knowledge_publication_action, uuid, text) from public, anon, authenticated");
    expect(migration).toContain("grant execute on function public.request_knowledge_publication(uuid, uuid, uuid, public.knowledge_publication_action, uuid, text) to service_role");
  });
});

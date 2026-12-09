import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getKnowledgeCacheTags,
  knowledgeBatchCacheTag,
  knowledgeOwnerCacheTag,
  knowledgeSourceCacheTag,
} from "@/lib/knowledge/cache";
import {
  createKnowledgeSnapshot,
  downloadVerifiedKnowledgeSnapshot,
  knowledgeRevisionSnapshotPath,
} from "@/lib/knowledge/snapshots";
import type { KnowledgeSpace } from "@/lib/knowledge/context";

const storageDownload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    storage: { from: () => ({ download: storageDownload }) },
  }),
}));

const sourceId = "22222222-2222-4222-8222-222222222222";
const revisionId = "33333333-3333-4333-8333-333333333333";
const batchId = "44444444-4444-4444-8444-444444444444";
const institutionId = "55555555-5555-4555-8555-555555555555";

const platformSpace: KnowledgeSpace = {
  id: "20000000-0000-4000-8000-000000000001",
  ownerScope: "platform",
  institutionId: null,
  institutionSlug: null,
  institutionName: null,
  institutionStatus: null,
};

const institutionSpace: KnowledgeSpace = {
  id: "20000000-0000-4000-8000-000000000002",
  ownerScope: "institution",
  institutionId,
  institutionSlug: "dinas-alpha",
  institutionName: "Dinas Alpha",
  institutionStatus: "active",
};

describe("owner-scoped Knowledge snapshots", () => {
  beforeEach(() => {
    storageDownload.mockReset();
  });

  it("creates canonical UTF-8 bytes under the platform owner prefix", () => {
    const snapshot = createKnowledgeSnapshot({
      space: platformSpace,
      sourceId,
      revisionId,
      markdown: "Baris 1\r\nBaris 2",
    });
    const checksum = createHash("sha256").update("Baris 1\nBaris 2").digest("hex");

    expect(snapshot.path).toBe(`platform/${sourceId}/revisions/${revisionId}/${checksum}.md`);
    expect(snapshot.checksum).toBe(checksum);
    expect(snapshot.bytes).toEqual(new TextEncoder().encode("Baris 1\nBaris 2"));
  });

  it("creates snapshots under the institution owner prefix", () => {
    const snapshot = createKnowledgeSnapshot({
      space: institutionSpace,
      sourceId,
      revisionId,
      markdown: "Isi",
    });
    expect(snapshot.path).toMatch(new RegExp(`^${institutionId}/${sourceId}/revisions/`));
  });

  it("rejects every non-owner top-level storage prefix", async () => {
    const checksum = "a".repeat(64);

    expect(() =>
      knowledgeRevisionSnapshotPath({
        space: platformSpace,
        sourceId,
        revisionId,
        checksum,
      }),
    ).not.toThrow();

    for (const path of [
      `${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `global/${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `globalish/${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `global/../${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `../platform/${sourceId}/revisions/${revisionId}/${checksum}.md`,
    ]) {
      await expect(
        downloadVerifiedKnowledgeSnapshot({
          bucket: "knowledge-files",
          path,
          expectedChecksum: checksum,
        }),
      ).rejects.toThrow("SNAPSHOT_PATH_INVALID");
    }
    expect(storageDownload).not.toHaveBeenCalled();
  });

  it("accepts both platform and institution owner prefixes for verified downloads", async () => {
    const bytes = new TextEncoder().encode("# Isi\n");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    storageDownload.mockResolvedValue({ data: new Blob([bytes]), error: null });

    await expect(
      downloadVerifiedKnowledgeSnapshot({
        bucket: "knowledge-files",
        path: `platform/${sourceId}/revisions/${revisionId}/${checksum}.md`,
        expectedChecksum: checksum,
      }),
    ).resolves.toBe("# Isi\n");

    await expect(
      downloadVerifiedKnowledgeSnapshot({
        bucket: "knowledge-files",
        path: `${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`,
        expectedChecksum: checksum,
      }),
    ).resolves.toBe("# Isi\n");
  });

  it("verifies checksum and rejects invalid UTF-8", async () => {
    const bytes = new Uint8Array([0xc3, 0x28]);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    storageDownload.mockResolvedValue({ data: new Blob([bytes]), error: null });

    await expect(
      downloadVerifiedKnowledgeSnapshot({
        bucket: "knowledge-files",
        path: `platform/${sourceId}/revisions/${revisionId}/${checksum}.md`,
        expectedChecksum: checksum,
      }),
    ).rejects.toThrow("SNAPSHOT_UTF8_INVALID");
  });

  it("rejects snapshots larger than the markdown limit before hashing", () => {
    expect(() =>
      createKnowledgeSnapshot({
        space: platformSpace,
        sourceId,
        revisionId,
        markdown: "x".repeat(20 * 1024 * 1024 + 1),
      }),
    ).toThrow("SNAPSHOT_TOO_LARGE");
  });
});

describe("owner-scoped Knowledge cache tags", () => {
  it("returns owner, source, and batch resource tags derived from the Space", () => {
    expect(getKnowledgeCacheTags({ space: platformSpace, sourceId, batchId })).toEqual([
      "knowledge:platform",
      `knowledge:platform:source:${sourceId}`,
      `knowledge:platform:batch:${batchId}`,
    ]);
    expect(knowledgeOwnerCacheTag(institutionSpace)).toBe(`knowledge:institution:${institutionId}`);
    expect(knowledgeSourceCacheTag(institutionSpace, sourceId)).toBe(
      `knowledge:institution:${institutionId}:source:${sourceId}`,
    );
    expect(knowledgeBatchCacheTag(institutionSpace, batchId)).toBe(
      `knowledge:institution:${institutionId}:batch:${batchId}`,
    );
  });

  it("returns only the owner tag when no resource identity is supplied", () => {
    expect(getKnowledgeCacheTags({ space: platformSpace })).toEqual(["knowledge:platform"]);
  });
});

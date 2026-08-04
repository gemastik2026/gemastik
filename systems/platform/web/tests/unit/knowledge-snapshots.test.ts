import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  KNOWLEDGE_GLOBAL_CACHE_TAG,
  getKnowledgeCacheTags,
  knowledgeGlobalBatchCacheTag,
  knowledgeGlobalSourceCacheTag,
} from "@/lib/knowledge/cache";
import {
  createKnowledgeSnapshot,
  downloadVerifiedKnowledgeSnapshot,
  knowledgeRevisionSnapshotPath,
} from "@/lib/knowledge/snapshots";

const storageDownload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    storage: { from: () => ({ download: storageDownload }) },
  }),
}));

const sourceId = "22222222-2222-4222-8222-222222222222";
const revisionId = "33333333-3333-4333-8333-333333333333";
const batchId = "44444444-4444-4444-8444-444444444444";

describe("global Knowledge snapshots", () => {
  beforeEach(() => {
    storageDownload.mockReset();
  });

  it("creates canonical UTF-8 bytes under the global source prefix", () => {
    const snapshot = createKnowledgeSnapshot({
      sourceId,
      revisionId,
      markdown: "Baris 1\r\nBaris 2",
    });
    const checksum = createHash("sha256").update("Baris 1\nBaris 2").digest("hex");

    expect(snapshot.path).toBe(`global/${sourceId}/revisions/${revisionId}/${checksum}.md`);
    expect(snapshot.checksum).toBe(checksum);
    expect(snapshot.bytes).toEqual(new TextEncoder().encode("Baris 1\nBaris 2"));
  });

  it("rejects every non-global top-level storage prefix", async () => {
    const checksum = "a".repeat(64);

    expect(() => knowledgeRevisionSnapshotPath({
      sourceId,
      revisionId,
      checksum,
    })).not.toThrow();

    for (const path of [
      `${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `institution/${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `globalish/${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `global/../${sourceId}/revisions/${revisionId}/${checksum}.md`,
    ]) {
      await expect(downloadVerifiedKnowledgeSnapshot({
        bucket: "knowledge-files",
        path,
        expectedChecksum: checksum,
      })).rejects.toThrow("SNAPSHOT_PATH_INVALID");
    }
    expect(storageDownload).not.toHaveBeenCalled();
  });

  it("verifies checksum and rejects invalid UTF-8", async () => {
    const bytes = new Uint8Array([0xc3, 0x28]);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    storageDownload.mockResolvedValue({ data: new Blob([bytes]), error: null });

    await expect(downloadVerifiedKnowledgeSnapshot({
      bucket: "knowledge-files",
      path: `global/${sourceId}/revisions/${revisionId}/${checksum}.md`,
      expectedChecksum: checksum,
    })).rejects.toThrow("SNAPSHOT_UTF8_INVALID");
  });

  it("rejects snapshots larger than the markdown limit before hashing", () => {
    expect(() => createKnowledgeSnapshot({
      sourceId,
      revisionId,
      markdown: "x".repeat(20 * 1024 * 1024 + 1),
    })).toThrow("SNAPSHOT_TOO_LARGE");
  });
});

describe("global Knowledge cache tags", () => {
  it("returns global, source, and batch resource tags", () => {
    expect(getKnowledgeCacheTags({ sourceId, batchId })).toEqual([
      KNOWLEDGE_GLOBAL_CACHE_TAG,
      `knowledge:global:source:${sourceId}`,
      `knowledge:global:batch:${batchId}`,
    ]);
    expect(knowledgeGlobalSourceCacheTag(sourceId)).toBe(`knowledge:global:source:${sourceId}`);
    expect(knowledgeGlobalBatchCacheTag(batchId)).toBe(`knowledge:global:batch:${batchId}`);
  });

  it("returns only the global tag when no resource identity is supplied", () => {
    expect(getKnowledgeCacheTags()).toEqual([KNOWLEDGE_GLOBAL_CACHE_TAG]);
  });
});

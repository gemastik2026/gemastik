import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  parseBackfillOptions,
  resolveLegacyKnowledgeSnapshot,
  runKnowledgeSnapshotBackfill,
  type KnowledgeSnapshotBackfillPorts,
  type LegacyResolverPorts,
  type LegacySourceRow,
} from "@/lib/knowledge/snapshots";

const storageDownload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    storage: { from: () => ({ download: storageDownload }) },
  }),
}));

const institutionId = "11111111-1111-4111-8111-111111111111";
const otherInstitutionId = "22222222-2222-4222-8222-222222222222";
const sourceId = "33333333-3333-4333-8333-333333333333";
const revisionId = "44444444-4444-4444-8444-444444444444";
const secondRevisionId = "55555555-5555-4555-8555-555555555555";

function fileSource(overrides: Partial<LegacySourceRow> = {}): LegacySourceRow {
  return { id: sourceId, institutionId, kind: "file", title: "Laporan", content_text: null, ...overrides };
}

function resolverPorts(overrides: Partial<LegacyResolverPorts> = {}): LegacyResolverPorts {
  return {
    listApprovedDrafts: async () => [],
    listPromotedWebRevisions: async () => [],
    listRevisions: async () => [],
    ...overrides,
  };
}

const storedFileResolution = {
  state: "stored" as const,
  sourceBucket: "knowledge-files" as const,
  sourcePath: "draft/final.md",
  markdown: null,
  revisionId,
  title: "Laporan",
};

describe("resolveLegacyKnowledgeSnapshot", () => {
  it("file picks the highest approved draft that has a final markdown path", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: fileSource() },
      resolverPorts({
        listApprovedDrafts: async () => [
          { institutionId, revisionId: secondRevisionId, finalMarkdownPath: "older.md", version: 1, createdAt: "2026-01-02T00:00:00Z" },
          { institutionId, revisionId, finalMarkdownPath: "newer.md", version: 2, createdAt: "2026-01-01T00:00:00Z" },
        ],
      }),
    );
    expect(resolution).toEqual({
      state: "stored",
      sourceBucket: "knowledge-files",
      sourcePath: "newer.md",
      markdown: null,
      revisionId,
      title: "Laporan",
    });
  });

  it("file returns NO_APPROVED_FILE_RESULT when no approved draft has a markdown path", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: fileSource() },
      resolverPorts({
        listApprovedDrafts: async () => [
          { institutionId, revisionId: null, finalMarkdownPath: null, version: 3, createdAt: "2026-01-02T00:00:00Z" },
        ],
      }),
    );
    expect(resolution).toEqual({ state: "content_unavailable", reason: "NO_APPROVED_FILE_RESULT" });
  });

  it("text serializes content_text after canonical newline normalization", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      {
        institutionId,
        sourceId,
        source: { id: sourceId, institutionId, kind: "text", title: "Catatan", content_text: "Baris 1\r\nBaris 2\rBaris 3" },
      },
      resolverPorts({
        listRevisions: async () => [
          { institutionId, id: revisionId, revisionNumber: 1, titleSnapshot: null, storageBucket: null, storagePath: null, createdAt: "2026-01-01T00:00:00Z" },
        ],
      }),
    );
    expect(resolution).toEqual({
      state: "stored",
      sourceBucket: null,
      sourcePath: null,
      markdown: "Baris 1\nBaris 2\nBaris 3",
      revisionId,
      title: "Catatan",
    });
  });

  it("text returns EMPTY_TEXT for blank content", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: { id: sourceId, institutionId, kind: "text", title: "Kosong", content_text: "  \r\n " } },
      resolverPorts(),
    );
    expect(resolution).toEqual({ state: "content_unavailable", reason: "EMPTY_TEXT" });
  });

  it("web picks the promoted item revision and returns its normalized storage key", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: { id: sourceId, institutionId, kind: "web", title: "Halaman", content_text: null } },
      resolverPorts({
        listPromotedWebRevisions: async () => [
          { institutionId, promotedRevisionId: revisionId, normalizedStorageKey: "scrape/normalized.md", createdAt: "2026-01-02T00:00:00Z" },
        ],
      }),
    );
    expect(resolution).toEqual({
      state: "stored",
      sourceBucket: "web-scrape-files",
      sourcePath: "scrape/normalized.md",
      markdown: null,
      revisionId,
      title: "Halaman",
    });
  });

  it("web returns NO_PROMOTED_WEB_RESULT without a kept revision", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: { id: sourceId, institutionId, kind: "web", title: "Halaman", content_text: null } },
      resolverPorts({ listPromotedWebRevisions: async () => [] }),
    );
    expect(resolution).toEqual({ state: "content_unavailable", reason: "NO_PROMOTED_WEB_RESULT" });
  });

  it("url uses an already-stored complete revision, highest by number then creation time", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: { id: sourceId, institutionId, kind: "url", title: "Halaman URL", content_text: null } },
      resolverPorts({
        listRevisions: async () => [
          { institutionId, id: secondRevisionId, revisionNumber: 2, titleSnapshot: "Tersimpan v2", storageBucket: "knowledge-files", storagePath: "stored/2.md", createdAt: "2026-01-02T00:00:00Z" },
          { institutionId, id: revisionId, revisionNumber: 3, titleSnapshot: "Tersimpan v3", storageBucket: "knowledge-files", storagePath: "stored/3.md", createdAt: "2026-01-01T00:00:00Z" },
        ],
      }),
    );
    expect(resolution).toEqual({
      state: "stored",
      sourceBucket: "knowledge-files",
      sourcePath: "stored/3.md",
      markdown: null,
      revisionId,
      title: "Tersimpan v3",
    });
  });

  it("url returns NO_STORED_URL_RESULT when no complete revision exists", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: { id: sourceId, institutionId, kind: "url", title: "Halaman URL", content_text: null } },
      resolverPorts({
        listRevisions: async () => [
          { institutionId, id: revisionId, revisionNumber: 1, titleSnapshot: null, storageBucket: null, storagePath: null, createdAt: "2026-01-01T00:00:00Z" },
        ],
      }),
    );
    expect(resolution).toEqual({ state: "content_unavailable", reason: "NO_STORED_URL_RESULT" });
  });

  it("rejects a source row belonging to another institution", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: { id: sourceId, institutionId: otherInstitutionId, kind: "file", title: "Asing", content_text: null } },
      resolverPorts(),
    );
    expect(resolution).toEqual({ state: "content_unavailable", reason: "NO_APPROVED_FILE_RESULT" });
  });

  it("rejects candidate rows that belong to another institution", async () => {
    const resolution = await resolveLegacyKnowledgeSnapshot(
      { institutionId, sourceId, source: fileSource() },
      resolverPorts({
        listApprovedDrafts: async () => [
          { institutionId: otherInstitutionId, revisionId, finalMarkdownPath: "foreign.md", version: 9, createdAt: "2026-01-02T00:00:00Z" },
        ],
      }),
    );
    expect(resolution).toEqual({ state: "content_unavailable", reason: "NO_APPROVED_FILE_RESULT" });
  });

  it("keeps parser, fetch, and index machinery out of the resolver ports", async () => {
    const resolver = resolverPorts();
    const methodNames = Object.keys(resolver).sort();
    expect(methodNames).toEqual(["listApprovedDrafts", "listPromotedWebRevisions", "listRevisions"]);
    for (const name of methodNames) {
      expect(typeof resolver[name as keyof LegacyResolverPorts]).toBe("function");
      expect(/parse|fetch|index/i.test(name)).toBe(false);
    }
  });
});

function commandPorts(overrides: Partial<KnowledgeSnapshotBackfillPorts> = {}): KnowledgeSnapshotBackfillPorts {
  return {
    listSources: async () => [],
    resolve: async () => ({ state: "content_unavailable", reason: "NO_STORED_URL_RESULT" }),
    download: async () => null,
    upload: async () => undefined,
    backfill: async () => true,
    finalize: async () => undefined,
    record: async () => undefined,
    ...overrides,
  };
}

describe("runKnowledgeSnapshotBackfill", () => {
  it("inventory is read-only and counts stored and unavailable sources", async () => {
    const upload = vi.fn();
    const download = vi.fn();
    const summary = await runKnowledgeSnapshotBackfill(
      { mode: "inventory", batchSize: 100 },
      commandPorts({
        listSources: async () => [
          { ...fileSource() },
          { ...fileSource(), id: secondRevisionId, kind: "text", content_text: "Teks" },
        ],
        resolve: async ({ source }) => {
          if (source.kind === "file") return storedFileResolution;
          return { state: "content_unavailable", reason: "EMPTY_TEXT" };
        },
        upload,
        download,
      }),
    );
    expect(summary).toEqual({
      total: 2,
      stored: 1,
      contentUnavailable: 1,
      createdObjects: 0,
      conflicts: 0,
      failed: 0,
    });
    expect(upload).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it("apply downloads, uploads the canonical snapshot, backfills, then finalizes", async () => {
    const bytes = new TextEncoder().encode("# Hasil\r\n");
    const checksum = createHash("sha256").update(new TextEncoder().encode("# Hasil\n")).digest("hex");
    const calls: string[] = [];
    const summary = await runKnowledgeSnapshotBackfill(
      { mode: "apply", batchSize: 100 },
      commandPorts({
        listSources: async () => [{ ...fileSource() }],
        resolve: async () => storedFileResolution,
        download: async ({ path }) => {
          calls.push("download:" + path);
          return path === "draft/final.md" ? bytes : null;
        },
        upload: async ({ path }) => {
          calls.push("upload:" + path);
        },
        backfill: async (input) => {
          calls.push("backfill:" + input.path);
          return true;
        },
        finalize: async ({ sourceId: sid }) => {
          calls.push("finalize:" + sid);
        },
      }),
    );
    expect(summary).toEqual({
      total: 1,
      stored: 1,
      contentUnavailable: 0,
      createdObjects: 1,
      conflicts: 0,
      failed: 0,
    });
    expect(calls).toEqual([
      "download:draft/final.md",
      `download:${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `upload:${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `backfill:${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`,
      `finalize:${sourceId}`,
    ]);
  });

  it("replay reuses the existing destination object and creates no new object", async () => {
    const bytes = new TextEncoder().encode("# Hasil\n");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const destPath = `${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    const upload = vi.fn();
    const summary = await runKnowledgeSnapshotBackfill(
      { mode: "apply", batchSize: 100 },
      commandPorts({
        listSources: async () => [{ ...fileSource() }],
        resolve: async () => storedFileResolution,
        download: async ({ path }) => (path === destPath ? bytes : path === "draft/final.md" ? bytes : null),
        upload,
        backfill: async () => false,
      }),
    );
    expect(summary).toMatchObject({ createdObjects: 0, conflicts: 0, failed: 0 });
    expect(upload).not.toHaveBeenCalled();
  });

  it("verify reports a checksum mismatch with only safe identifiers", async () => {
    const bytes = new TextEncoder().encode("# Hasil\n");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const destPath = `${institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    const records: unknown[] = [];
    const summary = await runKnowledgeSnapshotBackfill(
      { mode: "verify", batchSize: 100 },
      commandPorts({
        listSources: async () => [{ ...fileSource() }],
        resolve: async () => storedFileResolution,
        download: async ({ path }) => (path === "draft/final.md" ? bytes : path === destPath ? new TextEncoder().encode("# Rusak\n") : null),
        record: async (input) => {
          records.push(input);
        },
      }),
    );
    expect(summary).toMatchObject({ conflicts: 1, failed: 0 });
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual({
      institutionId,
      sourceId,
      revisionId,
      code: "SNAPSHOT_CHECKSUM_MISMATCH",
    });
    expect(Object.keys(records[0] as Record<string, unknown>).sort()).toEqual(["code", "institutionId", "revisionId", "sourceId"]);
  });
});

describe("parseBackfillOptions", () => {
  it("parses a valid mode and flags", () => {
    expect(parseBackfillOptions(["apply", `--institution-id=${institutionId}`, "--batch-size=50", `--after-source-id=${sourceId}`])).toEqual({
      mode: "apply",
      institutionId,
      batchSize: 50,
      afterSourceId: sourceId,
    });
  });

  it("defaults batch size to 100", () => {
    expect(parseBackfillOptions(["inventory"])).toEqual({
      mode: "inventory",
      institutionId: undefined,
      batchSize: 100,
      afterSourceId: undefined,
    });
  });

  it("rejects an unknown mode", () => {
    expect(() => parseBackfillOptions(["watch"])).toThrow("Usage: backfill:knowledge-snapshots <inventory|apply|verify>");
  });
});

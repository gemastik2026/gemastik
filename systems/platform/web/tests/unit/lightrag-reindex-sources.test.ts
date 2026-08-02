import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import {
  reloadKnowledgeDocument,
  reloadWebCandidate,
  reloadAttachment,
  type SourceRow,
} from "@/lib/lightrag/reindex-sources";

const IDS = {
  source: "00000000-0000-4000-8000-000000000002",
  revision: "00000000-0000-4000-8000-000000000003",
  attachment: "00000000-0000-4000-8000-000000000004",
  conversation: "00000000-0000-4000-8000-000000000005",
};

const checksum = (content: string) => createHash("sha256").update(content).digest("hex");

function mockStorage(data: Uint8Array | null = new Uint8Array([1, 2, 3])) {
  const blob = data ? new Blob([Buffer.from(data)]) : null;
  return {
    from: () => ({
      download: vi.fn(async () => ({ data: blob, error: data ? null : new Error("not found") })),
      upload: vi.fn(),
    }),
  } as unknown as SupabaseClient<Database>["storage"];
}

function mockSelect(row: Record<string, unknown> | null) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          single: vi.fn(async () => ({ data: row, error: null })),
        }),
      }),
    }),
    rpc: () => vi.fn(),
    storage: mockStorage(),
  } as unknown as SupabaseClient<Database>;
}

function mockDbWithStorage(data: Uint8Array | null = new Uint8Array([1, 2, 3])) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          single: vi.fn(async () => ({ data: null, error: new Error("no row") })),
        }),
      }),
      update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
    }),
    rpc: () => vi.fn(),
    storage: mockStorage(data),
  } as unknown as SupabaseClient<Database>;
}

describe("reloadKnowledgeDocument", () => {
  const content = "test content";
  const contentBytes = new TextEncoder().encode(content);
  const contentHash = checksum(content);

  it("reloads file kind from storage and validates checksum", async () => {
    const db = mockDbWithStorage(contentBytes) as SupabaseClient<Database> & {
      storage: ReturnType<typeof mockStorage>;
    };
    const source: SourceRow = {
      id: IDS.source,
      knowledge_space_id: "global",
      kind: "file",
      storage_path: `global/${IDS.source}/original/file.pdf`,
      content_text: null,
      source_url: null,
      mime_type: "application/pdf",
    };
    const result = await reloadKnowledgeDocument(db, source, contentHash);
    expect(result.checksum).toBe(contentHash);
    expect(result.mediaType).toBe("application/pdf");
  });

  it("reloads text kind from inline content", async () => {
    const db = mockDbWithStorage(contentBytes) as SupabaseClient<Database>;
    const source: SourceRow = {
      id: IDS.source,
      knowledge_space_id: "global",
      kind: "text",
      storage_path: null,
      content_text: content,
      source_url: null,
      mime_type: "text/plain",
    };
    const result = await reloadKnowledgeDocument(db, source, contentHash);
    expect(result.checksum).toBe(contentHash);
    expect(result.mediaType).toBe("text/plain");
  });

  it("rejects text kind with empty content", async () => {
    const db = mockDbWithStorage(contentBytes) as SupabaseClient<Database>;
    const source: SourceRow = {
      id: IDS.source,
      knowledge_space_id: "global",
      kind: "text",
      storage_path: null,
      content_text: null,
      source_url: null,
      mime_type: "text/plain",
    };
    await expect(reloadKnowledgeDocument(db, source, contentHash)).rejects.toThrow();
  });

  it("rejects file kind checksum mismatch", async () => {
    const db = mockDbWithStorage(contentBytes) as SupabaseClient<Database>;
    const source: SourceRow = {
      id: IDS.source,
      knowledge_space_id: "global",
      kind: "file",
      storage_path: `global/${IDS.source}/original/file.pdf`,
      content_text: null,
      source_url: null,
      mime_type: "application/pdf",
    };
    const wrongHash = "a".repeat(64);
    await expect(reloadKnowledgeDocument(db, source, wrongHash)).rejects.toThrow();
  });
});

describe("reloadWebCandidate", () => {
  it("resolves the linked result's verified normalized markdown manifest from web_scrape_result_artifacts", async () => {
    const content = "web content";
    const contentBytes = new TextEncoder().encode(content);
    const contentHash = checksum(content);
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                single: vi.fn(async () => ({
                data: {
                  knowledge_space_id: "global",
                  result_id: IDS.revision,
                  format: "markdown",
                  storage_key: "job/result/normalized.md",
                  media_type: "text/markdown",
                  checksum: contentHash,
                },
                error: null,
                })),
              }),
            }),
          }),
        }),
      }),
      storage: mockStorage(contentBytes),
    } as unknown as SupabaseClient<Database>;
    const result = await reloadWebCandidate(db, IDS.revision);
    expect(result.checksum).toBe(contentHash);
    expect(result.mediaType).toBe("text/markdown");
  });

  it("fails when the linked result has no normalized markdown manifest", async () => {
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                single: vi.fn(async () => ({
                data: null,
                error: new Error("WEB_SCRAPE_MARKDOWN_ARTIFACT_MISSING"),
                })),
              }),
            }),
          }),
        }),
      }),
      storage: mockStorage(),
    } as unknown as SupabaseClient<Database>;
    await expect(reloadWebCandidate(db, IDS.revision)).rejects.toThrow();
  });

  it("rejects a manifest whose stored bytes do not match the recorded checksum", async () => {
    const contentBytes = new TextEncoder().encode("web content");
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                single: vi.fn(async () => ({
                data: {
                  knowledge_space_id: "global",
                  result_id: IDS.revision,
                  format: "markdown",
                  storage_key: "job/result/normalized.md",
                  media_type: "text/markdown",
                  checksum: "a".repeat(64),
                },
                error: null,
                })),
              }),
            }),
          }),
        }),
      }),
      storage: mockStorage(contentBytes),
    } as unknown as SupabaseClient<Database>;
    await expect(reloadWebCandidate(db, IDS.revision)).rejects.toThrow();
  });
});

describe("reloadAttachment", () => {
  it("fails when attachment not found", async () => {
    const db = mockSelect(null);
    await expect(reloadAttachment(db, IDS.attachment, "test-secret")).rejects.toThrow();
  });
});

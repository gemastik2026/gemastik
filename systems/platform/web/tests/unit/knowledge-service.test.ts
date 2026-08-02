import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTextSource, createUrlSource, type TextSourcePorts, type UrlSourcePorts } from "@/lib/knowledge/service";
import { promoteCandidate, type ModerationPorts } from "@/lib/web-scraping/moderation";
import { createKnowledgeSnapshot } from "@/lib/knowledge/snapshots";
import { extractedKnowledgeToMarkdown } from "@/lib/knowledge/extract";

const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const institutionId = "11111111-1111-4111-8111-111111111111";
const sourceId = "22222222-2222-4222-8222-222222222222";
const revisionId = "33333333-3333-4333-8333-333333333333";
const jobId = "44444444-4444-4444-8444-444444444444";

const canonicalText = "Konten sumber teks";
const textChecksum = createHash("sha256").update(canonicalText).digest("hex");

function textPorts(overrides: Partial<TextSourcePorts> = {}): TextSourcePorts {
  return {
    assertAccess: async () => undefined,
    upload: async () => undefined,
    create: async () => ({ source_id: sourceId, revision_id: revisionId, job_id: jobId }),
    remove: async () => undefined,
    logCleanupFailure: async () => undefined,
    ...overrides,
  };
}

const remoteHtml = "<html><head><title>Halaman Berita</title></head><body><main><h1>Halaman Berita</h1><p>Isi berita utama.</p></main></body></html>";
const extractedMarkdown = extractedKnowledgeToMarkdown({
  title: "Halaman Berita",
  sections: [
    { heading: "Halaman Berita", text: "Isi berita utama.", reference: "https://example.go.id/berita" },
  ],
});

function urlPorts(overrides: Partial<UrlSourcePorts> = {}): UrlSourcePorts {
  return {
    assertAccess: async () => undefined,
    fetch: async () => ({
      finalUrl: "https://example.go.id/berita",
      contentType: "text/html" as const,
      bytes: new TextEncoder().encode(remoteHtml),
    }),
    extract: async (input) => ({
      title: "Halaman Berita",
      sections: [{ heading: "Halaman Berita", text: "Isi berita utama.", reference: input.finalUrl ?? "" }],
    }),
    upload: async () => undefined,
    create: async () => ({ source_id: sourceId, revision_id: revisionId, job_id: jobId }),
    remove: async () => undefined,
    logCleanupFailure: async () => undefined,
    ...overrides,
  };
}

let uuids: string[] = [];
beforeEach(() => {
  uuids = [sourceId, revisionId];
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => uuids.shift() ?? revisionId);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("createTextSource", () => {
  it("uploads the canonical text snapshot once before the create RPC", async () => {
    const calls: string[] = [];
    const result = await createTextSource({
      actorId,
      institutionId,
      title: "Sumber teks",
      text: canonicalText,
    }, textPorts({
      assertAccess: async () => { calls.push("access"); },
      upload: async () => { calls.push("upload"); },
      create: async () => { calls.push("rpc"); return { source_id: sourceId, revision_id: revisionId, job_id: jobId }; },
    }));

    expect(calls).toEqual(["access", "upload", "rpc"]);
    expect(result).toMatchObject({ sourceId, revisionId, jobId });
  });

  it("creates a complete snapshot revision for the canonical text", async () => {
    const uploaded: Array<{ bucket: string; path: string }> = [];
    const expected = createKnowledgeSnapshot({
      institutionId,
      sourceId,
      revisionId,
      markdown: canonicalText,
    });
    const result = await createTextSource({
      actorId,
      institutionId,
      title: "Sumber teks",
      text: canonicalText,
    }, textPorts({
      upload: async ({ bucket, path }) => { uploaded.push({ bucket, path }); },
    }));

    expect(result).toMatchObject({ sourceId, revisionId, jobId });
    expect(uploaded).toEqual([{ bucket: "knowledge-files", path: expected.path }]);
    expect(expected.checksum).toBe(textChecksum);
  });

  it("compensates the uploaded snapshot when the create RPC fails", async () => {
    const removed: Array<{ bucket: string; path: string }> = [];
    const expected = createKnowledgeSnapshot({
      institutionId,
      sourceId,
      revisionId,
      markdown: canonicalText,
    });
    await expect(createTextSource({
      actorId,
      institutionId,
      title: "Sumber teks",
      text: canonicalText,
    }, textPorts({
      create: async () => { throw new Error("create failed"); },
      remove: async (object) => { removed.push(object); },
    }))).rejects.toThrow("create failed");

    expect(removed).toEqual([{ bucket: "knowledge-files", path: expected.path }]);
  });
});

describe("createUrlSource", () => {
  it("fetches and extracts the URL exactly once before snapshot creation", async () => {
    const fetch = vi.fn(async () => ({
      finalUrl: "https://example.go.id/berita",
      contentType: "text/html" as const,
      bytes: new TextEncoder().encode(remoteHtml),
    }));
    const extract = vi.fn(async () => ({
      title: "Halaman Berita",
      sections: [{ heading: "Halaman Berita", text: "Isi berita utama.", reference: "https://example.go.id/berita" }],
    }));
    const result = await createUrlSource({
      actorId,
      institutionId,
      title: "Berita",
      url: "https://example.go.id/berita",
    }, urlPorts({ fetch, extract }));

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ sourceId, revisionId, jobId });
  });

  it("creates the snapshot from the extracted canonical Markdown", async () => {
    const uploaded: Array<{ path: string }> = [];
    const expected = createKnowledgeSnapshot({
      institutionId,
      sourceId,
      revisionId,
      markdown: extractedMarkdown,
    });
    const result = await createUrlSource({
      actorId,
      institutionId,
      title: "Berita",
      url: "https://example.go.id/berita",
    }, urlPorts({
      upload: async ({ path }) => { uploaded.push({ path }); },
    }));

    expect(result).toMatchObject({ sourceId, revisionId, jobId });
    expect(uploaded).toEqual([{ path: expected.path }]);
  });

  it("creates neither a source nor revision when fetching fails", async () => {
    const create = vi.fn();
    await expect(createUrlSource({
      actorId,
      institutionId,
      title: "Berita",
      url: "https://example.go.id/berita",
    }, urlPorts({
      fetch: async () => { throw new Error("URL_PRIVATE_ADDRESS"); },
      create,
    }))).rejects.toThrow("URL_PRIVATE_ADDRESS");

    expect(create).not.toHaveBeenCalled();
  });
});

describe("promoteCandidate web promotion", () => {
  const candidate = {
    originalStorageKey: "orig/key.pdf",
    normalizedStorageKey: "norm/key.md",
    derivativeStorageKey: null,
    mediaType: "text/markdown",
    rawChecksum: "0".repeat(64),
    normalizedChecksum: textChecksum,
    byteSize: canonicalText.length,
  };
  const normalizedMarkdownBytes = new TextEncoder().encode(canonicalText);

  function webPorts(overrides: Partial<ModerationPorts> = {}): ModerationPorts {
    return {
      resolveSource: async () => ({ sourceId }),
      getObject: async () => ({ body: normalizedMarkdownBytes, contentType: "text/markdown" }),
      putSnapshot: async () => undefined,
      removeSnapshot: async () => undefined,
      prepare: async () => ({ sourceId, revisionId, jobId }),
      indexRevision: async () => ({ activated: true, mappings: [] }),
      completeKeep: async () => undefined,
      ...overrides,
    };
  }

  it("promotes the normalized object as the immutable snapshot", async () => {
    const getObject = vi.fn(async () => ({ body: normalizedMarkdownBytes, contentType: "text/markdown" }));
    const putSnapshot = vi.fn();
    const prepare = vi.fn(async () => ({ sourceId, revisionId, jobId }));
    const completeKeep = vi.fn();
    const indexRevision = vi.fn(async () => ({ activated: true, mappings: [] }));

    await promoteCandidate({
      actorId,
      institutionId,
      candidateRevisionId: revisionId,
      workerId: "worker-1",
      configTargetAgentId: actorId,
      workspaceSecret: "secret",
      artifact: candidate,
      bytes: new Uint8Array(),
      mediaType: "text/markdown",
      agentIds: [actorId],
    }, webPorts({ getObject, putSnapshot, prepare, indexRevision, completeKeep }), new AbortController().signal);

    expect(getObject).toHaveBeenCalledWith(candidate.normalizedStorageKey);
    expect(getObject).not.toHaveBeenCalledWith(candidate.originalStorageKey);
    expect(putSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      bucket: "knowledge-files",
      bytes: normalizedMarkdownBytes,
      upsert: false,
    }));
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({
      contentChecksum: candidate.normalizedChecksum,
    }));
    expect(indexRevision).toHaveBeenCalledWith(expect.objectContaining({
      bytes: normalizedMarkdownBytes,
      mediaType: "text/markdown",
    }));
    expect(completeKeep).toHaveBeenCalledWith(expect.objectContaining({
      targetPromotedRevisionId: revisionId,
    }));
  });

  it("skips completeKeep when activation is not achieved", async () => {
    const completeKeep = vi.fn();
    const indexRevision = vi.fn(async () => ({ activated: false, mappings: [] }));

    const result = await promoteCandidate({
      actorId,
      institutionId,
      candidateRevisionId: revisionId,
      workerId: "worker-1",
      configTargetAgentId: actorId,
      workspaceSecret: "secret",
      artifact: candidate,
      bytes: new Uint8Array(),
      mediaType: "text/markdown",
      agentIds: [actorId],
    }, webPorts({ indexRevision, completeKeep }), new AbortController().signal);

    expect(completeKeep).not.toHaveBeenCalled();
    expect(result).toMatchObject({ sourceId, revisionId });
  });
});

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createKnowledgeSnapshot,
  downloadVerifiedKnowledgeSnapshot,
  knowledgeRevisionSnapshotPath,
} from "@/lib/knowledge/snapshots";
import {
  saveKnowledgeSourceRevision,
  type KnowledgeEditingPorts,
  type SaveKnowledgeSourceInput,
} from "@/lib/knowledge/editing";
import {
  createPlatformKnowledgeContext,
  createWorkspaceKnowledgeContext,
  type KnowledgeSpace,
} from "@/lib/knowledge/context";

const storageDownload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    storage: { from: () => ({ download: storageDownload }) },
  }),
}));

const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const institutionId = "11111111-1111-4111-8111-111111111111";
const sourceId = "22222222-2222-4222-8222-222222222222";
const revisionId = "33333333-3333-4333-8333-333333333333";
const jobId = "44444444-4444-4444-8444-444444444444";
const context = createWorkspaceKnowledgeContext(
  {
    actor: {
      id: actorId,
      email: "editor@example.go.id",
      displayName: "Editor",
      globalRole: null,
      disabled: false,
      memberships: [
        {
          institutionId,
          institutionSlug: "editor-workspace",
          institutionName: "Editor Workspace",
          institutionLogoUrl: "",
          institutionStatus: "active",
          membershipStatus: "active",
          role: "institution_admin",
        },
      ],
    },
    membership: {
      institutionId,
      institutionSlug: "editor-workspace",
      institutionName: "Editor Workspace",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  },
  "editor-workspace",
);
const platformContext = createPlatformKnowledgeContext({
  id: actorId,
  email: "platform@example.go.id",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
});

const institutionSpace: KnowledgeSpace = {
  id: "50000000-0000-4000-8000-000000000001",
  ownerScope: "institution",
  institutionId,
  institutionSlug: "editor-workspace",
  institutionName: "Editor Workspace",
  institutionStatus: "active",
};

const input: SaveKnowledgeSourceInput = {
  context,
  sourceId,
  expectedEditVersion: 7,
  title: "Judul baru",
  markdown: "# Isi baru\n",
};

function editingPorts(overrides: Partial<KnowledgeEditingPorts> = {}): KnowledgeEditingPorts {
  return {
    assertAccess: async () => institutionSpace,
    upload: async () => undefined,
    save: async () => ({ revision_id: revisionId, edit_version: 8, job_id: jobId }),
    remove: async () => undefined,
    logCleanupFailure: async () => undefined,
    ...overrides,
  };
}

let uuids: string[] = [];
beforeEach(() => {
  storageDownload.mockReset();
  uuids = [revisionId];
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => uuids.shift() ?? revisionId);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("knowledge snapshots", () => {
  it("hashes canonical bytes and embeds every identity in the path", () => {
    const snapshot = createKnowledgeSnapshot({
      space: institutionSpace,
      sourceId,
      revisionId,
      markdown: "Baris 1\r\nBaris 2",
    });
    const expected = createHash("sha256").update("Baris 1\nBaris 2").digest("hex");

    expect(snapshot.checksum).toBe(expected);
    expect(snapshot.bytes).toEqual(new TextEncoder().encode("Baris 1\nBaris 2"));
    expect(snapshot.path).toBe(
      [institutionId, sourceId, "revisions", revisionId, expected + ".md"].join("/"),
    );
  });

  it("rejects malformed identifiers and checksums before making a path", () => {
    expect(() =>
      knowledgeRevisionSnapshotPath({
        space: institutionSpace,
        sourceId: "../tenant",
        revisionId,
        checksum: "a".repeat(64),
      }),
    ).toThrow();
  });

  it("rejects a downloaded object whose bytes do not match the revision checksum", async () => {
    const bytes = new TextEncoder().encode("# Snapshot lain\n");
    const otherChecksum = createHash("sha256").update(bytes).digest("hex");
    storageDownload.mockResolvedValue({ data: new Blob([bytes]), error: null });

    await expect(
      downloadVerifiedKnowledgeSnapshot({
        bucket: "knowledge-files",
        path: [institutionId, sourceId, "revisions", revisionId, otherChecksum + ".md"].join("/"),
        expectedChecksum: "0".repeat(64),
        sourceId,
      }),
    ).rejects.toThrow("SNAPSHOT_CHECKSUM_MISMATCH");
  });
});

describe("saveKnowledgeSourceRevision", () => {
  it("allows the same owner-scoped mutation from a platform context", async () => {
    const assertAccess = vi.fn(async () => institutionSpace);
    const result = await saveKnowledgeSourceRevision(
      { ...input, context: platformContext },
      editingPorts({ assertAccess }),
    );

    expect(result).toMatchObject({ revisionId, editVersion: 8, jobId, status: "indexing" });
    expect(assertAccess).toHaveBeenCalledWith({ context: platformContext, sourceId });
  });

  it("uploads once before calling the save RPC", async () => {
    const calls: string[] = [];
    let savedPath = "";
    let savedContext = context;
    const result = await saveKnowledgeSourceRevision(
      input,
      editingPorts({
        assertAccess: async () => {
          calls.push("access");
          return institutionSpace;
        },
        upload: async () => {
          calls.push("upload");
        },
        save: async ({ context: currentContext, path }) => {
          calls.push("rpc");
          savedContext = currentContext;
          savedPath = path;
          return { revision_id: revisionId, edit_version: 8, job_id: jobId };
        },
        remove: async () => {
          calls.push("remove");
        },
        logCleanupFailure: async () => {
          calls.push("log-cleanup");
        },
      }),
    );

    expect(calls).toEqual(["access", "upload", "rpc"]);
    expect(savedContext).toBe(context);
    expect(savedPath).toMatch(new RegExp(`^${institutionId}/${sourceId}/`));
    expect(result).toEqual({
      revisionId,
      editVersion: 8,
      jobId,
      status: "indexing",
    });
  });

  it("removes only the just-uploaded object after an RPC conflict", async () => {
    const removed: Array<{ bucket: string; path: string }> = [];
    const expectedPath = createKnowledgeSnapshot({
      space: institutionSpace,
      sourceId,
      revisionId,
      markdown: input.markdown,
    }).path;
    const result = await saveKnowledgeSourceRevision(
      input,
      editingPorts({
        save: async () => {
          throw Object.assign(new Error("VERSION_CONFLICT:9"), { code: "40001" });
        },
        remove: async (object) => {
          removed.push(object);
        },
      }),
    );

    expect(result).toEqual({
      error: {
        code: "VERSION_CONFLICT",
        message: "Konten berubah di sesi lain",
        currentEditVersion: 9,
      },
    });
    expect(removed).toEqual([{ bucket: "knowledge-files", path: expectedPath }]);
  });

  it("rejects invalid title or Markdown before uploading", async () => {
    const upload = vi.fn();
    const result = await saveKnowledgeSourceRevision(
      { ...input, markdown: "   " },
      editingPorts({ upload }),
    );

    expect(result).toEqual({
      error: { code: "VALIDATION", message: "Data yang dikirim tidak valid." },
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects a non-integer expected edit version before uploading", async () => {
    const upload = vi.fn();
    const result = await saveKnowledgeSourceRevision(
      { ...input, expectedEditVersion: -1 },
      editingPorts({ upload }),
    );

    expect(result).toMatchObject({ error: { code: "VALIDATION" } });
    expect(upload).not.toHaveBeenCalled();
  });

  it("maps a Storage upload failure without calling the save RPC", async () => {
    const save = vi.fn();
    const result = await saveKnowledgeSourceRevision(
      input,
      editingPorts({
        upload: async () => {
          throw new Error("object_exists");
        },
        save,
      }),
    );

    expect(result).toEqual({
      error: { code: "STORAGE", message: "Penyimpanan gagal." },
    });
    expect(save).not.toHaveBeenCalled();
  });

  it("compensates the uploaded object and maps a generic RPC failure", async () => {
    const removed: Array<{ bucket: string; path: string }> = [];
    const expectedPath = createKnowledgeSnapshot({
      space: institutionSpace,
      sourceId,
      revisionId,
      markdown: input.markdown,
    }).path;
    const result = await saveKnowledgeSourceRevision(
      input,
      editingPorts({
        save: async () => {
          throw new Error("unexpected database failure");
        },
        remove: async (object) => {
          removed.push(object);
        },
      }),
    );

    expect(result).toEqual({
      error: { code: "STORAGE", message: "Penyimpanan gagal." },
    });
    expect(removed).toEqual([{ bucket: "knowledge-files", path: expectedPath }]);
  });

  it("logs a cleanup failure with only stable identifiers", async () => {
    const logCleanupFailure = vi.fn();
    const result = await saveKnowledgeSourceRevision(
      input,
      editingPorts({
        save: async () => {
          throw new Error("unexpected database failure");
        },
        remove: async () => {
          throw new Error("remove failed");
        },
        logCleanupFailure,
      }),
    );

    expect(result).toMatchObject({ error: { code: "STORAGE" } });
    expect(logCleanupFailure).toHaveBeenCalledWith({
      code: "ORPHAN_SNAPSHOT_CLEANUP_FAILED",
      context,
      sourceId,
      revisionId,
    });
  });

  it("rejects inactive or cross-tenant sources before any upload", async () => {
    const upload = vi.fn();
    const result = await saveKnowledgeSourceRevision(
      input,
      editingPorts({
        assertAccess: async () => {
          throw new Error("Sumber tidak ditemukan.");
        },
        upload,
      }),
    );

    expect(result).toEqual({
      error: { code: "UNAVAILABLE", message: "Sumber tidak tersedia." },
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it("produces a new UUID and snapshot path for a repeated unchanged save", async () => {
    uuids = [revisionId, "99999999-9999-4999-8999-999999999999"];
    const uploads: string[] = [];
    const first = await saveKnowledgeSourceRevision(
      input,
      editingPorts({
        save: async ({ revisionId: rid }) => ({ revision_id: rid, edit_version: 8, job_id: jobId }),
        upload: async ({ path }) => {
          uploads.push(path);
        },
      }),
    );
    const second = await saveKnowledgeSourceRevision(
      input,
      editingPorts({
        save: async ({ revisionId: rid }) => ({ revision_id: rid, edit_version: 8, job_id: jobId }),
        upload: async ({ path }) => {
          uploads.push(path);
        },
      }),
    );

    expect(first).toEqual({ revisionId, editVersion: 8, jobId, status: "indexing" });
    expect(second).toEqual({
      revisionId: "99999999-9999-4999-8999-999999999999",
      editVersion: 8,
      jobId,
      status: "indexing",
    });
    expect(uploads).toHaveLength(2);
    expect(uploads[0]).not.toBe(uploads[1]);
  });
});

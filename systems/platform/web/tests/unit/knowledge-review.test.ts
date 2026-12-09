import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFileDraft, type FileDraftPorts } from "@/lib/knowledge/batches";
import { approveKnowledgeDraft, type ApproveKnowledgeDraftPorts } from "@/lib/knowledge/review";
import { createKnowledgeSnapshot } from "@/lib/knowledge/snapshots";
import {
  createPlatformKnowledgeContext,
  createWorkspaceKnowledgeContext,
  type KnowledgeSpace,
} from "@/lib/knowledge/context";

const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const sourceId = "22222222-2222-4222-8222-222222222222";
const draftId = "33333333-3333-4333-8333-333333333333";
const revisionId = "44444444-4444-4444-8444-444444444444";
const jobId = "55555555-5555-4555-8555-555555555555";
const institutionId = "11111111-1111-4111-8111-111111111111";

const approvedMarkdown = "# Hasil disetujui\n";
const approvedChecksum = createHash("sha256").update(approvedMarkdown).digest("hex");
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

const space: KnowledgeSpace = {
  id: "60000000-0000-4000-8000-000000000001",
  ownerScope: "institution",
  institutionId,
  institutionSlug: "editor-workspace",
  institutionName: "Editor Workspace",
  institutionStatus: "active",
};

function fileDraftPorts(overrides: Partial<FileDraftPorts> = {}): FileDraftPorts {
  return {
    assertAccess: async () => undefined,
    createDraft: async () => ({ sourceId, draftId, jobId }),
    countSourceRevisions: async () => 0,
    ...overrides,
  };
}

function approvalPorts(
  overrides: Partial<ApproveKnowledgeDraftPorts> = {},
): ApproveKnowledgeDraftPorts {
  return {
    assertAccess: async () => space,
    readLinkage: async () => ({ revisionId: null, version: 2, title: "Judul draft" }),
    upload: async () => undefined,
    approve: async () => ({ revision_id: revisionId, edit_version: 1, job_id: jobId }),
    remove: async () => undefined,
    logCleanupFailure: async () => undefined,
    ...overrides,
  };
}

let uuids: string[] = [];
beforeEach(() => {
  uuids = [revisionId];
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => uuids.shift() ?? revisionId);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("createFileDraft", () => {
  it("creates a draft and parse job with no Knowledge revision", async () => {
    const draft = await createFileDraft(
      {
        context,
        title: "Hasil disetujui",
        mimeType: "text/markdown",
        byteSize: 32,
        contentChecksum: approvedChecksum,
        storagePath: `${institutionId}/${sourceId}/original/fixture.md`,
      },
      fileDraftPorts(),
    );

    expect(draft).toMatchObject({ sourceId, draftId, jobId });
    expect(draft.revisionId).toBeNull();
    expect(draft).not.toBeNull();
  });

  it("creates no Knowledge revision for a source with no revisions", async () => {
    const ports = fileDraftPorts({
      countSourceRevisions: async () => 0,
    });
    const draft = await createFileDraft(
      {
        context,
        title: "Hasil disetujui",
        mimeType: "text/markdown",
        byteSize: 32,
        contentChecksum: approvedChecksum,
        storagePath: `${institutionId}/${sourceId}/original/fixture.md`,
      },
      ports,
    );

    expect(await ports.countSourceRevisions(draft.sourceId)).toBe(0);
  });
});

describe("approveKnowledgeDraft", () => {
  it("uploads the immutable snapshot before the approval RPC", async () => {
    const calls: string[] = [];
    let approvedPath = "";
    let approvedContext = context;
    const result = await approveKnowledgeDraft(
      {
        context,
        sourceId,
        draftId,
        expectedVersion: 2,
        markdown: approvedMarkdown,
      },
      approvalPorts({
        assertAccess: async () => {
          calls.push("access");
          return space;
        },
        readLinkage: async () => {
          calls.push("linkage");
          return { revisionId: null, version: 2, title: "Judul draft" };
        },
        upload: async () => {
          calls.push("upload");
        },
        approve: async ({ context: currentContext, path }) => {
          calls.push("rpc");
          approvedContext = currentContext;
          approvedPath = path;
          return { revision_id: revisionId, edit_version: 1, job_id: jobId };
        },
      }),
    );

    expect(calls).toEqual(["access", "linkage", "upload", "rpc"]);
    expect(approvedContext).toBe(context);
    expect(approvedPath).toMatch(new RegExp(`^${institutionId}/${sourceId}/`));
    expect(result).toMatchObject({
      revisionId,
      editVersion: 1,
      jobId,
      status: "indexing",
      checksum: approvedChecksum,
    });
  });

  it("uses the existing draft revision linkage when one is present", async () => {
    const approve = vi.fn(async () => ({
      revision_id: "66666666-6666-4666-8666-666666666666",
      edit_version: 1,
      job_id: jobId,
    }));
    const approved = await approveKnowledgeDraft(
      {
        context,
        sourceId,
        draftId,
        expectedVersion: 2,
        markdown: approvedMarkdown,
      },
      approvalPorts({
        readLinkage: async () => ({
          revisionId: "66666666-6666-4666-8666-666666666666",
          version: 2,
          title: "Judul draft",
        }),
        approve,
      }),
    );

    expect(approved.revisionId).toBe("66666666-6666-4666-8666-666666666666");
    expect(approve).toHaveBeenCalledWith(
      expect.objectContaining({
        revisionId: "66666666-6666-4666-8666-666666666666",
      }),
    );
  });

  it("compensates only the just-uploaded snapshot after an RPC conflict", async () => {
    const removed: Array<{ bucket: string; path: string }> = [];
    const expectedPath = createKnowledgeSnapshot({
      space,
      sourceId,
      revisionId,
      markdown: approvedMarkdown,
    }).path;
    await expect(
      approveKnowledgeDraft(
        {
          context,
          sourceId,
          draftId,
          expectedVersion: 2,
          markdown: approvedMarkdown,
        },
        approvalPorts({
          approve: async () => {
            throw new Error("VERSION_CONFLICT:9");
          },
          remove: async (object) => {
            removed.push(object);
          },
        }),
      ),
    ).rejects.toThrow("VERSION_CONFLICT:9");

    expect(removed).toEqual([{ bucket: "knowledge-files", path: expectedPath }]);
  });

  it("returns the prior job on a duplicate approval", async () => {
    const approved = await approveKnowledgeDraft(
      {
        context: platformContext,
        sourceId,
        draftId,
        expectedVersion: 2,
        markdown: approvedMarkdown,
      },
      approvalPorts({
        approve: async () => ({ revision_id: revisionId, edit_version: 1, job_id: jobId }),
      }),
    );

    expect(approved).toMatchObject({ revisionId, jobId, editVersion: 1 });
  });
});

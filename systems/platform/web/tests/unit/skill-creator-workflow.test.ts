import { describe, expect, it, vi } from "vitest";
import {
  CreatorWorkflowError,
  loadCurrentCreatorWorkflow,
  loadPinnedCreatorWorkflow,
  type CreatorWorkflowRepository,
} from "@/lib/skill-creator/workflow";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { platformScope } from "@/lib/resources/scope";
import { loadRevisionBytes } from "@/lib/skills/repository";
import type { SkillRepository } from "@/lib/skills/repository";
import type { StoredSkillRevision } from "@/lib/skills/types";

const skillId = "00000000-0000-4000-8000-0000000000c1";
const packageId = "00000000-0000-4000-8000-0000000000c2";
const revisionId = "00000000-0000-4000-8000-0000000000c3";
const fileId = "00000000-0000-4000-8000-0000000000c4";

const markdown = `---
name: system-internal-skill-creator-workflow-20260801
description: Controls the platform AI Skill Creator workflow.
---
Coordinate revision of an Agent Skill package.
`;

const systemRow = {
  skillId,
  revisionId,
  publicationStatus: "published" as const,
  archivedAt: null as string | null,
};

function revision(
  overrides: Partial<StoredSkillRevision> = {},
  storageKey = `inline+base64:${Buffer.from(markdown).toString("base64")}`,
): StoredSkillRevision {
  const bytes = new TextEncoder().encode(markdown);
  const checksum = sha256(bytes);
  return {
    skillId,
    packageId,
    revisionId,
    rootChecksum: rootChecksum([{ path: "SKILL.md", checksum, byteSize: bytes.byteLength }]),
    source: "migration",
    specFlavor: "generic",
    validation: { status: "valid", errors: [], warnings: [] },
    files: [{
      id: fileId,
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: bytes.byteLength,
      checksum,
      isText: true,
      text: markdown,
      stagedFileToken: null,
      storageKey,
    }],
    ...overrides,
  };
}

function repository(options?: {
  workflow?: { skillId: string; revisionId: string; publicationStatus: "published" | "unpublished"; archivedAt: string | null } | null;
  revisions?: Map<string, StoredSkillRevision>;
}): CreatorWorkflowRepository {
  const workflow = options?.workflow === undefined ? systemRow : options.workflow;
  const revisions = options?.revisions ?? new Map([[revisionId, revision()]]);
  return {
    findSystemWorkflow: vi.fn(async () => workflow),
    loadRevision: vi.fn(async (input: Parameters<SkillRepository["loadRevision"]>[0]) => {
      const found = revisions.get(input.revisionId);
      return found ?? null;
    }),
  };
}

describe("Skill Creator workflow loader", () => {
  it("loads the current workflow by system role rather than by name", async () => {
    const repo = repository();
    const workflow = await loadCurrentCreatorWorkflow(repo);
    expect(repo.findSystemWorkflow).toHaveBeenCalled();
    expect(workflow).toEqual(expect.objectContaining({
      skillId,
      revisionId,
      rootChecksum: expect.any(String),
      instructions: "Coordinate revision of an Agent Skill package.",
      files: [
        expect.objectContaining({
          path: "SKILL.md",
          origin: { kind: "stored", fileId, checksum: expect.any(String) },
        }),
      ],
    }));
  });

  it("rejects a missing system workflow", async () => {
    const repo = repository({ workflow: null });
    await expect(loadCurrentCreatorWorkflow(repo)).rejects.toBeInstanceOf(CreatorWorkflowError);
    await expect(loadCurrentCreatorWorkflow(repo)).rejects.toMatchObject({ code: "CREATOR_WORKFLOW_MISSING" });
  });

  it("rejects an unpublished system workflow", async () => {
    const repo = repository({
      workflow: { skillId, revisionId, publicationStatus: "unpublished", archivedAt: null },
    });
    await expect(loadCurrentCreatorWorkflow(repo)).rejects.toMatchObject({ code: "CREATOR_WORKFLOW_UNPUBLISHED" });
  });

  it("rejects an archived system workflow", async () => {
    const repo = repository({
      workflow: { skillId, revisionId, publicationStatus: "published", archivedAt: "2026-08-01T00:00:00.000Z" },
    });
    await expect(loadCurrentCreatorWorkflow(repo)).rejects.toMatchObject({ code: "CREATOR_WORKFLOW_ARCHIVED" });
  });

  it("treats a workflow outside the platform scope as missing", async () => {
    const repo = repository({ workflow: null });
    await expect(loadCurrentCreatorWorkflow(repo)).rejects.toMatchObject({ code: "CREATOR_WORKFLOW_MISSING" });
  });

  it("rejects a workflow whose revision is not valid", async () => {
    const repo = repository({
      revisions: new Map([[revisionId, revision({ validation: { status: "warning", errors: [], warnings: [] } })]]),
    });
    await expect(loadCurrentCreatorWorkflow(repo)).rejects.toMatchObject({ code: "CREATOR_WORKFLOW_INVALID" });
  });

  it("rejects a workflow without exactly one text SKILL.md", async () => {
    const repo = repository({ revisions: new Map([[revisionId, revision({ files: [] })]]) });
    await expect(loadCurrentCreatorWorkflow(repo)).rejects.toMatchObject({ code: "CREATOR_WORKFLOW_INVALID" });
  });

  it("rejects a workflow whose SKILL.md cannot be projected", async () => {
    const bad = revision();
    bad.files = [{ ...bad.files[0], text: "not markdown" }];
    const repo = repository({ revisions: new Map([[revisionId, bad]]) });
    await expect(loadCurrentCreatorWorkflow(repo)).rejects.toMatchObject({ code: "CREATOR_WORKFLOW_INVALID" });
  });

  it("returns the exact pinned revision after the active pointer moves on", async () => {
    const pinned = revision({
      revisionId: "revision-old",
      files: revision().files.map((file) => ({
        ...file,
        text: `${file.text}\nHistorical body retained for an already-pinned session.`,
      })),
    });
    const repo = repository({
      workflow: { skillId, revisionId: "revision-new", publicationStatus: "published", archivedAt: null },
      revisions: new Map([["revision-old", pinned]]),
    });
    const workflow = await loadPinnedCreatorWorkflow(repo, "revision-old");
    expect(workflow.revisionId).toBe("revision-old");
    expect(workflow.instructions).toContain("Historical body retained");
    expect(repo.loadRevision).toHaveBeenCalledWith(expect.objectContaining({
      scope: platformScope(),
      agentId: GLOBAL_AGENT_ID,
      skillId,
      revisionId: "revision-old",
    }));
  });

  it("rejects a pinned revision that belongs to another skill", async () => {
    const foreign = revision({ skillId: "00000000-0000-4000-8000-0000000000e1" });
    const repo = repository({ revisions: new Map([[revisionId, foreign]]) });
    await expect(loadPinnedCreatorWorkflow(repo, revisionId))
      .rejects.toMatchObject({ code: "CREATOR_WORKFLOW_REVISION_MISMATCH" });
  });

  it("rejects a missing pinned revision", async () => {
    const repo = repository({ revisions: new Map() });
    await expect(loadPinnedCreatorWorkflow(repo, "unknown-revision"))
      .rejects.toMatchObject({ code: "CREATOR_WORKFLOW_REVISION_MISMATCH" });
  });

  it("pinned load still requires the current system row to be published", async () => {
    const repo = repository({
      workflow: { skillId, revisionId, publicationStatus: "unpublished", archivedAt: null },
    });
    await expect(loadPinnedCreatorWorkflow(repo, revisionId))
      .rejects.toMatchObject({ code: "CREATOR_WORKFLOW_UNPUBLISHED" });
  });

  it("produces the same pinned workflow shape for inline and storage-backed revisions", async () => {
    const checksum = sha256(new TextEncoder().encode(markdown));
    const inlineRepo = repository({
      revisions: new Map([[revisionId, revision({}, `inline+base64:${Buffer.from(markdown).toString("base64")}`)]]),
    });
    const storageRepo = repository({
      revisions: new Map([[revisionId, revision({}, `platform/${GLOBAL_AGENT_ID}/${revisionId}/${checksum}`)]]),
    });
    const inline = await loadPinnedCreatorWorkflow(inlineRepo, revisionId);
    const storage = await loadPinnedCreatorWorkflow(storageRepo, revisionId);
    expect(inline).toEqual(storage);
    expect(inline.files[0].origin).toEqual({ kind: "stored", fileId, checksum: inline.files[0].checksum });
    expect(inline.files[0]).not.toHaveProperty("storageKey");
  });

  it("materializes inline and private-storage revision bytes with checksum verification", async () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 255]);
    const checksum = sha256(bytes);
    const inlineKey = `inline+base64:${Buffer.from(bytes).toString("base64")}`;
    const repository = {
      downloadObject: vi.fn(async (key: string) => key === inlineKey ? bytes : bytes),
    };

    await expect(loadRevisionBytes(repository, [
      { path: "inline.bin", mimeType: "application/octet-stream", byteSize: bytes.byteLength, checksum, storageKey: inlineKey },
      { path: "private.bin", mimeType: "application/octet-stream", byteSize: bytes.byteLength, checksum, storageKey: "private/revision/private.bin" },
    ])).resolves.toEqual([
      { path: "inline.bin", mimeType: "application/octet-stream", bytes },
      { path: "private.bin", mimeType: "application/octet-stream", bytes },
    ]);
  });

  it("tolerates an abort signal parameter", async () => {
    const controller = new AbortController();
    const repo = repository();
    await loadPinnedCreatorWorkflow(repo, revisionId, controller.signal);
    expect(repo.loadRevision).toHaveBeenCalled();
  });

  it("aborts before querying the repository when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const repo = repository();
    await expect(loadPinnedCreatorWorkflow(repo, revisionId, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    await expect(loadCurrentCreatorWorkflow(repo, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(repo.findSystemWorkflow).not.toHaveBeenCalled();
    expect(repo.loadRevision).not.toHaveBeenCalled();
  });
});

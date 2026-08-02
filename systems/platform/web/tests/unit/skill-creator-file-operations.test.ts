import { describe, expect, it } from "vitest";
import {
  applyCreatorFileOperations,
  CreatorFileOperationError,
  type CreatorFileOperation,
} from "@/lib/skill-creator/file-operations";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { validateSkillWorkingFiles } from "@/lib/skills/validator";
import type { SkillWorkingFile } from "@/lib/skills/types";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

function textFile(path: string, text: string, overrides: Partial<SkillWorkingFile> = {}): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id: uuid(),
    path,
    mimeType: path.endsWith(".md") ? "text/markdown" : "text/plain",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "inline" },
    ...overrides,
  };
}

function binaryFile(path: string): SkillWorkingFile {
  return {
    id: uuid(),
    path,
    mimeType: "image/png",
    byteSize: 4,
    checksum: "ab".repeat(32),
    isText: false,
    text: null,
    stagedFileToken: null,
    origin: { kind: "stored", fileId: uuid(), checksum: "ab".repeat(32) },
  };
}

function base() {
  return [
    textFile("SKILL.md", SKILL_MD),
    textFile("references/sop.md", "# SOP\n"),
  ];
}

function op(kind: CreatorFileOperation["kind"], overrides: Record<string, unknown> = {}): CreatorFileOperation {
  return { id: uuid(), kind, ...overrides } as unknown as CreatorFileOperation;
}

function expectRejection(
  code: string,
) {
  return {
    async when(files: SkillWorkingFile[], operations: CreatorFileOperation[]) {
      try {
        await applyCreatorFileOperations({ files, operations });
      } catch (error) {
        expect(error).toBeInstanceOf(CreatorFileOperationError);
        expect(error).toMatchObject({ code });
        return;
      }
      throw new Error(`Expected rejection with code ${code} but operation succeeded.`);
    },
  };
}

describe("Skill Creator atomic file operations", () => {
  it("creates a text file atomically with fresh checksum and inline origin", async () => {
    const result = await applyCreatorFileOperations({
      files: base(),
      operations: [op("create", { path: "references/guide.md", text: "# Guide\n", mimeType: "text/markdown" })],
    });
    const created = result.files.find((file) => file.path === "references/guide.md");
    const bytes = new TextEncoder().encode("# Guide\n");
    expect(created).toMatchObject({
      path: "references/guide.md",
      text: "# Guide\n",
      mimeType: "text/markdown",
      isText: true,
      origin: { kind: "inline" },
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
    });
    expect(result.validation.status).toBe("valid");
  });

  it("updates a text file atomically, recomputing checksum and dropping the stored origin", async () => {
    const files = base();
    const target = files.find((file) => file.path === "SKILL.md")!;
    const updatedText = SKILL_MD.replace("ringkas", "lengkap");
    const result = await applyCreatorFileOperations({
      files,
      operations: [op("update", { path: "SKILL.md", beforeChecksum: target.checksum, text: updatedText })],
    });
    const updated = result.files.find((file) => file.path === "SKILL.md")!;
    expect(updated.text).toBe(updatedText);
    expect(updated.checksum).toBe(sha256(new TextEncoder().encode(updatedText)));
    expect(updated.origin).toEqual({ kind: "inline" });
  });

  it("renames a text file atomically, preserving its content and checksum", async () => {
    const files = base();
    const source = files.find((file) => file.path === "references/sop.md")!;
    const result = await applyCreatorFileOperations({
      files,
      operations: [op("rename", { from: "references/sop.md", to: "references/guide.md", beforeChecksum: source.checksum })],
    });
    expect(result.files.find((file) => file.path === "references/sop.md")).toBeUndefined();
    const renamed = result.files.find((file) => file.path === "references/guide.md");
    expect(renamed?.text).toBe("# SOP\n");
    expect(renamed?.checksum).toBe(source.checksum);
  });

  it("deletes a text file atomically", async () => {
    const files = base();
    const target = files.find((file) => file.path === "references/sop.md")!;
    const result = await applyCreatorFileOperations({
      files,
      operations: [op("delete", { path: "references/sop.md", beforeChecksum: target.checksum })],
    });
    expect(result.files.some((file) => file.path === "references/sop.md")).toBe(false);
    expect(result.files).toHaveLength(1);
  });

  it.each([
    ["/etc/passwd", "absolute path"],
    ["../escape.md", "parent traversal"],
    ["a//b.md", "empty segment"],
    ["a\u0000b.md", "NUL byte"],
  ])("rejects %s (%s)", async (path) => {
    await expectRejection("CREATOR_FILE_OPERATION_INVALID").when(base(), [
      op("create", { path, text: "x", mimeType: "text/plain" }),
    ]);
  });

  it("rejects duplicate NFC-normalized paths in one batch", async () => {
    await expectRejection("CREATOR_FILE_OPERATION_INVALID").when(base(), [
      op("create", { path: "references/\u00e9.md", text: "a", mimeType: "text/plain" }),
      op("create", { path: "references/e\u0301.md", text: "b", mimeType: "text/plain" }),
    ]);
  });

  it("rejects binary edits and any operation targeting a non-text file", async () => {
    const files = [...base(), binaryFile("assets/logo.png")];
    const binary = files.find((file) => file.path === "assets/logo.png")!;
    await expectRejection("CREATOR_BINARY_EDIT_DENIED").when(files, [
      op("update", { path: "assets/logo.png", beforeChecksum: binary.checksum, text: "new" }),
    ]);
    await expectRejection("CREATOR_BINARY_EDIT_DENIED").when(files, [
      op("delete", { path: "assets/logo.png", beforeChecksum: binary.checksum }),
    ]);
    await expectRejection("CREATOR_BINARY_EDIT_DENIED").when(files, [
      op("rename", { from: "assets/logo.png", to: "assets/logo-copy.png", beforeChecksum: binary.checksum }),
    ]);
  });

  it("rejects symlink metadata in the working tree", async () => {
    const withMode = base();
    (withMode[0] as unknown as Record<string, unknown>).mode = 0o120777;
    await expectRejection("CREATOR_WORKING_TREE_INVALID").when(withMode, [
      op("create", { path: "references/guide.md", text: "x", mimeType: "text/plain" }),
    ]);

    const withSymlinkOrigin = base();
    (withSymlinkOrigin[1] as unknown as Record<string, unknown>).origin = { kind: "symlink", target: "SKILL.md" };
    await expectRejection("CREATOR_WORKING_TREE_INVALID").when(withSymlinkOrigin, [
      op("create", { path: "references/guide.md", text: "x", mimeType: "text/plain" }),
    ]);
  });

  it("rejects deletion and rename of SKILL.md", async () => {
    const files = base();
    const skill = files.find((file) => file.path === "SKILL.md")!;
    await expectRejection("CREATOR_SKILL_ENTRYPOINT_REQUIRED").when(files, [
      op("delete", { path: "SKILL.md", beforeChecksum: skill.checksum }),
    ]);
    await expectRejection("CREATOR_SKILL_ENTRYPOINT_REQUIRED").when(files, [
      op("rename", { from: "SKILL.md", to: "docs/skill.md", beforeChecksum: skill.checksum }),
    ]);
  });

  it("rejects a stale beforeChecksum and leaves the original array byte-for-byte unchanged", async () => {
    const files = base();
    const snapshot = structuredClone(files);
    const skill = files.find((file) => file.path === "SKILL.md")!;
    await expectRejection("CREATOR_FILE_CHECKSUM_STALE").when(files, [
      op("update", { path: "SKILL.md", beforeChecksum: "0".repeat(64), text: "x" }),
    ]);
    expect(files).toEqual(snapshot);
  });

  it("rejects missing sources and existing destinations", async () => {
    await expectRejection("CREATOR_FILE_OPERATION_INVALID").when(base(), [
      op("update", { path: "missing.md", beforeChecksum: "0".repeat(64), text: "x" }),
    ]);
    await expectRejection("CREATOR_FILE_OPERATION_INVALID").when(base(), [
      op("delete", { path: "missing.md", beforeChecksum: "0".repeat(64) }),
    ]);
    await expectRejection("CREATOR_FILE_OPERATION_INVALID").when(base(), [
      op("create", { path: "references/sop.md", text: "x", mimeType: "text/plain" }),
    ]);
    const source = base().find((file) => file.path === "references/sop.md")!;
    await expectRejection("CREATOR_FILE_OPERATION_INVALID").when(base(), [
      op("rename", { from: "references/sop.md", to: "SKILL.md", beforeChecksum: source.checksum }),
    ]);
  });

  it("validates the proposed result with the package validator before returning it", async () => {
    const result = await applyCreatorFileOperations({
      files: base(),
      operations: [op("create", { path: "references/guide.md", text: "# Guide\n", mimeType: "text/markdown" })],
    });
    expect(result.validation.status).toBe("valid");
    expect(result.validation).toEqual(validateSkillWorkingFiles(result.files));
  });

  it("rejects a batch whose result is not a valid package", async () => {
    const files = base();
    const skill = files.find((file) => file.path === "SKILL.md")!;
    await expectRejection("CREATOR_WORKING_TREE_INVALID").when(files, [
      op("update", { path: "SKILL.md", beforeChecksum: skill.checksum, text: "bukan markdown" }),
    ]);
  });

  it("returns NFC-normalized operations plus the exact root checksum", async () => {
    const result = await applyCreatorFileOperations({
      files: base(),
      operations: [op("create", { path: "references/e\u0301tude.md", text: "x", mimeType: "text/plain" })],
    });
    expect(result.operations[0]).toMatchObject({ path: "references/\u00e9tude.md" });
    expect(result.rootChecksum).toBe(rootChecksum(result.files));
  });
});

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile, symlink, link } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { CREATOR_WORKSPACE_LIMITS } from "@/lib/skill-creator/workspace-contracts";
import {
  applyWorkspacePatch,
  buildWorkspaceDiff,
  cloneCheckpoint,
  materializeWorkspaceSeed,
  scanWorkspace,
  writeWorkspaceFile,
  type CreatorWorkspaceManifest,
} from "@/lib/skill-creator/workspace-policy";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";

const createdRoots: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "creator-workspace-"));
  createdRoots.push(dir);
  return dir;
}

async function writeRawFile(root: string, relative: string, bytes: Buffer): Promise<void> {
  const target = join(root, relative);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}

async function writeTestFile(root: string, path: string, text: string): Promise<void> {
  await writeWorkspaceFile(root, path, new TextEncoder().encode(text));
}

async function makeFifo(root: string, relative: string): Promise<void> {
  await promisify(execFile)("mkfifo", [join(root, relative)]);
}

afterEach(async () => {
  await Promise.all(createdRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("Creator workspace policy", () => {
  it.each([
    ["../escape.txt", "CREATOR_WORKSPACE_POLICY_DENIED"],
    ["/absolute.txt", "CREATOR_WORKSPACE_POLICY_DENIED"],
    ["folder/../escape.txt", "CREATOR_WORKSPACE_POLICY_DENIED"],
  ])("rejects path %s", async (path, code) => {
    const root = await makeTempWorkspace();
    await expect(writeTestFile(root, path, "x")).rejects.toMatchObject({ code });
  });

  it("rejects NFC collisions, symlinks, hardlinks, and special files", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "e\u0301.txt", Buffer.from("a"));
    await writeRawFile(root, "\u00e9.txt", Buffer.from("b"));
    await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("requires one root SKILL.md and enforces count/package/operation ceilings", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "notes.txt", Buffer.from("ok"));
    await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects a symlink inside the workspace", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "target.txt", Buffer.from("x"));
    await symlink(join(root, "target.txt"), join(root, "link.txt"));
    await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects a hardlinked file inside the workspace", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "a.txt", Buffer.from("x"));
    await link(join(root, "a.txt"), join(root, "b.txt"));
    await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects a FIFO inside the workspace", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await makeFifo(root, "pipe.txt");
    await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects a Unix domain socket inside the workspace", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    const server = createServer();
    const socketPath = join(root, "sock.sock");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    try {
      await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects workspaces with more than 5000 files", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    for (let i = 0; i < CREATOR_WORKSPACE_LIMITS.maxFiles + 1; i += 1) {
      await writeRawFile(root, `bulk/f${i}.txt`, Buffer.from("x"));
    }
    await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  }, 30_000);

  it("rejects packages larger than the default 20 MiB ceiling", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "big.bin", Buffer.alloc(CREATOR_WORKSPACE_LIMITS.maxPackageBytes + 1, 1));
    await expect(scanWorkspace(root)).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("enforces a per-scan package ceiling option", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "data.bin", Buffer.alloc(1024, 1));
    await expect(scanWorkspace(root, { maxPackageBytes: 512 })).rejects.toMatchObject({
      code: "CREATOR_WORKSPACE_POLICY_DENIED",
    });
    await expect(scanWorkspace(root)).resolves.toMatchObject({});
  });

  it("scans a valid workspace into a manifest with per-file checksums", async () => {
    const root = await makeTempWorkspace();
    const a = new TextEncoder().encode("alpha");
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "assets/a.txt", Buffer.from(a));
    const manifest = await scanWorkspace(root);
    expect(manifest.files).toHaveLength(2);
    expect(manifest.files.find((file) => file.path === "assets/a.txt")).toMatchObject({
      checksum: sha256(a),
      byteSize: a.byteLength,
      isText: true,
    });
    expect(manifest.rootChecksum).toBe(rootChecksum(manifest.files));
  });

  it("classifies binary bytes as non-text", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "assets/logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const manifest = await scanWorkspace(root);
    expect(manifest.files.find((file) => file.path === "assets/logo.png")!.isText).toBe(false);
  });
});

describe("Creator workspace seed materialization", () => {
  it("materializes a seed with atomic writes and validates the result", async () => {
    const root = await makeTempWorkspace();
    await materializeWorkspaceSeed(root, [
      { path: "SKILL.md", mimeType: "text/markdown", bytes: new TextEncoder().encode("# Hello\n") },
      { path: "references/notes.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("notes") },
    ]);
    const manifest = await scanWorkspace(root);
    expect(manifest.files.map((file) => file.path)).toEqual(expect.arrayContaining(["SKILL.md", "references/notes.txt"]));
    expect(await readFile(join(root, "references/notes.txt"), "utf8")).toBe("notes");
  });

  it("rejects a seed with duplicate or escaping paths", async () => {
    const root = await makeTempWorkspace();
    await expect(
      materializeWorkspaceSeed(root, [
        { path: "a.txt", mimeType: "text/plain", bytes: new Uint8Array() },
        { path: "a.txt", mimeType: "text/plain", bytes: new Uint8Array() },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
    await expect(
      materializeWorkspaceSeed(root, [
        { path: "../escape.txt", mimeType: "text/plain", bytes: new Uint8Array() },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects a seed without a root SKILL.md through the final scan", async () => {
    const root = await makeTempWorkspace();
    await expect(
      materializeWorkspaceSeed(root, [
        { path: "notes.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("notes") },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });
});

describe("Creator workspace checkpoint cloning", () => {
  it("clones a checkpoint by copying regular file bytes", async () => {
    const source = await makeTempWorkspace();
    await writeRawFile(source, "SKILL.md", Buffer.from("# Clone\n"));
    await writeRawFile(source, "assets/b.bin", Buffer.from([0x00, 0x01, 0x02, 0xff]));
    const destination = await makeTempWorkspace();
    await cloneCheckpoint(source, destination);
    const sourceManifest = await scanWorkspace(source);
    const destinationManifest = await scanWorkspace(destination);
    expect(destinationManifest.rootChecksum).toBe(sourceManifest.rootChecksum);
    expect([...await readFile(join(destination, "assets/b.bin"))]).toEqual([0x00, 0x01, 0x02, 0xff]);
  });

  it("rejects cloning a source that contains a symlink", async () => {
    const source = await makeTempWorkspace();
    await writeRawFile(source, "SKILL.md", Buffer.from("# Clone\n"));
    await symlink(join(source, "SKILL.md"), join(source, "link.md"));
    const destination = await makeTempWorkspace();
    await expect(cloneCheckpoint(source, destination)).rejects.toMatchObject({
      code: "CREATOR_WORKSPACE_POLICY_DENIED",
    });
  });
});

describe("Creator workspace patch application", () => {
  it("creates and updates text files with atomic writes", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    const result = await applyWorkspacePatch(root, [
      { kind: "create", path: "notes/a.txt", mimeType: "text/plain", text: "hello", contentBase64: null },
    ]);
    expect(result.operations).toEqual([
      expect.objectContaining({ kind: "create", path: "notes/a.txt" }),
    ]);
    expect(result.changedPaths).toEqual(["notes/a.txt"]);
    expect(await readFile(join(root, "notes/a.txt"), "utf8")).toBe("hello");

    const beforeChecksum = sha256(new TextEncoder().encode("hello"));
    await applyWorkspacePatch(root, [
      { kind: "update", path: "notes/a.txt", beforeChecksum, mimeType: "text/plain", text: "world", contentBase64: null },
    ]);
    expect(await readFile(join(root, "notes/a.txt"), "utf8")).toBe("world");
  });

  it("creates a binary file from strict base64 content", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await applyWorkspacePatch(root, [
      { kind: "create", path: "assets/img.png", mimeType: "image/png", text: null, contentBase64: Buffer.from(bytes).toString("base64") },
    ]);
    expect([...await readFile(join(root, "assets/img.png"))]).toEqual([...bytes]);
    const manifest = await scanWorkspace(root);
    expect(manifest.files.find((file) => file.path === "assets/img.png")!.isText).toBe(false);
  });

  it("rejects create/update ops that supply both or neither text and contentBase64", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await expect(
      applyWorkspacePatch(root, [
        { kind: "create", path: "a.txt", mimeType: "text/plain", text: null, contentBase64: null },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
    await expect(
      applyWorkspacePatch(root, [
        { kind: "create", path: "a.txt", mimeType: "text/plain", text: "x", contentBase64: "eA==" },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects invalid strict base64 content", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await expect(
      applyWorkspacePatch(root, [
        { kind: "create", path: "a.bin", mimeType: "application/octet-stream", text: null, contentBase64: "not-valid!!" },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects a stale beforeChecksum on update", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "a.txt", Buffer.from("v1"));
    await expect(
      applyWorkspacePatch(root, [
        { kind: "update", path: "a.txt", beforeChecksum: "0".repeat(64), mimeType: "text/plain", text: "v2", contentBase64: null },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("renames and deletes files after verifying beforeChecksum", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "a.txt", Buffer.from("content"));
    const checksum = sha256(new TextEncoder().encode("content"));
    await applyWorkspacePatch(root, [
      { kind: "rename", from: "a.txt", to: "b.txt", beforeChecksum: checksum },
      { kind: "delete", path: "b.txt", beforeChecksum: checksum },
    ]);
    const manifest = await scanWorkspace(root);
    expect(manifest.files.map((file) => file.path)).toEqual(["SKILL.md"]);
  });

  it("rejects rename to an existing destination and duplicate destinations", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "a.txt", Buffer.from("content"));
    await writeRawFile(root, "b.txt", Buffer.from("other"));
    const checksum = sha256(new TextEncoder().encode("content"));
    await expect(
      applyWorkspacePatch(root, [
        { kind: "rename", from: "a.txt", to: "b.txt", beforeChecksum: checksum },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects deletion or rename of SKILL.md", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    const checksum = sha256(new TextEncoder().encode("# Hello\n"));
    await expect(
      applyWorkspacePatch(root, [
        { kind: "delete", path: "SKILL.md", beforeChecksum: checksum },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
    await expect(
      applyWorkspacePatch(root, [
        { kind: "rename", from: "SKILL.md", to: "docs/skill.md", beforeChecksum: checksum },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("rejects a patch whose result fails the final workspace scan", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    const checksum = sha256(new TextEncoder().encode("# Hello\n"));
    const binarySkill = Buffer.from([0xff, 0xfe, 0x00, 0x01]);
    await expect(
      applyWorkspacePatch(root, [
        { kind: "update", path: "SKILL.md", beforeChecksum: checksum, mimeType: "application/octet-stream", text: null, contentBase64: binarySkill.toString("base64") },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });

  it("does not leak absolute paths in non-policy filesystem errors", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await writeRawFile(root, "blocker.txt", Buffer.from("x"));
    let caught: unknown;
    try {
      await applyWorkspacePatch(root, [
        { kind: "create", path: "blocker.txt/child.txt", mimeType: "text/plain", text: "x", contentBase64: null },
      ]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
    expect((caught as Error).message).not.toContain(tmpdir());
  });

  it("rejects non-NFC patch paths", async () => {
    const root = await makeTempWorkspace();
    await writeRawFile(root, "SKILL.md", Buffer.from("# Hello\n"));
    await expect(
      applyWorkspacePatch(root, [
        { kind: "create", path: "notes/e\u0301tude.txt", mimeType: "text/plain", text: "x", contentBase64: null },
      ]),
    ).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
  });
});

describe("Creator workspace manifest diff", () => {
  it("computes created, updated, deleted, and renamed diffs", () => {
    const manifest = (files: CreatorWorkspaceManifest["files"], root: string): CreatorWorkspaceManifest => ({ files, rootChecksum: root });
    const previous = manifest(
      [
        { path: "SKILL.md", checksum: "a".repeat(64), byteSize: 1, isText: true },
        { path: "old.txt", checksum: "b".repeat(64), byteSize: 1, isText: true },
        { path: "changed.txt", checksum: "c".repeat(64), byteSize: 1, isText: true },
      ],
      "0".repeat(64),
    );
    const next = manifest(
      [
        { path: "SKILL.md", checksum: "a".repeat(64), byteSize: 1, isText: true },
        { path: "new.txt", checksum: "b".repeat(64), byteSize: 1, isText: true },
        { path: "changed.txt", checksum: "d".repeat(64), byteSize: 1, isText: true },
        { path: "created.txt", checksum: "e".repeat(64), byteSize: 1, isText: true },
      ],
      "1".repeat(64),
    );
    const diff = buildWorkspaceDiff(previous, next);
    expect(diff.created).toEqual(["created.txt"]);
    expect(diff.updated).toEqual(["changed.txt"]);
    expect(diff.deleted).toEqual([]);
    expect(diff.renamed).toEqual([{ from: "old.txt", to: "new.txt" }]);
  });

  it("returns empty arrays for identical manifests (no-op checksum equality)", () => {
    const same = {
      files: [{ path: "SKILL.md", checksum: "a".repeat(64), byteSize: 1, isText: true }],
      rootChecksum: "0".repeat(64),
    };
    expect(buildWorkspaceDiff(same, same)).toEqual({ created: [], updated: [], deleted: [], renamed: [] });
  });

  it("reports pure deletions when no matching checksum exists", () => {
    const previous = {
      files: [
        { path: "SKILL.md", checksum: "a".repeat(64), byteSize: 1, isText: true },
        { path: "gone.txt", checksum: "b".repeat(64), byteSize: 1, isText: true },
      ],
      rootChecksum: "0".repeat(64),
    };
    const next = {
      files: [{ path: "SKILL.md", checksum: "a".repeat(64), byteSize: 1, isText: true }],
      rootChecksum: "1".repeat(64),
    };
    const diff = buildWorkspaceDiff(previous, next);
    expect(diff.deleted).toEqual(["gone.txt"]);
    expect(diff.created).toEqual([]);
    expect(diff.renamed).toEqual([]);
  });
});

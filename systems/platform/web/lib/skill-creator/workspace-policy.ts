import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import {
  CREATOR_WORKSPACE_LIMITS,
  CreatorWorkspaceError,
  type CreatorWorkspaceDiff,
  type CreatorWorkspacePatchOperation,
  type CreatorWorkspaceSeedFile,
} from "./workspace-contracts";

function policyDenied(message: string): CreatorWorkspaceError {
  return new CreatorWorkspaceError("CREATOR_WORKSPACE_POLICY_DENIED", message);
}

function fsFailureMessage(relative: string | null): string {
  return relative === null ? "Operasi file sistem gagal." : `Operasi file sistem gagal pada ${relative}.`;
}

async function guardFs<T>(relative: string | null, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CreatorWorkspaceError) throw error;
    throw policyDenied(fsFailureMessage(relative));
  }
}

export function assertCanonicalWorkspacePath(path: string): string {
  if (path.includes("\0")) throw policyDenied("Path memuat NUL.");
  if (/^(?:\/|[a-zA-Z]:[\\/])/.test(path)) throw policyDenied("Path absolut tidak diizinkan.");
  if (path.length > 1_024) throw policyDenied("Path melebihi 1024 karakter.");
  if (path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw policyDenied("Path harus relatif dan kanonik di dalam workspace.");
  }
  const normalized = path.normalize("NFC");
  if (normalized !== path) throw policyDenied("Path harus dalam bentuk normalisasi NFC.");
  return normalized;
}

function joinUnderRoot(root: string, relative: string): string {
  const base = resolve(root);
  const candidate = resolve(base, relative);
  if (candidate !== base && !candidate.startsWith(base + sep)) {
    throw policyDenied(`Path ${relative} berada di luar workspace.`);
  }
  return candidate;
}

type RegularTarget = {
  tempPath: string;
  targetPath: string;
  relative: string;
};

async function openRegularTarget(root: string, relative: string): Promise<RegularTarget> {
  const canonical = assertCanonicalWorkspacePath(relative);
  const targetPath = joinUnderRoot(root, canonical);
  await guardFs(canonical, () => mkdir(dirname(targetPath), { recursive: true, mode: 0o700 }));
  const tempPath = join(dirname(targetPath), `.creator-tmp-${randomUUID()}`);
  return { tempPath, targetPath, relative: canonical };
}

async function writeAndRename(target: RegularTarget, bytes: Uint8Array): Promise<void> {
  try {
    await guardFs(target.relative, () => writeFile(target.tempPath, bytes, { flag: "wx", mode: 0o600 }));
    await guardFs(target.relative, () => rename(target.tempPath, target.targetPath));
  } catch (error) {
    await unlink(target.tempPath).catch(() => undefined);
    throw error;
  }
}

export type CreatorWorkspaceManifestFile = {
  path: string;
  checksum: string;
  byteSize: number;
  isText: boolean;
};

export type CreatorWorkspaceManifest = {
  files: CreatorWorkspaceManifestFile[];
  rootChecksum: string;
};

export type ScanWorkspaceOptions = {
  maxPackageBytes?: number;
};

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

function isStrictUtf8(bytes: Uint8Array): boolean {
  try {
    UTF8_DECODER.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export async function scanWorkspace(root: string, options: ScanWorkspaceOptions = {}): Promise<CreatorWorkspaceManifest> {
  const maxPackageBytes = options.maxPackageBytes ?? CREATOR_WORKSPACE_LIMITS.maxPackageBytes;
  const files: CreatorWorkspaceManifestFile[] = [];
  const normalizedPaths = new Set<string>();
  let totalBytes = 0;

  const visit = async (dir: string, prefix: string): Promise<void> => {
    const entries = await guardFs(prefix === "" ? null : prefix, () => readdir(dir));
    for (const name of entries) {
      const relative = prefix ? `${prefix}/${name}` : name;
      if (name !== name.normalize("NFC")) {
        throw policyDenied(`Path ${relative} bukan dalam bentuk normalisasi NFC.`);
      }
      const stats = await guardFs(relative, () => lstat(join(dir, name)));
      if (stats.isDirectory()) {
        await visit(join(dir, name), relative);
        continue;
      }
      if (!stats.isFile()) throw policyDenied(`Path ${relative} bukan file reguler.`);
      if (stats.nlink > 1) throw policyDenied(`Path ${relative} memiliki tautan keras.`);
      if (files.length >= CREATOR_WORKSPACE_LIMITS.maxFiles) {
        throw policyDenied("Jumlah file melebihi batas workspace.");
      }
      const bytes = await guardFs(relative, () => readFile(join(dir, name)));
      totalBytes += bytes.byteLength;
      if (totalBytes > maxPackageBytes) throw policyDenied("Total ukuran file melebihi batas paket.");
      if (normalizedPaths.has(relative)) throw policyDenied(`Path ${relative} terduplikasi setelah normalisasi.`);
      normalizedPaths.add(relative);
      files.push({
        path: relative,
        checksum: sha256(bytes),
        byteSize: bytes.byteLength,
        isText: isStrictUtf8(bytes),
      });
    }
  };

  await visit(root, "");

  const entrypoints = files.filter((file) => file.path === SKILL_ENTRYPOINT);
  if (entrypoints.length !== 1) throw policyDenied("Workspace wajib memuat tepat satu SKILL.md di root.");
  if (!entrypoints[0].isText) throw policyDenied("SKILL.md harus berupa file teks UTF-8.");

  return { files, rootChecksum: rootChecksum(files) };
}

export async function writeWorkspaceFile(root: string, path: string, bytes: Uint8Array): Promise<void> {
  const relative = assertCanonicalWorkspacePath(path);
  const target = await openRegularTarget(root, relative);
  await writeAndRename(target, bytes);
}

export async function materializeWorkspaceSeed(root: string, files: CreatorWorkspaceSeedFile[]): Promise<void> {
  const seen = new Set<string>();
  for (const file of files) {
    const relative = assertCanonicalWorkspacePath(file.path);
    if (seen.has(relative)) throw policyDenied(`Path ${relative} terduplikasi di dalam seed.`);
    seen.add(relative);
    const target = await openRegularTarget(root, relative);
    await writeAndRename(target, file.bytes);
  }
  await scanWorkspace(root);
}

export async function cloneCheckpoint(source: string, destination: string): Promise<void> {
  await guardFs(null, () => mkdir(destination, { recursive: true, mode: 0o700 }));
  const visit = async (dir: string, prefix: string): Promise<void> => {
    const entries = await guardFs(prefix === "" ? null : prefix, () => readdir(dir));
    for (const name of entries) {
      const relative = prefix ? `${prefix}/${name}` : name;
      const stats = await guardFs(relative, () => lstat(join(dir, name)));
      if (stats.isDirectory()) {
        await visit(join(dir, name), relative);
        continue;
      }
      if (!stats.isFile()) throw policyDenied(`Path ${relative} bukan file reguler.`);
      if (stats.nlink > 1) throw policyDenied(`Path ${relative} memiliki tautan keras.`);
      const bytes = await guardFs(relative, () => readFile(join(dir, name)));
      const target = await openRegularTarget(destination, relative);
      await writeAndRename(target, bytes);
    }
  };
  await visit(source, "");
}

function decodeStrictBase64(value: string, path: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw policyDenied(`Konten base64 pada ${path} tidak valid.`);
  }
  const bytes = Buffer.from(value, "base64");
  if (Buffer.from(bytes).toString("base64") !== value) {
    throw policyDenied(`Konten base64 pada ${path} tidak valid.`);
  }
  return bytes;
}

function requireExactContent(operation: CreatorWorkspacePatchOperation, path: string): Uint8Array {
  if (operation.kind === "rename" || operation.kind === "delete") {
    throw policyDenied(`Operasi ${path} tidak membawa konten.`);
  }
  const hasText = operation.text !== null;
  const hasBase64 = operation.contentBase64 !== null;
  if (hasText === hasBase64) {
    throw policyDenied(`Operasi ${path} wajib memuat tepat satu konten teks atau base64.`);
  }
  return hasText ? new TextEncoder().encode(operation.text!) : decodeStrictBase64(operation.contentBase64!, path);
}

async function pathExists(target: string, relative: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw policyDenied(fsFailureMessage(relative));
  }
}

async function currentFileChecksum(root: string, relative: string): Promise<string | null> {
  const target = joinUnderRoot(root, relative);
  let stats: Stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw policyDenied(fsFailureMessage(relative));
  }
  if (!stats.isFile()) throw policyDenied(`Path ${relative} bukan file reguler.`);
  return sha256(await guardFs(relative, () => readFile(target)));
}

function requireMatchingChecksum(actual: string, expected: string, path: string): void {
  if (actual !== expected) throw policyDenied(`Checksum ${path} sudah berubah sejak operasi dibuat.`);
}

export type CreatorWorkspacePatchResult = {
  operations: CreatorWorkspacePatchOperation[];
  changedPaths: string[];
};

async function applyPatchOperation(
  root: string,
  operation: CreatorWorkspacePatchOperation,
): Promise<{ operation: CreatorWorkspacePatchOperation; changedPaths: string[] }> {
  if (operation.kind === "create") {
    const path = assertCanonicalWorkspacePath(operation.path);
    if (await pathExists(joinUnderRoot(root, path), path)) throw policyDenied(`File ${path} sudah ada.`);
    const bytes = requireExactContent(operation, path);
    await writeAndRename(await openRegularTarget(root, path), bytes);
    return { operation: { ...operation, path }, changedPaths: [path] };
  }

  if (operation.kind === "update") {
    const path = assertCanonicalWorkspacePath(operation.path);
    const current = await currentFileChecksum(root, path);
    if (current === null) throw policyDenied(`File ${path} tidak ditemukan.`);
    requireMatchingChecksum(current, operation.beforeChecksum, path);
    const bytes = requireExactContent(operation, path);
    await writeAndRename(await openRegularTarget(root, path), bytes);
    return { operation: { ...operation, path }, changedPaths: [path] };
  }

  if (operation.kind === "rename") {
    const from = assertCanonicalWorkspacePath(operation.from);
    const to = assertCanonicalWorkspacePath(operation.to);
    if (from === SKILL_ENTRYPOINT) throw policyDenied("SKILL.md tidak dapat diubah namanya.");
    const current = await currentFileChecksum(root, from);
    if (current === null) throw policyDenied(`File ${from} tidak ditemukan.`);
    requireMatchingChecksum(current, operation.beforeChecksum, from);
    const destination = joinUnderRoot(root, to);
    if (await pathExists(destination, to)) throw policyDenied(`File ${to} sudah ada.`);
    await guardFs(to, () => mkdir(dirname(destination), { recursive: true, mode: 0o700 }));
    await guardFs(from, () => rename(joinUnderRoot(root, from), destination));
    return { operation: { ...operation, from, to }, changedPaths: [from, to] };
  }

  const path = assertCanonicalWorkspacePath(operation.path);
  if (path === SKILL_ENTRYPOINT) throw policyDenied("SKILL.md tidak dapat dihapus.");
  const current = await currentFileChecksum(root, path);
  if (current === null) throw policyDenied(`File ${path} tidak ditemukan.`);
  requireMatchingChecksum(current, operation.beforeChecksum, path);
  await guardFs(path, () => unlink(joinUnderRoot(root, path)));
  return { operation: { ...operation, path }, changedPaths: [path] };
}

export async function applyWorkspacePatch(
  root: string,
  operations: CreatorWorkspacePatchOperation[],
): Promise<CreatorWorkspacePatchResult> {
  const normalized: CreatorWorkspacePatchOperation[] = [];
  const changedPaths: string[] = [];
  for (const operation of operations) {
    const applied = await applyPatchOperation(root, operation);
    normalized.push(applied.operation);
    changedPaths.push(...applied.changedPaths);
  }
  await scanWorkspace(root);
  return { operations: normalized, changedPaths };
}

export function buildWorkspaceDiff(
  previous: CreatorWorkspaceManifest,
  next: CreatorWorkspaceManifest,
): CreatorWorkspaceDiff {
  const previousByPath = new Map(previous.files.map((file) => [file.path, file]));
  const nextByPath = new Map(next.files.map((file) => [file.path, file]));

  const created = new Set(
    next.files.filter((file) => !previousByPath.has(file.path)).map((file) => file.path),
  );
  const deleted = new Set(
    previous.files.filter((file) => !nextByPath.has(file.path)).map((file) => file.path),
  );

  const renamed: CreatorWorkspaceDiff["renamed"] = [];
  const matchedDestinations = new Set<string>();
  for (const fromPath of [...deleted].sort()) {
    const previousFile = previousByPath.get(fromPath)!;
    const toPath = [...created].sort().find(
      (path) => !matchedDestinations.has(path) && nextByPath.get(path)!.checksum === previousFile.checksum,
    );
    if (toPath) {
      renamed.push({ from: fromPath, to: toPath });
      matchedDestinations.add(toPath);
    }
  }

  const updated = next.files
    .filter((file) => {
      const previousFile = previousByPath.get(file.path);
      return previousFile !== undefined && previousFile.checksum !== file.checksum;
    })
    .map((file) => file.path)
    .sort();

  return {
    created: [...created].sort().filter((path) => !matchedDestinations.has(path)),
    updated,
    deleted: [...deleted].sort().filter((path) => !renamed.some((pair) => pair.from === path)),
    renamed,
  };
}

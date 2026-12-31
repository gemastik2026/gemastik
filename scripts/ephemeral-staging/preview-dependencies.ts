import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import path from "node:path";
import { isRecord, isUnknownArray } from "./util.ts";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const OCI_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{2,255}$/;

export interface PreviewDependencyArtifact {
  path: string;
  size: number;
  sha256: string;
}

export interface PreviewDependencyOciImage extends PreviewDependencyArtifact {
  image: string;
}

export interface PreviewDependencyManifest {
  schemaVersion: 1;
  kind: "pr-preview-dependencies";
  ociImages: readonly PreviewDependencyOciImage[];
  files: readonly PreviewDependencyArtifact[];
  ollamaModels: readonly { name: string; digest: string; size: number }[];
}

function fail(message: string): never {
  throw new Error(message);
}

function safeRelativePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 300) {
    fail(`${label} wajib path relatif`);
  }
  const normalized = value.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    normalized.includes("\0") ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    fail(`${label} tidak aman: ${value}`);
  }
  return normalized;
}

function parseArtifact(value: unknown, label: string): PreviewDependencyArtifact {
  if (!isRecord(value)) fail(`${label} tidak valid`);
  const filePath = safeRelativePath(value["path"], `${label}.path`);
  const size = value["size"];
  const sha256 = value["sha256"];
  if (
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    typeof sha256 !== "string" ||
    !SHA256_PATTERN.test(sha256)
  ) {
    fail(`${label} tidak valid`);
  }
  return { path: filePath, size, sha256 };
}

export function validatePreviewDependencyManifest(input: unknown): PreviewDependencyManifest {
  if (!isRecord(input)) fail("Manifest dependensi preview wajib objek");
  const allowed = new Set(["schemaVersion", "kind", "ociImages", "files", "ollamaModels"]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail(`Manifest dependensi memuat field tidak dikenal: ${key}`);
  }
  if (input["schemaVersion"] !== 1) fail("schemaVersion manifest dependensi wajib 1");
  if (input["kind"] !== "pr-preview-dependencies") fail("kind manifest dependensi tidak valid");
  const rawOci = input["ociImages"];
  if (!isUnknownArray(rawOci) || rawOci.length === 0) {
    fail("ociImages manifest dependensi wajib terisi");
  }
  const ociImages: PreviewDependencyOciImage[] = [];
  for (const entry of rawOci) {
    const artifact = parseArtifact(entry, "ociImages");
    if (!isRecord(entry)) fail("ociImages tidak valid");
    const image = entry["image"];
    if (typeof image !== "string" || !OCI_REFERENCE_PATTERN.test(image)) {
      fail("Referensi image OCI tidak valid");
    }
    ociImages.push({ ...artifact, image });
  }
  const rawFiles = input["files"];
  if (!isUnknownArray(rawFiles) || rawFiles.length === 0) {
    fail("files manifest dependensi wajib terisi");
  }
  const files = rawFiles.map((entry) => parseArtifact(entry, "files"));
  const allPaths = [...ociImages.map((entry) => entry.path), ...files.map((entry) => entry.path)];
  if (new Set(allPaths).size !== allPaths.length) fail("Path manifest dependensi duplikat");
  const rawOllama = input["ollamaModels"];
  if (!isUnknownArray(rawOllama) || rawOllama.length === 0) {
    fail("ollamaModels manifest dependensi wajib terisi");
  }
  const ollamaModels: Array<{ name: string; digest: string; size: number }> = [];
  for (const entry of rawOllama) {
    if (!isRecord(entry)) fail("ollamaModels tidak valid");
    const name = entry["name"];
    const digest = entry["digest"];
    const size = entry["size"];
    if (
      typeof name !== "string" ||
      !/^[a-z0-9._-]+:[a-z0-9._-]+$/.test(name) ||
      typeof digest !== "string" ||
      !SHA256_PATTERN.test(digest) ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size <= 0
    ) {
      fail("ollamaModels tidak valid");
    }
    ollamaModels.push({ name, digest, size });
  }
  return {
    schemaVersion: 1,
    kind: "pr-preview-dependencies",
    ociImages,
    files,
    ollamaModels,
  };
}

function sha256File(file: string): string {
  const hash = createHash("sha256");
  const fd = openSync(file, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const bytes = readSync(fd, buffer, 0, buffer.length, null);
      if (bytes <= 0) break;
      hash.update(buffer.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

export function verifyPreviewDependencyFiles(
  manifest: PreviewDependencyManifest,
  rootDir: string,
  options: { hashFiles?: boolean | undefined } = {},
): { totalBytes: number; verifiedFiles: number } {
  const root = path.resolve(rootDir);
  const items: PreviewDependencyArtifact[] = [...manifest.ociImages, ...manifest.files];
  let totalBytes = 0;
  for (const item of items) {
    const file = path.resolve(root, item.path);
    const relative = path.relative(root, file);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      fail(`Path dependensi keluar dari root: ${item.path}`);
    }
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      fail(`Berkas dependensi tidak ditemukan: ${item.path}`);
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      fail(`Berkas dependensi wajib file reguler: ${item.path}`);
    }
    if (stat.size !== item.size) fail(`Ukuran berkas dependensi tidak cocok: ${item.path}`);
    if (options.hashFiles === true && sha256File(file) !== item.sha256) {
      fail(`Digest berkas dependensi tidak cocok: ${item.path}`);
    }
    totalBytes += item.size;
  }
  return { totalBytes, verifiedFiles: items.length };
}

export function loadPreviewDependencyManifest(input: {
  manifestFile: string;
  expectedSha256: string;
}): PreviewDependencyManifest {
  if (!SHA256_PATTERN.test(input.expectedSha256)) {
    fail("Digest manifest dependensi tidak valid");
  }
  const manifestFile = path.resolve(input.manifestFile);
  let stat;
  try {
    stat = lstatSync(manifestFile);
  } catch {
    fail("Manifest dependensi tidak ditemukan");
  }
  if (!stat.isFile() || stat.isSymbolicLink()) fail("Manifest dependensi wajib file reguler");
  if (sha256File(manifestFile) !== input.expectedSha256) {
    fail("Digest manifest dependensi tidak cocok");
  }
  const text = readFileSync(manifestFile, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("Manifest dependensi bukan JSON valid");
  }
  const manifest = validatePreviewDependencyManifest(parsed);
  return manifest;
}

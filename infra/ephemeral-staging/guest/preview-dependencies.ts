import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const OCI_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{2,255}$/;

function fail(message: string): never {
  throw new Error(message);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
function safeRelative(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 300) {
    fail("Path dependensi tidak valid");
  }
  const normalized = value.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    normalized.includes("\0") ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    fail(`Path dependensi tidak aman: ${value}`);
  }
  return normalized;
}
function verifyArtifact(
  root: string,
  entry: Record<string, unknown>,
): { path: string; size: number; sha256: string } {
  const relative = safeRelative(entry["path"]);
  const size = entry["size"];
  const sha256 = entry["sha256"];
  if (
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    typeof sha256 !== "string" ||
    !SHA256_PATTERN.test(sha256)
  ) {
    fail(`Artefak dependensi tidak valid: ${relative}`);
  }
  const file = path.resolve(root, relative);
  const rel = path.relative(root, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) fail("Path dependensi keluar dari root");
  if (!existsSync(file)) fail(`Artefak dependensi tidak ditemukan: ${relative}`);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink())
    fail(`Artefak dependensi bukan file reguler: ${relative}`);
  if (stat.size !== size) fail(`Ukuran artefak dependensi tidak cocok: ${relative}`);
  if (sha256File(file) !== sha256) fail(`Digest artefak dependensi tidak cocok: ${relative}`);
  return { path: file, size, sha256 };
}

function main(): void {
  const args = process.argv.slice(2);
  let root = "/opt/gemastik-preview/deps";
  let expectedSha = "";
  let stateFile = "/run/gemastik-preview/deps.json";
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    const value = args[++index] ?? "";
    if (key === "--root") root = value;
    else if (key === "--manifest-sha256") expectedSha = value;
    else if (key === "--state") stateFile = value;
    else fail(`Argumen dependensi tidak dikenal: ${String(key)}`);
  }
  if (!SHA256_PATTERN.test(expectedSha)) fail("Digest manifest dependensi guest tidak valid");
  root = path.resolve(root);
  const manifestFile = path.join(root, "manifest.json");
  if (!existsSync(manifestFile) || lstatSync(manifestFile).isSymbolicLink()) {
    fail("Manifest dependensi guest tidak ditemukan");
  }
  if (sha256File(manifestFile) !== expectedSha)
    fail("Digest manifest dependensi guest tidak cocok");
  const parsed: unknown = JSON.parse(readFileSync(manifestFile, "utf8"));
  if (
    !isRecord(parsed) ||
    parsed["schemaVersion"] !== 1 ||
    parsed["kind"] !== "pr-preview-dependencies"
  ) {
    fail("Manifest dependensi guest tidak valid");
  }
  const ociRaw = parsed["ociImages"];
  const filesRaw = parsed["files"];
  const ollamaRaw = parsed["ollamaModels"];
  if (
    !Array.isArray(ociRaw) ||
    ociRaw.length === 0 ||
    !Array.isArray(filesRaw) ||
    filesRaw.length === 0
  ) {
    fail("Daftar artefak dependensi guest tidak lengkap");
  }
  if (!Array.isArray(ollamaRaw) || ollamaRaw.length === 0)
    fail("Daftar model Ollama tidak lengkap");
  const ociArchives: Array<{ image: string; archive: string }> = [];
  for (const entry of ociRaw) {
    if (!isRecord(entry)) fail("Entri OCI dependensi tidak valid");
    const image = entry["image"];
    if (typeof image !== "string" || !OCI_REFERENCE_PATTERN.test(image))
      fail("Referensi OCI tidak valid");
    const verified = verifyArtifact(root, entry);
    ociArchives.push({ image, archive: verified.path });
  }
  const modelsRoot = path.join("ai-plane", "data", "models");
  let modelFiles = 0;
  for (const entry of filesRaw) {
    if (!isRecord(entry)) fail("Entri file dependensi tidak valid");
    const relative = safeRelative(entry["path"]);
    if (!relative.startsWith(`${modelsRoot}/`)) fail("File model di luar direktori model");
    verifyArtifact(root, entry);
    modelFiles += 1;
  }
  for (const entry of ollamaRaw) {
    if (!isRecord(entry)) fail("Entri Ollama tidak valid");
    const name = entry["name"];
    const digest = entry["digest"];
    const size = entry["size"];
    if (
      typeof name !== "string" ||
      typeof digest !== "string" ||
      !SHA256_PATTERN.test(digest) ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size <= 0
    ) {
      fail("Model Ollama tidak valid");
    }
  }
  const modelsDir = path.join(root, modelsRoot);
  if (!existsSync(modelsDir) || !lstatSync(modelsDir).isDirectory()) {
    fail("Direktori model dependensi tidak ditemukan");
  }
  mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
  writeFileSync(
    stateFile,
    `${JSON.stringify({
      schemaVersion: 1,
      manifestSha256: expectedSha,
      ociArchives,
      modelsDir,
      verifiedModelFiles: modelFiles,
      ollamaModels: ollamaRaw.length,
    })}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  process.stdout.write(
    `${JSON.stringify({ ok: true, oci: ociArchives.length, models: modelFiles })}\n`,
  );
}

main();

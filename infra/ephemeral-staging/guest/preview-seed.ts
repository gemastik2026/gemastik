import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const MAX_SOURCE_BYTES = 512 * 1024 * 1024;
const MAX_BUILD_CACHE_BYTES = 32 * 1024 ** 3;
const EXPECTED_FILES = ["source.tar", "bootstrap.json", "preview.env"];
const OPTIONAL_FILES = ["build-cache.tar"];
const ALLOWED_FILES = new Set([...EXPECTED_FILES, ...OPTIONAL_FILES]);

interface Manifest {
  schemaVersion: 1;
  repository: string;
  repositoryId: number;
  prNumber: number;
  sessionId: number;
  generation: number;
  candidateSha: string;
  baseSha: string | null;
  files: Array<{ path: string; size: number; sha256: string }>;
}

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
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

function parseManifest(seedDir: string, expectedManifestSha256: string): Manifest {
  if (!SHA256_PATTERN.test(expectedManifestSha256)) fail("Digest manifest seed tidak valid");
  const manifestFile = path.join(seedDir, "manifest.json");
  if (!existsSync(manifestFile) || !statSync(manifestFile).isFile()) {
    fail("Manifest seed tidak ditemukan");
  }
  if (sha256File(manifestFile) !== expectedManifestSha256) {
    fail("Digest manifest seed tidak cocok dengan fw_cfg");
  }
  const parsed: unknown = JSON.parse(readFileSync(manifestFile, "utf8").replace(/^\uFEFF/, ""));
  if (!isRecord(parsed) || parsed["schemaVersion"] !== 1) fail("Manifest seed tidak valid");
  const repository = parsed["repository"];
  const candidateSha = parsed["candidateSha"];
  const baseSha = parsed["baseSha"];
  if (
    typeof repository !== "string" ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
    typeof candidateSha !== "string" ||
    !SHA_PATTERN.test(candidateSha) ||
    (baseSha !== null && (typeof baseSha !== "string" || !SHA_PATTERN.test(baseSha)))
  ) {
    fail("Identitas manifest seed tidak valid");
  }
  const numericKeys = ["repositoryId", "prNumber", "sessionId", "generation"];
  const numbers: Record<string, number> = {};
  for (const key of numericKeys) {
    const value = parsed[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
      fail(`Field manifest seed tidak valid: ${key}`);
    }
    numbers[key] = value;
  }
  const rawFiles = parsed["files"];
  if (
    !isUnknownArray(rawFiles) ||
    rawFiles.length < EXPECTED_FILES.length ||
    rawFiles.length > EXPECTED_FILES.length + OPTIONAL_FILES.length
  ) {
    fail("Daftar berkas manifest seed tidak valid");
  }
  const files: Manifest["files"] = [];
  const seenFiles = new Set<string>();
  for (const entry of rawFiles) {
    if (!isRecord(entry)) fail("Entri berkas manifest seed tidak valid");
    const filePath = entry["path"];
    const size = entry["size"];
    const sha256 = entry["sha256"];
    const maxSize = filePath === "build-cache.tar" ? MAX_BUILD_CACHE_BYTES : MAX_SOURCE_BYTES;
    if (
      typeof filePath !== "string" ||
      !ALLOWED_FILES.has(filePath) ||
      seenFiles.has(filePath) ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > maxSize ||
      typeof sha256 !== "string" ||
      !SHA256_PATTERN.test(sha256)
    ) {
      fail("Entri berkas manifest seed tidak valid");
    }
    seenFiles.add(filePath);
    files.push({ path: filePath, size, sha256 });
  }
  for (const expected of EXPECTED_FILES) {
    if (!files.some((entry) => entry.path === expected)) fail("Berkas manifest seed tidak lengkap");
  }
  return {
    schemaVersion: 1,
    repository,
    repositoryId: numbers["repositoryId"] ?? 0,
    prNumber: numbers["prNumber"] ?? 0,
    sessionId: numbers["sessionId"] ?? 0,
    generation: numbers["generation"] ?? 0,
    candidateSha,
    baseSha: typeof baseSha === "string" ? baseSha : null,
    files,
  };
}

function validateTarPath(raw: string): string {
  const cleaned = raw.replace(/\0+$/g, "").replace(/^\.\//, "");
  if (
    cleaned.length === 0 ||
    cleaned.startsWith("/") ||
    cleaned.includes("\\") ||
    cleaned.split("/").some((part) => part === "..")
  ) {
    fail(`Path arsip source tidak aman: ${cleaned.slice(0, 120)}`);
  }
  return cleaned;
}

function validateTarArchive(file: string, maxEntryBytes = MAX_SOURCE_BYTES): void {
  const fd = openSync(file, "r");
  const header = Buffer.alloc(512);
  let offset = 0;
  try {
    for (;;) {
      const bytes = readSync(fd, header, 0, 512, offset);
      if (bytes === 0) break;
      if (bytes !== 512) fail("Header arsip source terpotong");
      if (header.every((byte) => byte === 0)) break;
      offset += 512;
      const nameField = header.subarray(0, 100).toString("utf8").replace(/\0+$/g, "");
      const prefix = header.subarray(345, 500).toString("utf8").replace(/\0+$/g, "");
      validateTarPath(prefix ? `${prefix}/${nameField}` : nameField);
      const type = String.fromCharCode(header[156] ?? 0);
      if (!["0", "5", "g", "x"].includes(type)) {
        fail(`Jenis entri arsip source ditolak: ${type}`);
      }
      const sizeText = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
      const size = Number.parseInt(sizeText || "0", 8);
      if (!Number.isSafeInteger(size) || size < 0 || size > maxEntryBytes) {
        fail("Ukuran entri arsip source tidak valid");
      }
      if (type === "x" || type === "g") {
        const payload = Buffer.alloc(size);
        const read = readSync(fd, payload, 0, size, offset);
        const text = payload.subarray(0, read).toString("utf8");
        for (const record of text.split("\n")) {
          const match = /^\d+ path=(.*)$/.exec(record);
          if (match?.[1]) validateTarPath(match[1]);
        }
      }
      offset += Math.ceil(size / 512) * 512;
    }
  } finally {
    closeSync(fd);
  }
}

function verifyFile(
  seedDir: string,
  entry: { path: string; size: number; sha256: string },
): string {
  if (!ALLOWED_FILES.has(entry.path)) {
    fail("Berkas seed di luar daftar yang diizinkan");
  }
  const file = path.join(seedDir, entry.path);
  if (path.dirname(file) !== seedDir || !existsSync(file) || !statSync(file).isFile()) {
    fail(`Berkas seed tidak ditemukan: ${entry.path}`);
  }
  if (statSync(file).size !== entry.size) fail(`Ukuran berkas seed tidak cocok: ${entry.path}`);
  if (sha256File(file) !== entry.sha256) fail(`Digest berkas seed tidak cocok: ${entry.path}`);
  return file;
}

function main(): void {
  const args = process.argv.slice(2);
  let seedDir = "/run/gemastik-preview/seed";
  let expectedManifestSha256 = "";
  let sourceRoot = "/opt/gemastik-preview/source";
  let runtimeRoot = "/run/gemastik-preview";
  let trustedWrapper = "/opt/gemastik-preview/compose.preview.yml";
  let trustedOverride = "/opt/gemastik-preview/compose.preview.override.yml";
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    const value = args[++index] ?? "";
    if (key === "--seed") seedDir = value;
    else if (key === "--manifest-sha256") expectedManifestSha256 = value;
    else if (key === "--source") sourceRoot = value;
    else if (key === "--runtime") runtimeRoot = value;
    else if (key === "--wrapper") trustedWrapper = value;
    else if (key === "--override") trustedOverride = value;
    else fail(`Argumen extractor seed tidak dikenal: ${String(key)}`);
  }
  const manifest = parseManifest(seedDir, expectedManifestSha256);
  const files = new Map(manifest.files.map((entry) => [entry.path, verifyFile(seedDir, entry)]));
  const archivePath = files.get("source.tar");
  const bootstrapPath = files.get("bootstrap.json");
  const envPath = files.get("preview.env");
  if (!archivePath || !bootstrapPath || !envPath) fail("Berkas seed tidak lengkap");
  const bootstrapRaw: unknown = JSON.parse(
    readFileSync(bootstrapPath, "utf8").replace(/^\uFEFF/, ""),
  );
  if (!isRecord(bootstrapRaw)) fail("Bootstrap seed tidak valid");
  if (
    bootstrapRaw["sessionId"] !== manifest.sessionId ||
    bootstrapRaw["generation"] !== manifest.generation ||
    bootstrapRaw["candidateSha"] !== manifest.candidateSha
  ) {
    fail("Identitas bootstrap seed tidak cocok dengan manifest");
  }
  validateTarArchive(archivePath);
  rmSync(sourceRoot, { recursive: true, force: true });
  mkdirSync(sourceRoot, { recursive: true, mode: 0o755 });
  execFileSync(
    "tar",
    ["--no-same-owner", "--no-same-permissions", "-xf", archivePath, "-C", sourceRoot],
    {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 120_000,
    },
  );
  mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
  const cacheArchivePath = files.get("build-cache.tar");
  if (cacheArchivePath) {
    validateTarArchive(cacheArchivePath, MAX_BUILD_CACHE_BYTES);
    const cacheRoot = path.join(runtimeRoot, "cache-input");
    rmSync(cacheRoot, { recursive: true, force: true });
    mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
    try {
      execFileSync(
        "tar",
        ["--no-same-owner", "--no-same-permissions", "-xf", cacheArchivePath, "-C", cacheRoot],
        {
          stdio: ["ignore", "ignore", "pipe"],
          timeout: 300_000,
        },
      );
    } catch {
      fail("Arsip cache build preview gagal diekstrak");
    }
  }
  copyFileSync(envPath, path.join(runtimeRoot, "preview.env"));
  chmodSync(path.join(runtimeRoot, "preview.env"), 0o600);
  if (!existsSync(trustedWrapper)) fail("Wrapper compose tepercaya tidak ditemukan");
  copyFileSync(trustedWrapper, path.join(sourceRoot, "compose.preview.yml"));
  chmodSync(path.join(sourceRoot, "compose.preview.yml"), 0o644);
  if (!existsSync(trustedOverride)) fail("Override compose tepercaya tidak ditemukan");
  copyFileSync(trustedOverride, path.join(sourceRoot, "compose.preview.override.yml"));
  chmodSync(path.join(sourceRoot, "compose.preview.override.yml"), 0o644);
  mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
  copyFileSync(bootstrapPath, path.join(runtimeRoot, "bootstrap.json"));
  chmodSync(path.join(runtimeRoot, "bootstrap.json"), 0o600);
  mkdirSync("/opt/gemastik-preview/ai-plane", { recursive: true, mode: 0o755 });
  writeFileSync(
    path.join(runtimeRoot, "seed-applied.json"),
    JSON.stringify({
      schemaVersion: 1,
      sessionId: manifest.sessionId,
      generation: manifest.generation,
      candidateSha: manifest.candidateSha,
      manifestSha256: expectedManifestSha256,
    }) + "\n",
    { encoding: "utf8", mode: 0o600 },
  );
  process.stdout.write(
    JSON.stringify({
      ok: true,
      sessionId: manifest.sessionId,
      generation: manifest.generation,
      candidateSha: manifest.candidateSha,
    }) + "\n",
  );
}

main();

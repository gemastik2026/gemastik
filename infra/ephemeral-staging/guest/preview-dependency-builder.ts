import { execFile, execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PREVIEW_CACHE_EXPORT_DEVICE,
  writeGuestPreviewCacheExport,
} from "./preview-cache-format.ts";
import type { GuestPreviewCacheWriteTarget } from "./preview-cache-format.ts";

const execFileAsync = promisify(execFile);
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const BUILD_IMAGE_SCRIPT = path.join(SCRIPT_DIR, "scripts", "ci", "build-image.ts");
const RUNTIME_ROOT = "/run/gemastik-preview";
const DEFAULT_WORK_ROOT = "/var/lib/gemastik-preview/dependency-build";
const BUILD_PROXY_URL = "http://10.0.2.100:3128";
const BUILD_NO_PROXY = "localhost,127.0.0.1,::1,10.0.2.100,172.17.0.1,host.docker.internal";
const GUEST_BUILDKIT_IMAGE =
  "moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c";
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;
const PLATFORM_PATTERN = /^[a-z0-9]+\/[a-z0-9]+$/;
const MAX_SOURCE_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_ADDITIONAL_ENTRY_BYTES = 1024 * 1024 * 1024;

interface RequestTarget {
  slug: string;
  dependencyKey: string;
  dependencyRecipeSha256: string;
  targetId: string;
  platform: string;
  matrix: {
    id: string;
    slug: string;
    context: string;
    dockerfile: string;
    target: string;
    platform: string;
    services: string;
    images: string;
    heavy: string;
    args: string;
  };
}

interface Request {
  schemaVersion: 1;
  candidateSha: string;
  runId: string;
  repositoryId: number;
  pullNumber: number;
  sessionId: number;
  generation: number;
  builderVersion: string;
  targets: RequestTarget[];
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

function requirePositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail(`${label} tidak valid`);
  }
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} tidak valid`);
  return value;
}

function safeRelativePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} tidak valid`);
  const normalized = value.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`${label} tidak aman`);
  }
  return normalized;
}

function parseArgs(argv: string[]): {
  seedDir: string;
  outputDevice: string;
  workRoot: string;
} {
  let seedDir = "";
  let outputDevice = PREVIEW_CACHE_EXPORT_DEVICE;
  let workRoot = DEFAULT_WORK_ROOT;
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[++index] ?? "";
    if (key === "--seed") seedDir = value;
    else if (key === "--output-device") outputDevice = value;
    else if (key === "--root") workRoot = value;
    else fail(`Argumen builder dependensi tidak dikenal: ${String(key)}`);
  }
  if (!path.isAbsolute(seedDir) || !path.isAbsolute(outputDevice) || !path.isAbsolute(workRoot)) {
    fail("Path builder dependensi wajib absolut");
  }
  return { seedDir, outputDevice, workRoot };
}

function parseRequest(seedDir: string): Request {
  const file = path.join(seedDir, "request.json");
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const nonBlock = typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0;
  let fd: number | undefined;
  let requestText = "";
  try {
    try {
      fd = openSync(file, constants.O_RDONLY | noFollow | nonBlock);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ELOOP"
      ) {
        fail("Permintaan builder dependensi tidak aman");
      }
      fail("Permintaan builder dependensi tidak ditemukan");
    }
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail("Permintaan builder dependensi tidak aman");
    if (noFollow === 0) {
      const linkStat = lstatSync(file);
      if (!linkStat.isFile() || linkStat.dev !== stat.dev || linkStat.ino !== stat.ino) {
        fail("Permintaan builder dependensi tidak aman");
      }
    }
    requestText = readFileSync(fd, "utf8");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const parsed: unknown = JSON.parse(requestText.replace(/^\uFEFF/, "")) as unknown;
  if (!isRecord(parsed) || parsed["schemaVersion"] !== 1) {
    fail("Permintaan builder dependensi tidak valid");
  }
  const candidateSha = requireString(parsed["candidateSha"], "candidateSha");
  if (!SHA_PATTERN.test(candidateSha)) fail("SHA kandidat builder dependensi tidak valid");
  const rawTargets = parsed["targets"];
  if (!isUnknownArray(rawTargets) || rawTargets.length === 0 || rawTargets.length > 64) {
    fail("Daftar target builder dependensi tidak valid");
  }
  const seen = new Set<string>();
  const targets: RequestTarget[] = [];
  for (const raw of rawTargets) {
    if (!isRecord(raw)) fail("Target builder dependensi tidak valid");
    const slug = requireString(raw["slug"], "slug");
    if (!SLUG_PATTERN.test(slug) || seen.has(slug))
      fail("Slug target builder dependensi tidak valid");
    seen.add(slug);
    const dependencyKey = requireString(raw["dependencyKey"], "dependencyKey");
    if (!SHA256_PATTERN.test(dependencyKey)) fail("Kunci dependensi builder tidak valid");
    const dependencyRecipeSha256 = requireString(
      raw["dependencyRecipeSha256"],
      "dependencyRecipeSha256",
    );
    if (!SHA256_PATTERN.test(dependencyRecipeSha256)) {
      fail("Digest resep dependensi builder tidak valid");
    }
    const targetId = requireString(raw["targetId"], "targetId");
    const platform = requireString(raw["platform"], "platform");
    if (!PLATFORM_PATTERN.test(platform)) fail("Platform target builder dependensi tidak valid");
    const rawMatrix = raw["matrix"];
    if (!isRecord(rawMatrix)) fail("Matriks target builder dependensi tidak valid");
    const matrixTarget = requireString(rawMatrix["target"], "matrix.target");
    if (matrixTarget !== "dependencies") {
      fail("Builder dependensi hanya boleh membangun tahap dependencies");
    }
    const matrixSlug = requireString(rawMatrix["slug"], "matrix.slug");
    if (matrixSlug !== slug) fail("Slug matriks builder dependensi tidak cocok");
    const matrixPlatform = requireString(rawMatrix["platform"], "matrix.platform");
    if (matrixPlatform !== platform) fail("Platform matriks builder dependensi tidak cocok");
    const matrixArgs = requireString(rawMatrix["args"], "matrix.args");
    const matrix: RequestTarget["matrix"] = {
      id: requireString(rawMatrix["id"], "matrix.id"),
      slug: matrixSlug,
      context: safeRelativePath(rawMatrix["context"], "matrix.context"),
      dockerfile: safeRelativePath(rawMatrix["dockerfile"], "matrix.dockerfile"),
      target: matrixTarget,
      platform: matrixPlatform,
      services: typeof rawMatrix["services"] === "string" ? rawMatrix["services"] : "",
      images: typeof rawMatrix["images"] === "string" ? rawMatrix["images"] : "",
      heavy: "true",
      args: matrixArgs,
    };
    targets.push({ slug, dependencyKey, dependencyRecipeSha256, targetId, platform, matrix });
  }
  return {
    schemaVersion: 1,
    candidateSha,
    runId: requireString(parsed["runId"], "runId"),
    repositoryId: requirePositiveInteger(parsed["repositoryId"], "repositoryId"),
    pullNumber: requirePositiveInteger(parsed["pullNumber"], "pullNumber"),
    sessionId: requirePositiveInteger(parsed["sessionId"], "sessionId"),
    generation: requirePositiveInteger(parsed["generation"], "generation"),
    builderVersion: requireString(parsed["builderVersion"], "builderVersion"),
    targets,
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
    fail(`Path arsip sumber tidak aman: ${cleaned.slice(0, 120)}`);
  }
  return cleaned;
}

function validateSourceArchive(file: string): void {
  const fd = openSync(file, "r");
  const header = Buffer.alloc(512);
  let offset = 0;
  let totalBytes = 0;
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) fail("Arsip sumber builder tidak aman");
    if (stat.size <= 0 || stat.size > MAX_SOURCE_ARCHIVE_BYTES) {
      fail("Ukuran arsip sumber builder di luar batas");
    }
    for (;;) {
      const bytes = readSync(fd, header, 0, 512, offset);
      if (bytes === 0) break;
      if (bytes !== 512) fail("Header arsip sumber terpotong");
      if (header.every((byte) => byte === 0)) break;
      offset += 512;
      const nameField = header.subarray(0, 100).toString("utf8").replace(/\0+$/g, "");
      const prefix = header.subarray(345, 500).toString("utf8").replace(/\0+$/g, "");
      validateTarPath(prefix ? `${prefix}/${nameField}` : nameField);
      const type = String.fromCharCode(header[156] ?? 0);
      if (!["0", "5", "g", "x"].includes(type)) {
        fail(`Jenis entri arsip sumber ditolak: ${type}`);
      }
      const sizeText = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
      const size = Number.parseInt(sizeText || "0", 8);
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > MAX_ADDITIONAL_ENTRY_BYTES ||
        totalBytes + size > MAX_ADDITIONAL_ENTRY_BYTES
      ) {
        fail("Ukuran entri arsip sumber tidak valid");
      }
      totalBytes += size;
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

function extractSource(seedDir: string, sourceRoot: string): void {
  const archivePath = path.join(seedDir, "source.tar");
  if (!existsSync(archivePath)) fail("Arsip sumber builder tidak ditemukan");
  validateSourceArchive(archivePath);
  rmSync(sourceRoot, { recursive: true, force: true });
  mkdirSync(sourceRoot, { recursive: true, mode: 0o700 });
  execFileSync(
    "tar",
    ["--no-same-owner", "--no-same-permissions", "-xf", archivePath, "-C", sourceRoot],
    {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 120_000,
    },
  );
}

async function dockerReady(): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    try {
      await execFileAsync("docker", ["info"], {
        timeout: 10_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      return;
    } catch {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 100);
      });
    }
  }
  throw new Error("Docker daemon builder dependensi tidak siap");
}

function buildEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HTTP_PROXY: BUILD_PROXY_URL,
    HTTPS_PROXY: BUILD_PROXY_URL,
    http_proxy: BUILD_PROXY_URL,
    https_proxy: BUILD_PROXY_URL,
    NO_PROXY: BUILD_NO_PROXY,
    no_proxy: BUILD_NO_PROXY,
    COMPOSE_BAKE: "false",
    COMPOSE_PARALLEL_LIMIT: "1",
    DOCKER_BUILDKIT: "1",
    BUILDKIT_PROGRESS: "plain",
  };
}

async function removeBuilder(builder: string, env: NodeJS.ProcessEnv): Promise<void> {
  await execFileAsync("docker", ["buildx", "rm", builder], {
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
    env,
  }).catch(() => undefined);
}

async function createBuilder(builder: string, env: NodeJS.ProcessEnv): Promise<void> {
  await removeBuilder(builder, env);
  const config = path.join(RUNTIME_ROOT, `${builder}.toml`);
  writeFileSync(config, "[system]\nmaxRegistryConcurrency = 1\n", { mode: 0o600 });
  await execFileAsync(
    "docker",
    [
      "buildx",
      "create",
      "--name",
      builder,
      "--node",
      `${builder}0`,
      "--driver",
      "docker-container",
      "--driver-opt",
      `image=${GUEST_BUILDKIT_IMAGE}`,
      "--driver-opt",
      `env.HTTP_PROXY=${BUILD_PROXY_URL}`,
      "--driver-opt",
      `env.HTTPS_PROXY=${BUILD_PROXY_URL}`,
      "--buildkitd-config",
      config,
    ],
    { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, env },
  );
  await execFileAsync("docker", ["buildx", "inspect", "--bootstrap", builder], {
    timeout: 300_000,
    maxBuffer: 4 * 1024 * 1024,
    env,
  });
}

function errorOutput(error: unknown): string {
  if (!isRecord(error)) return error instanceof Error ? error.message : String(error);
  const stderr = typeof error["stderr"] === "string" ? error["stderr"] : "";
  const stdout = typeof error["stdout"] === "string" ? error["stdout"] : "";
  const message = typeof error["message"] === "string" ? error["message"] : "";
  return (stderr + stdout).slice(-4000) || message;
}

async function buildTarget(options: {
  request: Request;
  target: RequestTarget;
  sourceRoot: string;
  workRoot: string;
  builder: string;
  env: NodeJS.ProcessEnv;
}): Promise<GuestPreviewCacheWriteTarget> {
  const { request, target, sourceRoot, workRoot, builder, env } = options;
  const targetRoot = path.join(workRoot, target.slug);
  const quarantineDir = path.join(targetRoot, "quarantine");
  const metadataPath = path.join(targetRoot, "metadata.json");
  mkdirSync(quarantineDir, { recursive: true, mode: 0o700 });
  const tag = `gemastik-dependency-${target.slug}:${request.candidateSha}`;
  const args = [
    "--experimental-strip-types",
    BUILD_IMAGE_SCRIPT,
    "--matrix-json",
    JSON.stringify(target.matrix),
    "--tag",
    tag,
    "--sha",
    request.candidateSha,
    "--cache-backend",
    "buildkit",
    "--cache-dir",
    quarantineDir,
    "--metadata-output",
    metadataPath,
    "--dependency-vm",
    "--run-id",
    request.runId,
    "--run-attempt",
    String(request.generation),
    "--builder",
    builder,
    "--builder-version",
    request.builderVersion,
  ];
  try {
    await execFileAsync(process.execPath, args, {
      cwd: sourceRoot,
      env,
      timeout: 60 * 60 * 1000,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(`Build dependensi ${target.slug} gagal: ${errorOutput(error)}`);
  }
  const metadata: unknown = JSON.parse(readFileSync(metadataPath, "utf8"));
  if (!isRecord(metadata) || metadata["status"] !== "success") {
    throw new Error(`Metadata build dependensi ${target.slug} tidak sukses`);
  }
  const provenance = metadata["provenance"];
  if (!isRecord(provenance)) {
    throw new Error(`Metadata build dependensi ${target.slug} tidak lengkap`);
  }
  const imageDigest = requireString(provenance["imageDigest"], "imageDigest");
  if (!IMAGE_DIGEST_PATTERN.test(imageDigest)) {
    throw new Error(`Digest image dependensi ${target.slug} tidak valid`);
  }
  if (
    provenance["sha"] !== request.candidateSha ||
    provenance["runId"] !== request.runId ||
    provenance["runAttempt"] !== String(request.generation)
  ) {
    throw new Error(`Provenance build dependensi ${target.slug} tidak cocok`);
  }
  const provenanceTarget = provenance["target"];
  if (
    !isRecord(provenanceTarget) ||
    provenanceTarget["id"] !== target.targetId ||
    provenanceTarget["platform"] !== target.platform
  ) {
    throw new Error(`Target provenance dependensi ${target.slug} tidak cocok`);
  }
  const provenanceCacheInput = provenance["cacheInput"];
  if (
    !isRecord(provenanceCacheInput) ||
    provenanceCacheInput["key"] !== target.dependencyKey ||
    provenanceCacheInput["stage"] !== "dependencies"
  ) {
    throw new Error(`Input provenance dependensi ${target.slug} tidak cocok`);
  }
  const cacheExport = metadata["cacheExport"];
  if (!isRecord(cacheExport)) {
    throw new Error(`Metadata build dependensi ${target.slug} tidak memuat ekspor cache`);
  }
  const exportDirectory = requireString(cacheExport["directory"], "cacheExport.directory");
  if (
    !path.isAbsolute(exportDirectory) ||
    !path.resolve(exportDirectory).startsWith(`${path.resolve(workRoot)}${path.sep}`)
  ) {
    throw new Error(`Direktori ekspor dependensi ${target.slug} keluar dari area build`);
  }
  if (!existsSync(exportDirectory) || !lstatSync(exportDirectory).isDirectory()) {
    throw new Error(`Direktori ekspor dependensi ${target.slug} tidak ditemukan`);
  }
  return {
    slug: target.slug,
    exportDirectory,
    metadata: {
      imageDigest,
      dependencyKey: target.dependencyKey,
      dependencyRecipeSha256: target.dependencyRecipeSha256,
      stage: "dependencies",
      candidateSha: request.candidateSha,
      targetId: target.targetId,
      platform: target.platform,
    },
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const request = parseRequest(args.seedDir);
  const sourceRoot = path.join(args.workRoot, "source");
  rmSync(args.workRoot, { recursive: true, force: true });
  mkdirSync(args.workRoot, { recursive: true, mode: 0o700 });
  try {
    extractSource(args.seedDir, sourceRoot);
    await dockerReady();
    const builder = `gemastik-dependency-${String(request.sessionId)}-${String(request.generation)}`;
    const env = buildEnv();
    await createBuilder(builder, env);
    const records: GuestPreviewCacheWriteTarget[] = [];
    try {
      for (const target of request.targets) {
        process.stderr.write(`[preview-dependency-builder] build ${target.slug}\n`);
        records.push(
          await buildTarget({
            request,
            target,
            sourceRoot,
            workRoot: args.workRoot,
            builder,
            env,
          }),
        );
      }
    } finally {
      await removeBuilder(builder, env);
    }
    if (!existsSync(args.outputDevice)) {
      throw new Error("Perangkat ekspor builder dependensi tidak tersedia");
    }
    writeGuestPreviewCacheExport(args.outputDevice, records);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        exported: records.map((record) => record.slug),
        candidateSha: request.candidateSha,
        sessionId: request.sessionId,
        generation: request.generation,
      }) + "\n",
    );
  } finally {
    rmSync(sourceRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[preview-dependency-builder] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

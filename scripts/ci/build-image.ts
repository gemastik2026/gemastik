import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { writeBuildCacheMetadata } from "../ephemeral-staging/cache.ts";
import { readRegularUtf8File, sha256File } from "../ephemeral-staging/util.ts";
import { resolveBaseImageReference, resolveBuildCacheInputs } from "./build-cache-inputs.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type CacheBackend = "gha" | "registry" | "buildkit" | "server" | "none";

export interface BuildOptions {
  matrixJson: string;
  tag: string;
  sha?: string | undefined;
  cacheTo?: string | undefined;
  cacheBackend: CacheBackend;
  cacheRef?: string | undefined;
  cacheDir?: string | undefined;
  cacheFromDirs?: string[] | undefined;
  builder?: string | undefined;
  builderVersion?: string | undefined;
  metadataOutput?: string | undefined;
  runId?: string | undefined;
  runAttempt?: string | undefined;
  imageId?: string | undefined;
  dependencyVm?: boolean | undefined;
}

export interface Matrix {
  target: string;
  dockerfile: string;
  args: Record<string, unknown>;
  platform: string;
  slug: string;
  context: string;
  services: string;
}

const CACHE_BACKEND_ALIASES: Record<string, CacheBackend> = {
  gha: "gha",
  github: "gha",
  "github-actions": "gha",
  registry: "registry",
  "oci-registry": "registry",
  buildkit: "buildkit",
  local: "buildkit",
  server: "server",
  ephemeral: "server",
  none: "none",
  off: "none",
};

const BUILDER_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const SECRET_BUILD_ARG_KEY =
  /(?:^|_)(?:SECRET|PASSWORD|PASSWD|TOKEN|PRIVATE_KEY|API_KEY|ACCESS_KEY|CREDENTIAL|AUTH_KEY|SESSION_SECRET|SESSION_KEY)(?:_|$)/i;
const TEST_BUILD_ARG_KEY =
  /(?:^|_)(?:TEST|TESTING|E2E|PLAYWRIGHT|VITEST|PYTEST|MOCK|FIXTURE)(?:_|$)/i;
const SECRET_VALUE_PATTERN =
  /-----BEGIN [A-Z ]+PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})\b/;

const BASE_TAG_PATTERN = /^v?\d+\.\d+(?:\.\d+)?(?:[-._][A-Za-z0-9._-]+)?$/;
const BASE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

function validateBaseImageReference(reference: unknown): string[] {
  if (typeof reference !== "string" || reference.length === 0) {
    return ["Base image wajib diisi"];
  }
  const at = reference.lastIndexOf("@");
  if (at <= 0) return ["Base image wajib memakai digest sha256"];
  const nameTag = reference.slice(0, at);
  const digest = reference.slice(at + 1);
  if (!BASE_DIGEST_PATTERN.test(digest)) {
    return ["Digest base image harus sha256 dengan 64 digit heksadesimal"];
  }
  const colon = nameTag.lastIndexOf(":");
  if (colon <= nameTag.lastIndexOf("/")) {
    return ["Base image wajib memakai tag versi spesifik"];
  }
  const name = nameTag.slice(0, colon);
  const tag = nameTag.slice(colon + 1);
  if (!name || !BASE_TAG_PATTERN.test(tag) || tag.toLowerCase() === "latest") {
    return ["Base image wajib memakai tag versi stabil yang spesifik"];
  }
  return [];
}

export function normalizeCacheBackend(value: string): CacheBackend {
  const normalized = CACHE_BACKEND_ALIASES[value.trim().toLowerCase()];
  if (!normalized) throw new Error(`Backend cache tidak dikenal: ${value}`);
  return normalized;
}

export function validateCacheReference(value: string): string {
  const reference = value.trim();
  if (
    !reference ||
    /\s/.test(reference) ||
    reference.includes("://") ||
    reference.includes("@") ||
    reference.includes("?") ||
    reference.includes("#") ||
    reference.includes("\\") ||
    reference.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`Referensi cache registry tidak valid: ${value}`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(reference)) {
    throw new Error(`Referensi cache registry tidak valid: ${value}`);
  }
  return reference;
}

export function validateBuildArgs(args: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const [key, rawValue] of Object.entries(args)) {
    if (typeof rawValue !== "string" || rawValue === "" || rawValue.startsWith("${")) continue;
    if (SECRET_BUILD_ARG_KEY.test(key)) {
      errors.push(`Build arg berpotensi rahasia tidak diizinkan: ${key}`);
    }
    if (SECRET_VALUE_PATTERN.test(rawValue)) {
      errors.push(`Nilai build arg berpotensi rahasia tidak diizinkan: ${key}`);
    }
    if (
      TEST_BUILD_ARG_KEY.test(key) &&
      !["false", "0", "off", "no"].includes(rawValue.trim().toLowerCase())
    ) {
      errors.push(`Build arg mode pengujian tidak diizinkan masuk image: ${key}`);
    }
  }
  return errors;
}

export function parseArgs(argv: string[]): BuildOptions {
  const options: {
    matrixJson?: string | undefined;
    tag?: string | undefined;
    sha?: string | undefined;
    cacheTo?: string | undefined;
    cacheBackend?: string | undefined;
    cacheRef?: string | undefined;
    cacheDir?: string | undefined;
    cacheFromDirs?: string[] | undefined;
    builder?: string | undefined;
    builderVersion?: string | undefined;
    metadataOutput?: string | undefined;
    runId?: string | undefined;
    runAttempt?: string | undefined;
    imageId?: string | undefined;
    dependencyVm?: boolean | undefined;
  } = {};
  const cacheFromDirs: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--matrix-json") options.matrixJson = argv[++index];
    else if (arg === "--tag") options.tag = argv[++index];
    else if (arg === "--sha") options.sha = argv[++index];
    else if (arg === "--cache-to") options.cacheTo = argv[++index];
    else if (arg === "--cache-backend") options.cacheBackend = argv[++index];
    else if (arg === "--cache-ref") options.cacheRef = argv[++index];
    else if (arg === "--cache-dir") options.cacheDir = argv[++index];
    else if (arg === "--cache-from-dir") {
      const directory = argv[++index];
      cacheFromDirs.push(validateCacheFromDirectory(directory));
    } else if (arg === "--builder" || arg === "--builder-version") {
      const value = argv[++index];
      if (typeof value !== "string" || !BUILDER_ID.test(value)) {
        throw new Error(`${arg} tidak valid`);
      }
      if (arg === "--builder") options.builder = value;
      else options.builderVersion = value;
    } else if (arg === "--metadata-output" || arg === "--metadata-file") {
      options.metadataOutput = argv[++index];
    } else if (arg === "--run-id") options.runId = argv[++index];
    else if (arg === "--run-attempt") options.runAttempt = argv[++index];
    else if (arg === "--image-id") options.imageId = argv[++index];
    else if (arg === "--dependency-vm") options.dependencyVm = true;
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  if (!options.matrixJson || !options.tag) {
    throw new Error("--matrix-json dan --tag wajib diisi");
  }
  if (cacheFromDirs.length > 0) options.cacheFromDirs = cacheFromDirs;
  const backendRaw =
    options.cacheBackend ??
    process.env["EPHEMERAL_STAGING_CACHE_BACKEND"] ??
    process.env["CI_CACHE_BACKEND"] ??
    "gha";
  return {
    ...options,
    matrixJson: options.matrixJson,
    tag: options.tag,
    cacheBackend: normalizeCacheBackend(backendRaw),
  };
}

export function parseMatrix(json: string): Matrix {
  const raw: unknown = JSON.parse(json);
  if (!isRecord(raw)) throw new Error("Matrix build tidak valid");
  const target = typeof raw["target"] === "string" ? raw["target"] : "";
  const dockerfile = raw["dockerfile"];
  if (typeof dockerfile !== "string" || !dockerfile) {
    throw new Error("Matrix build tidak memiliki dockerfile");
  }
  const rawArgs = raw["args"];
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === "string" && rawArgs) {
    const parsed: unknown = JSON.parse(rawArgs);
    if (!isRecord(parsed)) throw new Error("Argumen build matrix tidak valid");
    args = parsed;
  }
  const platform =
    typeof raw["platform"] === "string" && raw["platform"] ? raw["platform"] : "linux/amd64";
  const slug = typeof raw["slug"] === "string" ? raw["slug"] : "";
  const context = typeof raw["context"] === "string" && raw["context"] ? raw["context"] : ".";
  const services = typeof raw["services"] === "string" ? raw["services"] : "";
  return {
    target: target === "final" ? "" : target,
    dockerfile,
    args,
    platform,
    slug,
    context,
    services,
  };
}

function sanitizeFileSlug(value: string): string {
  return value
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 80);
}

export interface LocalCacheSource {
  directory: string;
  indexDigest: string | null;
}

export interface CachePlan {
  cacheArgs: string[];
  exportDir?: string | undefined;
  metadataPath?: string | undefined;
}

function validateCacheFromDirectory(value: string | undefined): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    /[,\r\n\0]/.test(value) ||
    value.includes("://")
  ) {
    throw new Error("--cache-from-dir tidak valid");
  }
  return path.resolve(value);
}

export function selectCacheFromDirs(directories: readonly string[]): LocalCacheSource[] {
  const result: LocalCacheSource[] = [];
  const seenDirectories = new Set<string>();
  const seenIndexes = new Set<string>();
  for (const raw of directories) {
    const directory = validateCacheFromDirectory(raw);
    if (seenDirectories.has(directory)) continue;
    seenDirectories.add(directory);
    const indexPath = path.join(directory, "index.json");
    let indexDigest: string | null = null;
    if (existsSync(indexPath)) {
      const stat = lstatSync(indexPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`index.json cache lokal tidak aman: ${indexPath}`);
      }
      indexDigest = sha256File(indexPath);
      if (seenIndexes.has(indexDigest)) continue;
      seenIndexes.add(indexDigest);
    }
    result.push({ directory, indexDigest });
  }
  return result;
}

export function planCache(options: BuildOptions, matrix: Matrix, scope: string): CachePlan {
  const cacheArgs: string[] = [];
  let exportDir: string | undefined;
  let metadataPath = options.metadataOutput;
  const writeToCache = options.cacheTo !== "false";
  const targetSlug =
    matrix.slug ||
    sanitizeFileSlug(`${matrix.dockerfile}-${matrix.target || "final"}-${matrix.platform}`);
  if (options.cacheBackend === "gha") {
    cacheArgs.push("--cache-from", `type=gha,scope=${scope}`);
    if (writeToCache) cacheArgs.push("--cache-to", `type=gha,scope=${scope},mode=max`);
  } else if (options.cacheBackend === "registry") {
    const reference = options.cacheRef ? validateCacheReference(options.cacheRef) : "";
    if (!reference) {
      throw new Error("--cache-ref wajib untuk backend cache registry");
    }
    cacheArgs.push("--cache-from", `type=registry,ref=${reference}`);
    if (writeToCache) {
      cacheArgs.push(
        "--cache-to",
        `type=registry,ref=${reference},mode=max,image-manifest=true,oci-mediatypes=true`,
      );
    }
  } else if (options.cacheBackend === "buildkit" || options.cacheBackend === "server") {
    if (options.cacheBackend === "server") {
      if (!options.cacheRef) {
        throw new Error("--cache-ref wajib untuk backend cache server (registry lokal)");
      }
      const reference = validateCacheReference(options.cacheRef);
      cacheArgs.push("--cache-from", `type=registry,ref=${reference}`);
    }
    for (const source of selectCacheFromDirs(options.cacheFromDirs ?? [])) {
      cacheArgs.push("--cache-from", `type=local,src=${source.directory}`);
    }
    if (!options.cacheDir) {
      throw new Error(
        `--cache-dir wajib untuk backend cache ${options.cacheBackend} (area karantina run)`,
      );
    }
    const quarantineRoot = path.resolve(options.cacheDir);
    const exportName = `${targetSlug}-${matrix.platform.replace(/\//g, "-")}`;
    if (writeToCache) {
      exportDir = path.join(quarantineRoot, exportName);
      cacheArgs.push("--cache-to", `type=local,dest=${exportDir},mode=max`);
    }
    if (!metadataPath) {
      metadataPath = path.join(quarantineRoot, `${exportName}.build-cache.json`);
    }
  } else {
  }
  return {
    cacheArgs,
    ...(exportDir ? { exportDir } : {}),
    ...(metadataPath ? { metadataPath: path.resolve(metadataPath) } : {}),
  };
}

export function dockerBuildArgs(
  options: BuildOptions,
  matrix: Matrix,
): {
  args: string[];
  cache: CachePlan;
  scope: string;
  buildxMetadataPath?: string | undefined;
} {
  const target = matrix.target;
  const platform = matrix.platform;
  const scope = `gemastik-${matrix.slug}-${platform.replace(/\//g, "-")}`;
  const cache = planCache(options, matrix, scope);
  let buildxMetadataPath: string | undefined;
  if (options.dependencyVm === true) {
    if (target !== "dependencies" || !cache.metadataPath || !cache.exportDir) {
      throw new Error("--dependency-vm membutuhkan target dependencies dan ekspor cache lokal");
    }
    buildxMetadataPath = `${cache.metadataPath}.buildx.json`;
  }
  const args = ["buildx", "build", "--pull"];
  if (buildxMetadataPath !== undefined) {
    args.push(
      "--output",
      "type=image,push=false,store=false",
      "--metadata-file",
      buildxMetadataPath,
    );
  } else {
    args.push("--load");
  }
  args.push("--platform", platform, "--file", matrix.dockerfile);
  if (options.builder) args.splice(2, 0, "--builder", options.builder);
  if (target) args.push("--target", target);
  for (const [key, value] of Object.entries(matrix.args)) {
    if (typeof value !== "string" || value.startsWith("${") || value === "") continue;
    args.push("--build-arg", `${key}=${value}`);
  }
  args.push(...cache.cacheArgs);
  args.push("--tag", options.tag, matrix.context);
  return {
    args,
    cache,
    scope,
    ...(buildxMetadataPath !== undefined ? { buildxMetadataPath } : {}),
  };
}

export function parseBuildxMetadataDigest(raw: unknown): string {
  if (!isRecord(raw)) throw new Error("Metadata Buildx tidak valid");
  const digest = raw["containerimage.digest"];
  if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error("Digest image pada metadata Buildx tidak valid");
  }
  return digest;
}

export function readBuildxMetadataDigest(file: string | undefined): string {
  if (!file) throw new Error("Berkas metadata Buildx tidak tersedia");
  const content = readRegularUtf8File(file);
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    throw new Error("Berkas metadata Buildx bukan JSON valid");
  }
  return parseBuildxMetadataDigest(parsed);
}

export function resolveImageId(options: BuildOptions): string | undefined {
  if (options.imageId) return options.imageId;
  const result = spawnSync("docker", ["image", "inspect", "--format", "{{.Id}}", options.tag], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) return undefined;
  const digest = result.stdout.trim();
  return /^sha256:[0-9a-f]{64}$/.test(digest) ? digest : undefined;
}

function writeMetadataForBuild(options: {
  options: BuildOptions;
  matrix: Matrix;
  cache: CachePlan;
  status: "success" | "failed";
  error?: string | undefined;
  resolvedImageDigest?: string | undefined;
}): void {
  if (!options.cache.metadataPath) return;
  const sha = options.options.sha;
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error("--sha penuh wajib untuk menulis metadata cache build");
  }
  const imageDigest =
    options.resolvedImageDigest ??
    options.options.imageId ??
    (options.status === "success" ? resolveImageId(options.options) : undefined) ??
    "sha256:0000000000000000000000000000000000000000000000000000000000000000";
  const target = options.matrix.target || "final";
  const metadataPath = options.cache.metadataPath;
  const cacheInput = resolveBuildCacheInputs({
    root: process.cwd(),
    context: options.matrix.context,
    dockerfile: options.matrix.dockerfile,
    target,
    platform: options.matrix.platform,
    args: options.matrix.args,
    builderVersion: options.options.builderVersion ?? options.options.builder,
  });
  writeBuildCacheMetadata({
    metadataPath,
    status: options.status,
    provenance: {
      runId: options.options.runId ?? process.env["GITHUB_RUN_ID"] ?? "local",
      runAttempt: options.options.runAttempt ?? process.env["GITHUB_RUN_ATTEMPT"] ?? "1",
      sha,
      target: {
        id: `${options.matrix.dockerfile}#${target}`,
        dockerfile: options.matrix.dockerfile,
        target,
        platform: options.matrix.platform,
        slug: options.matrix.slug || sanitizeFileSlug(options.matrix.dockerfile),
      },
      imageTag: options.options.tag,
      imageDigest,
      cacheBackend: options.options.cacheBackend,
      ...(options.options.cacheRef ? { cacheRef: options.options.cacheRef } : {}),
      cacheInput: {
        key: cacheInput.key,
        dockerfile: cacheInput.dockerfile,
        target: cacheInput.target,
        platform: cacheInput.platform,
        baseImage: cacheInput.baseImage,
        builderVersion: cacheInput.builderVersion,
        ...(cacheInput.cacheStage ? { stage: cacheInput.cacheStage } : {}),
        ...(cacheInput.dependencyKey ? { dependencyKey: cacheInput.dependencyKey } : {}),
        ...(cacheInput.runtimeFamilyKey ? { runtimeFamilyKey: cacheInput.runtimeFamilyKey } : {}),
        ...(cacheInput.runtimeExactKey ? { runtimeExactKey: cacheInput.runtimeExactKey } : {}),
      },
    },
    ...(options.status === "success" &&
    options.cache.exportDir &&
    existsSync(options.cache.exportDir)
      ? { exportDir: options.cache.exportDir }
      : {}),
    ...(options.error ? { error: options.error } : {}),
  });
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const matrix = parseMatrix(options.matrixJson);
  const target = matrix.target;
  const baseImage = resolveBaseImageReference(readFileSync(matrix.dockerfile, "utf8"), target);
  const baseErrors = validateBaseImageReference(baseImage);
  if (baseErrors.length > 0) throw new Error(`Base image tidak valid: ${baseErrors.join("; ")}`);
  const argErrors = validateBuildArgs(matrix.args);
  if (argErrors.length > 0) throw new Error(argErrors.join("; "));
  console.log(`Base image terverifikasi (tag versi spesifik + digest): ${baseImage}`);
  const built = dockerBuildArgs(options, matrix);
  const platform = matrix.platform;
  const scope = built.scope;
  const cache = built.cache;
  if (built.buildxMetadataPath !== undefined) {
    rmSync(built.buildxMetadataPath, { force: true });
    mkdirSync(path.dirname(built.buildxMetadataPath), { recursive: true, mode: 0o700 });
  }
  const cacheDescription =
    options.cacheBackend === "gha"
      ? `gha:${scope}`
      : options.cacheBackend === "registry"
        ? `registry:${options.cacheRef ?? ""}`
        : options.cacheBackend === "none"
          ? "none"
          : `${options.cacheBackend}:${cache.exportDir ?? "kutipan-karantina"}`;
  const started = Date.now();
  console.log(
    `Build SHA=${options.sha ?? "local"} target=${matrix.dockerfile}#${target || "final"} layanan=${matrix.services} platform=${platform} cache=${cacheDescription}`,
  );
  const result = spawnSync("docker", built.args, {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: "inherit",
  });
  const durationMs = Date.now() - started;
  let ok = result.status === 0;
  let buildError: string | undefined;
  if (!ok) buildError = `kode ${String(result.status ?? "unknown")}`;
  if (ok && (options.cacheBackend === "server" || options.cacheBackend === "buildkit")) {
    if (cache.exportDir && !existsSync(cache.exportDir)) {
      console.warn(
        `[ci] ekspor cache BuildKit tidak ditemukan di area karantina: ${cache.exportDir}`,
      );
    }
  }
  let resolvedImageDigest: string | undefined;
  if (ok && built.buildxMetadataPath !== undefined) {
    try {
      resolvedImageDigest = readBuildxMetadataDigest(built.buildxMetadataPath);
    } catch (error) {
      ok = false;
      buildError = error instanceof Error ? error.message : String(error);
      console.error(`[ci] gagal membaca metadata Buildx: ${buildError}`);
    }
  }
  if (ok && cache.metadataPath) {
    try {
      writeMetadataForBuild({
        options,
        matrix,
        cache,
        status: "success",
        resolvedImageDigest,
      });
    } catch (error) {
      ok = false;
      buildError = error instanceof Error ? error.message : String(error);
      console.error(`[ci] gagal menulis metadata cache build: ${buildError}`);
    }
  } else if (!ok && cache.metadataPath && options.sha && /^[0-9a-f]{40}$/.test(options.sha)) {
    try {
      writeMetadataForBuild({
        options,
        matrix,
        cache,
        status: "failed",
        error: buildError,
      });
    } catch (error) {
      console.error(
        `[ci] gagal menulis metadata cache build gagal: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (built.buildxMetadataPath !== undefined) {
    rmSync(built.buildxMetadataPath, { force: true });
  }
  console.log(
    `[ci] build ${matrix.dockerfile}#${target || "final"}: ${ok ? "passed" : "failed"}, ${String(durationMs)} ms`,
  );
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryFile) {
    const line = `| ${matrix.dockerfile}#${target || "final"} | ${matrix.services} | ${ok ? "berhasil" : "gagal"} | ${String(durationMs)} ms |\n`;
    if (!process.env["CI_BUILD_HEADER_WRITTEN"]) {
      appendFileSync(
        summaryFile,
        "| Target | Layanan | Hasil | Waktu |\n| --- | --- | --- | ---: |\n",
      );
    }
    appendFileSync(summaryFile, line);
  }
  if (!ok) {
    const targetLabel = `${matrix.dockerfile}#${target || "final"}`;
    console.error(
      `::error title=Build image gagal::SHA=${options.sha ?? "unknown"} target=${targetLabel} layanan=${matrix.services} platform=${platform} kode=${String(result.status ?? "unknown")} ${buildError ?? ""}`.trim(),
    );
    process.exitCode = 1;
  }
  void scope;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

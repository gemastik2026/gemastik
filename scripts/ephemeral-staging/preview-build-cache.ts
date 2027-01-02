import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import {
  atomicWriteJson,
  ensureDir,
  isRecord,
  isUnknownArray,
  normalizeRelativePath,
  pathInside,
  randomToken,
  readJsonFile,
  safeJoin,
  validateCacheRootPolicy,
} from "./util.ts";
import {
  DEFAULT_BUILD_CACHE_BUILDER_VERSION,
  resolveBuildCacheInputs,
} from "../ci/build-cache-inputs.ts";
import { deriveBuildPlan, slug as buildTargetSlug, toMatrix } from "../ci/build-plan.ts";
import {
  openOciBuildCache,
  releaseOciBuildRunLeases,
  validateOciCacheExport,
} from "./oci-build-cache.ts";
import type { OciCacheScope, OciCacheStage } from "./oci-build-cache.ts";
import { buildPreviewDependenciesInTrustedController } from "./trusted-dependency-build.ts";
import type {
  TrustedDependencyBuilderConfig,
  TrustedDependencyLifecycleEvent,
} from "./trusted-dependency-build.ts";
import {
  importGuestPreviewCacheExport,
  openPreviewCacheFile,
  verifyImportedTargetRegular,
} from "../../infra/ephemeral-staging/guest/preview-cache-format.ts";
import type { ImportedPreviewCacheTarget } from "../../infra/ephemeral-staging/guest/preview-cache-format.ts";

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SOURCE_ARCHIVE_MAX_BYTES = 512 * 1024 * 1024;
const SOURCE_SNAPSHOT_MAX_BYTES = 1024 * 1024 * 1024;
const DEFAULT_EXPORT_MAX_BYTES = 16 * 1024 ** 3;
const STATE_FILE_NAME = "state.json";

export interface PreviewBuildCacheMatrix {
  index: number;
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
}

export interface PreviewBuildCacheTarget {
  id: string;
  targetId: string;
  slug: string;
  context: string;
  dockerfile: string;
  target: string;
  platform: string;
  services: string[];
  sharedKey: string;
  sharedStage: OciCacheStage | null;
  privateKey: string;
  privateStage: OciCacheStage | null;
  runtimeExactKey: string | null;
  skipExport: boolean;
  hasShared: boolean;
  hasPrivate: boolean;
  sharedEntryId: string | null;
  privateEntryId: string | null;
  matrix: PreviewBuildCacheMatrix;
}

export interface PreviewBuildCacheManifest {
  schemaVersion: 1;
  candidateSha: string;
  repositoryId: number;
  pullNumber: number;
  sessionId: number;
  generation: number;
  runId: string;
  builderVersion: string;
  platform: string;
  targets: PreviewBuildCacheTarget[];
}

export interface PreviewBuildCacheHandle {
  manifest: PreviewBuildCacheManifest;
  workspaceDir: string;
  archivePath: string;
  exportRawPath: string;
  importExport(
    rawFile?: string,
    options?: { maxTotalBytes?: number | undefined },
  ): PreviewBuildCacheImportResult;
  cleanup(): void;
}

export interface PreviewBuildCacheImportPublished {
  slug: string;
  created: boolean;
  entryId: string;
  manifestDigest: string;
  compatibilityKey: string;
  newBlobBytes: number;
  reusedBlobBytes: number;
  fileCount: number;
  totalBytes: number;
}

export interface PreviewBuildCacheImportResult {
  ok: boolean;
  published: PreviewBuildCacheImportPublished[];
  errors: string[];
  discarded: string[];
}

export interface PreparePreviewBuildCacheOptions {
  cacheRoot: string;
  workspaceDir: string;
  repositoryId: number;
  pullNumber: number;
  sessionId: number;
  generation: number;
  candidateSha: string;
  sourceArchivePath: string;
  exportRawPath?: string | undefined;
  platform?: string | undefined;
  now?: (() => Date) | undefined;
}

export interface PreparePreviewBuildCacheWithTrustedDependenciesOptions extends PreparePreviewBuildCacheOptions {
  trustedDependencyBuilder: TrustedDependencyBuilderConfig;
  signal?: AbortSignal | undefined;
  lifecycleFile?: string | undefined;
  onDependencyBuildLifecycle?:
    ((event: TrustedDependencyLifecycleEvent) => void | Promise<void>) | undefined;
}

interface PreparedState {
  schemaVersion: 1;
  manifest: PreviewBuildCacheManifest;
  cacheRoot: string;
  workspaceDir: string;
  archivePath: string;
  exportRawPath: string;
  createdAt: string;
}

function fail(message: string): never {
  throw new Error(message);
}

function requirePositiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) fail(`${label} wajib bilangan bulat positif`);
  return value;
}

function requireAbsolutePath(value: string, label: string): string {
  if (typeof value !== "string" || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) {
    fail(`${label} wajib path absolut`);
  }
  return path.resolve(value);
}

export function previewBuildCacheRunId(input: {
  repositoryId: number;
  pullNumber: number;
  sessionId: number;
  generation: number;
}): string {
  requirePositiveInteger(input.repositoryId, "repositoryId");
  requirePositiveInteger(input.pullNumber, "pullNumber");
  requirePositiveInteger(input.sessionId, "sessionId");
  requirePositiveInteger(input.generation, "generation");
  return `preview-${String(input.repositoryId)}-${String(input.pullNumber)}-${String(input.sessionId)}-${String(input.generation)}`;
}

export function previewCacheReadScopes(repositoryId: number, pullNumber: number): OciCacheScope[] {
  requirePositiveInteger(repositoryId, "repositoryId");
  requirePositiveInteger(pullNumber, "pullNumber");
  return [{ kind: "shared" }, { kind: "private", repositoryId, pullNumber }];
}

export function previewCachePrivateScope(
  repositoryId: number,
  pullNumber: number,
): Extract<OciCacheScope, { kind: "private" }> {
  requirePositiveInteger(repositoryId, "repositoryId");
  requirePositiveInteger(pullNumber, "pullNumber");
  return { kind: "private", repositoryId, pullNumber };
}

function tarString(buffer: Buffer, offset: number, length: number): string {
  const slice = buffer.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return (end >= 0 ? slice.subarray(0, end) : slice).toString("utf8");
}

function parseTarOctal(buffer: Buffer, offset: number, length: number): number {
  const text = tarString(buffer, offset, length).trim();
  if (text.length === 0) return 0;
  if (!/^[0-7]+$/.test(text)) fail("Header arsip tar memiliki ukuran tidak valid");
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value) || value < 0) fail("Ukuran arsip tar tidak valid");
  return value;
}

function parsePaxPath(payload: Buffer): string | null {
  const text = payload.toString("utf8");
  let offset = 0;
  let nextPath: string | null = null;
  while (offset < text.length) {
    const space = text.indexOf(" ", offset);
    if (space <= offset) break;
    const length = Number.parseInt(text.slice(offset, space), 10);
    if (!Number.isSafeInteger(length) || length <= 0 || offset + length > text.length) break;
    const record = text.slice(space + 1, offset + length).replace(/\n$/, "");
    const equals = record.indexOf("=");
    if (equals > 0 && record.slice(0, equals) === "path") {
      nextPath = record.slice(equals + 1);
    }
    offset += length;
  }
  return nextPath;
}

export function extractPreviewSourceArchive(
  archivePath: string,
  destinationDir: string,
  options: { includePaths?: readonly string[] | undefined } = {},
): void {
  const includePaths =
    options.includePaths === undefined
      ? null
      : new Set(options.includePaths.map(normalizeRelativePath));
  const source = openPreviewCacheFile(archivePath);
  let archive: Buffer;
  try {
    if (source.size <= 0 || source.size > SOURCE_ARCHIVE_MAX_BYTES) {
      fail("Ukuran arsip source preview di luar batas");
    }
    archive = readFileSync(source.fd);
  } finally {
    closeSync(source.fd);
  }
  rmSync(destinationDir, { recursive: true, force: true });
  mkdirSync(destinationDir, { recursive: true, mode: 0o700 });
  let offset = 0;
  let totalBytes = 0;
  let pendingPath: string | null = null;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = tarString(header, 0, 100);
    const prefix = tarString(header, 345, 155);
    const type = String.fromCharCode(header[156] ?? 0);
    const size = parseTarOctal(header, 124, 12);
    if (size > SOURCE_SNAPSHOT_MAX_BYTES || totalBytes + size > SOURCE_SNAPSHOT_MAX_BYTES) {
      fail("Ukuran isi arsip source preview melebihi batas");
    }
    offset += 512;
    if (offset + size > archive.length) fail("Arsip source preview terpotong");
    const payload = archive.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type === "g") continue;
    if (type === "x") {
      const next = parsePaxPath(payload);
      if (next !== null) pendingPath = next;
      continue;
    }
    if (type === "L") {
      pendingPath = payload.toString("utf8").replace(/\0+$/g, "");
      continue;
    }
    const rawName = pendingPath ?? (prefix ? `${prefix}/${name}` : name);
    pendingPath = null;
    const cleaned = rawName.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!cleaned || cleaned.startsWith("/") || /^[A-Za-z]:\//.test(cleaned)) {
      fail(`Path arsip source tidak aman: ${cleaned.slice(0, 120)}`);
    }
    const segments = cleaned.split("/").filter((segment) => segment.length > 0);
    if (segments.some((segment) => segment === "." || segment === "..")) {
      fail(`Path arsip source tidak aman: ${cleaned.slice(0, 120)}`);
    }
    const target = safeJoin(destinationDir, ...segments);
    const wanted =
      includePaths === null ||
      includePaths.has(cleaned.replace(/\/+$/, "")) ||
      (type === "5" &&
        [...includePaths].some((included) =>
          included.startsWith(`${cleaned.replace(/\/+$/, "")}/`),
        ));
    if (type === "5") {
      if (wanted) mkdirSync(target, { recursive: true, mode: 0o700 });
      continue;
    }
    if (type !== "0" && type !== "\0") {
      fail(`Jenis entri arsip source ditolak: ${type || "0"}`);
    }
    if (!wanted) continue;
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, payload, { mode: 0o600 });
    totalBytes += size;
  }
}

function writeAll(fd: number, buffer: Buffer): void {
  let offset = 0;
  while (offset < buffer.length) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset);
    if (written <= 0) fail("Gagal menulis arsip cache input");
    offset += written;
  }
}

function tarHeader(name: string, size: number, directory: boolean): Buffer {
  const header = Buffer.alloc(512, 0);
  const normalizedName = directory ? `${name.replace(/\/+$/, "")}/` : name;
  let namePart = normalizedName;
  let prefixPart = "";
  if (Buffer.byteLength(normalizedName, "utf8") > 100) {
    const segments = normalizedName.split("/");
    while (segments.length > 1) {
      const candidatePrefix = segments.shift();
      if (candidatePrefix === undefined) break;
      prefixPart = prefixPart ? `${candidatePrefix}/${prefixPart}` : candidatePrefix;
      namePart = segments.join("/");
      if (
        Buffer.byteLength(namePart, "utf8") <= 100 &&
        Buffer.byteLength(prefixPart, "utf8") <= 155
      ) {
        break;
      }
    }
    if (Buffer.byteLength(namePart, "utf8") > 100 || Buffer.byteLength(prefixPart, "utf8") > 155) {
      fail(`Path terlalu panjang untuk arsip cache input: ${name}`);
    }
  }
  header.write(namePart, 0, 100, "utf8");
  header.write(directory ? "0000755\0" : "0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write(directory ? "5" : "0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  header.write(prefixPart, 345, 155, "utf8");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function writeTarFromDirectory(root: string, tarPath: string): void {
  const entries: Array<{ relative: string; absolute: string; directory: boolean; size: number }> =
    [];
  const walk = (relative: string): void => {
    const absolute = relative ? path.join(root, ...relative.split("/")) : root;
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink())
      fail(`Simbolik tautan tidak boleh masuk arsip cache input: ${relative}`);
    if (stat.isDirectory()) {
      if (relative) {
        entries.push({ relative, absolute, directory: true, size: 0 });
      }
      for (const name of [...readdirSync(absolute)].sort()) {
        walk(relative ? `${relative}/${name}` : name);
      }
      return;
    }
    if (!stat.isFile()) fail(`Jenis berkas cache input tidak didukung: ${relative}`);
    entries.push({ relative, absolute, directory: false, size: stat.size });
  };
  walk("");
  entries.sort((left, right) => left.relative.localeCompare(right.relative));
  ensureDir(path.dirname(tarPath), 0o700);
  const output = openSync(tarPath, "w", 0o600);
  try {
    for (const entry of entries) {
      const normalized = normalizeRelativePath(entry.relative);
      writeAll(output, tarHeader(normalized, entry.size, entry.directory));
      if (entry.directory) continue;
      const input = openSync(entry.absolute, "r");
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      try {
        let remaining = entry.size;
        while (remaining > 0) {
          const bytes = readSync(input, buffer, 0, Math.min(remaining, buffer.length), null);
          if (bytes <= 0) fail(`Berkas cache input berubah saat ditulis: ${entry.relative}`);
          writeAll(output, buffer.subarray(0, bytes));
          remaining -= bytes;
        }
      } finally {
        closeSync(input);
      }
      const padding = (512 - (entry.size % 512)) % 512;
      if (padding > 0) writeAll(output, Buffer.alloc(padding, 0));
    }
    writeAll(output, Buffer.alloc(1024, 0));
  } finally {
    closeSync(output);
  }
}

function resolveMatrixArgs(
  args: Record<string, string>,
  candidateSha: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(args).sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    result[key] = value === "${AI_PLANE_RELEASE_SHA}" ? candidateSha : value;
  }
  return result;
}

function buildPreparedState(
  options: PreparePreviewBuildCacheOptions,
  sourceDir: string,
  inputDir: string,
  archivePath: string,
  exportRawPath: string,
): PreparedState {
  const identity = {
    repositoryId: requirePositiveInteger(options.repositoryId, "repositoryId"),
    pullNumber: requirePositiveInteger(options.pullNumber, "pullNumber"),
    sessionId: requirePositiveInteger(options.sessionId, "sessionId"),
    generation: requirePositiveInteger(options.generation, "generation"),
  };
  if (!SHA_PATTERN.test(options.candidateSha)) fail("SHA kandidat cache preview tidak valid");
  const platform = options.platform ?? "linux/amd64";
  if (!/^[a-z0-9]+\/[a-z0-9]+$/.test(platform)) fail("Platform cache preview tidak valid");
  const cacheRoot = validateCacheRootPolicy(options.cacheRoot);
  const runId = previewBuildCacheRunId(identity);
  const plan = deriveBuildPlan({ root: sourceDir, platform });
  if (!plan.ok) {
    fail(`Rencana build cache preview tidak valid: ${plan.failures.join("; ")}`);
  }
  const cache = openOciBuildCache({ cacheRoot });
  const targets: PreviewBuildCacheTarget[] = [];
  for (const target of plan.targets.filter((entry) => entry.heavy)) {
    const slug = buildTargetSlug(target);
    const matrix = toMatrix({ ...plan, targets: [target] })[0];
    if (!matrix) fail(`Matriks target cache preview tidak tersedia: ${target.id}`);
    const resolvedArgs = resolveMatrixArgs(target.args, options.candidateSha);
    const inputs = resolveBuildCacheInputs({
      root: sourceDir,
      context: target.context,
      dockerfile: target.dockerfile,
      target: target.target || "final",
      platform: target.platform,
      args: resolvedArgs,
      builderVersion: DEFAULT_BUILD_CACHE_BUILDER_VERSION,
    });
    const dependencyKey = inputs.dependencyKey ?? inputs.key;
    const sharedKey = dependencyKey;
    const sharedStage: OciCacheStage | null =
      inputs.cacheStage === "runtime" || inputs.cacheStage === "dependencies"
        ? "dependencies"
        : null;
    const privateKey =
      inputs.cacheStage === "runtime" ? (inputs.runtimeFamilyKey ?? inputs.key) : inputs.key;
    const privateStage: OciCacheStage | null =
      inputs.cacheStage === "runtime"
        ? "runtime"
        : inputs.cacheStage === "dependencies"
          ? "dependencies"
          : null;
    const sharedDirectory = safeJoin(inputDir, slug, "shared");
    const privateDirectory = safeJoin(inputDir, slug, "private");
    const shared = cache.materialize({
      scope: { kind: "shared" },
      compatibilityKey: sharedKey,
      ...(sharedStage !== null ? { stage: sharedStage } : {}),
      runId,
      destinationDir: sharedDirectory,
    });
    const privateEntry = cache.materialize({
      scope: previewCachePrivateScope(identity.repositoryId, identity.pullNumber),
      compatibilityKey: privateKey,
      ...(privateStage !== null ? { stage: privateStage } : {}),
      runId,
      destinationDir: privateDirectory,
    });
    const runtimeExactKey = inputs.runtimeExactKey ?? null;
    const exactKey = runtimeExactKey ?? inputs.key;
    const existingPrivate = privateEntry
      ? cache.catalog().entries.find((entry) => entry.id === privateEntry.entryId)
      : undefined;
    const skipExport =
      existingPrivate !== undefined &&
      existingPrivate.provenance["hostRuntimeExactKey"] === exactKey;
    targets.push({
      id: target.id,
      targetId: `${target.dockerfile}#${target.target || "final"}`,
      slug,
      context: target.context,
      dockerfile: target.dockerfile,
      target: target.target || "final",
      platform: target.platform,
      services: [...target.services],
      sharedKey,
      sharedStage,
      privateKey,
      privateStage,
      runtimeExactKey,
      skipExport,
      hasShared: shared !== null,
      hasPrivate: privateEntry !== null,
      sharedEntryId: shared?.entryId ?? null,
      privateEntryId: privateEntry?.entryId ?? null,
      matrix: {
        ...matrix,
        args: JSON.stringify(resolvedArgs),
      },
    });
  }
  const manifest: PreviewBuildCacheManifest = {
    schemaVersion: 1,
    candidateSha: options.candidateSha,
    repositoryId: identity.repositoryId,
    pullNumber: identity.pullNumber,
    sessionId: identity.sessionId,
    generation: identity.generation,
    runId,
    builderVersion: DEFAULT_BUILD_CACHE_BUILDER_VERSION,
    platform,
    targets,
  };
  atomicWriteJson(path.join(inputDir, "manifest.json"), manifest, 0o600);
  writeTarFromDirectory(inputDir, archivePath);
  return {
    schemaVersion: 1,
    manifest,
    cacheRoot,
    workspaceDir: path.resolve(options.workspaceDir),
    archivePath: path.resolve(archivePath),
    exportRawPath: path.resolve(exportRawPath),
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
  };
}

function validateManifest(value: unknown): PreviewBuildCacheManifest {
  if (!isRecord(value) || value["schemaVersion"] !== 1) {
    fail("Manifest cache build preview tidak valid");
  }
  if (typeof value["builderVersion"] !== "string" || value["builderVersion"].length === 0) {
    fail("builderVersion manifest cache preview tidak valid");
  }
  for (const key of ["repositoryId", "pullNumber", "sessionId", "generation"] as const) {
    const field = value[key];
    if (typeof field !== "number" || !Number.isSafeInteger(field) || field <= 0) {
      fail(`Field ${key} manifest cache preview tidak valid`);
    }
  }
  if (typeof value["candidateSha"] !== "string" || !SHA_PATTERN.test(value["candidateSha"])) {
    fail("SHA kandidat manifest cache preview tidak valid");
  }
  if (typeof value["runId"] !== "string" || value["runId"].length === 0) {
    fail("runId manifest cache preview tidak valid");
  }
  if (typeof value["platform"] !== "string" || !/^[a-z0-9]+\/[a-z0-9]+$/.test(value["platform"])) {
    fail("Platform manifest cache preview tidak valid");
  }
  if (!isUnknownArray(value["targets"])) fail("Target manifest cache preview tidak valid");
  const manifestRepositoryId = value["repositoryId"];
  const manifestPullNumber = value["pullNumber"];
  const manifestSessionId = value["sessionId"];
  const manifestGeneration = value["generation"];
  if (
    typeof manifestRepositoryId !== "number" ||
    typeof manifestPullNumber !== "number" ||
    typeof manifestSessionId !== "number" ||
    typeof manifestGeneration !== "number"
  ) {
    fail("Identitas numerik manifest cache preview tidak valid");
  }
  const targets: PreviewBuildCacheTarget[] = [];
  for (const raw of value["targets"]) {
    if (!isRecord(raw)) fail("Target manifest cache preview tidak valid");
    const parseStage = (value: unknown): OciCacheStage | null =>
      value === "dependencies" || value === "runtime" || value === "final" ? value : null;
    if (
      typeof raw["id"] !== "string" ||
      typeof raw["targetId"] !== "string" ||
      typeof raw["slug"] !== "string" ||
      typeof raw["context"] !== "string" ||
      typeof raw["dockerfile"] !== "string" ||
      typeof raw["target"] !== "string" ||
      typeof raw["platform"] !== "string" ||
      typeof raw["sharedKey"] !== "string" ||
      raw["sharedKey"].length === 0 ||
      typeof raw["privateKey"] !== "string" ||
      raw["privateKey"].length === 0 ||
      (raw["runtimeExactKey"] !== null && typeof raw["runtimeExactKey"] !== "string") ||
      typeof raw["skipExport"] !== "boolean" ||
      typeof raw["hasShared"] !== "boolean" ||
      typeof raw["hasPrivate"] !== "boolean" ||
      !isUnknownArray(raw["services"]) ||
      !raw["services"].every((item) => typeof item === "string") ||
      !isRecord(raw["matrix"])
    ) {
      fail("Entri target manifest cache preview tidak valid");
    }
    const rawServices = raw["services"];
    const services = isUnknownArray(rawServices)
      ? rawServices.filter((item): item is string => typeof item === "string")
      : [];
    const matrixRaw = raw["matrix"];
    const matrix: PreviewBuildCacheMatrix = {
      index: typeof matrixRaw["index"] === "number" ? matrixRaw["index"] : 0,
      id: typeof matrixRaw["id"] === "string" ? matrixRaw["id"] : raw["id"],
      slug: typeof matrixRaw["slug"] === "string" ? matrixRaw["slug"] : raw["slug"],
      context: typeof matrixRaw["context"] === "string" ? matrixRaw["context"] : raw["context"],
      dockerfile:
        typeof matrixRaw["dockerfile"] === "string" ? matrixRaw["dockerfile"] : raw["dockerfile"],
      target: typeof matrixRaw["target"] === "string" ? matrixRaw["target"] : raw["target"],
      platform: typeof matrixRaw["platform"] === "string" ? matrixRaw["platform"] : raw["platform"],
      services:
        typeof matrixRaw["services"] === "string" ? matrixRaw["services"] : services.join(","),
      images: typeof matrixRaw["images"] === "string" ? matrixRaw["images"] : "",
      heavy: typeof matrixRaw["heavy"] === "string" ? matrixRaw["heavy"] : "true",
      args: typeof matrixRaw["args"] === "string" ? matrixRaw["args"] : "{}",
    };
    targets.push({
      id: raw["id"],
      targetId: raw["targetId"],
      slug: raw["slug"],
      context: raw["context"],
      dockerfile: raw["dockerfile"],
      target: raw["target"],
      platform: raw["platform"],
      services,
      sharedKey: raw["sharedKey"],
      sharedStage: parseStage(raw["sharedStage"]),
      privateKey: raw["privateKey"],
      privateStage: parseStage(raw["privateStage"]),
      runtimeExactKey: typeof raw["runtimeExactKey"] === "string" ? raw["runtimeExactKey"] : null,
      skipExport: raw["skipExport"],
      hasShared: raw["hasShared"],
      hasPrivate: raw["hasPrivate"],
      sharedEntryId: typeof raw["sharedEntryId"] === "string" ? raw["sharedEntryId"] : null,
      privateEntryId: typeof raw["privateEntryId"] === "string" ? raw["privateEntryId"] : null,
      matrix,
    });
  }
  return {
    schemaVersion: 1,
    candidateSha: value["candidateSha"],
    repositoryId: manifestRepositoryId,
    pullNumber: manifestPullNumber,
    sessionId: manifestSessionId,
    generation: manifestGeneration,
    runId: value["runId"],
    builderVersion: value["builderVersion"],
    platform: value["platform"],
    targets,
  };
}

function parsePreparedState(raw: unknown): PreparedState {
  if (!isRecord(raw) || raw["schemaVersion"] !== 1) fail("State cache preview tidak valid");
  const cacheRoot = typeof raw["cacheRoot"] === "string" ? raw["cacheRoot"] : "";
  const workspaceDir = typeof raw["workspaceDir"] === "string" ? raw["workspaceDir"] : "";
  const archivePath = typeof raw["archivePath"] === "string" ? raw["archivePath"] : "";
  const exportRawPath = typeof raw["exportRawPath"] === "string" ? raw["exportRawPath"] : "";
  const createdAt = typeof raw["createdAt"] === "string" ? raw["createdAt"] : "";
  validateCacheRootPolicy(cacheRoot);
  requireAbsolutePath(workspaceDir, "workspaceDir state");
  requireAbsolutePath(archivePath, "archivePath state");
  requireAbsolutePath(exportRawPath, "exportRawPath state");
  if (!createdAt) fail("createdAt state cache preview tidak valid");
  return {
    schemaVersion: 1,
    manifest: validateManifest(raw["manifest"]),
    cacheRoot,
    workspaceDir,
    archivePath,
    exportRawPath,
    createdAt,
  };
}

export function releasePreviewBuildCacheLeases(cacheRoot: string, runId: string): number {
  return releaseOciBuildRunLeases(cacheRoot, runId);
}

function createHandle(state: PreparedState): PreviewBuildCacheHandle {
  let cleaned = false;
  const handle: PreviewBuildCacheHandle = {
    manifest: state.manifest,
    workspaceDir: state.workspaceDir,
    archivePath: state.archivePath,
    exportRawPath: state.exportRawPath,
    importExport(rawFile, options = {}) {
      const result: PreviewBuildCacheImportResult = {
        ok: false,
        published: [],
        errors: [],
        discarded: [],
      };
      const source = rawFile ?? state.exportRawPath;
      if (!existsSync(source)) {
        result.errors.push("Berkas ekspor cache preview tidak ditemukan");
        return result;
      }
      const importRoot = mkdtempSync(
        path.join(state.workspaceDir, `import-${String(process.pid)}-${randomToken(4)}-`),
      );
      try {
        let imported: ImportedPreviewCacheTarget[];
        try {
          imported = importGuestPreviewCacheExport(source, importRoot, {
            maxTotalBytes: options.maxTotalBytes ?? DEFAULT_EXPORT_MAX_BYTES,
          });
        } catch (error) {
          result.errors.push(
            `Ekspor cache preview ditolak: ${error instanceof Error ? error.message : String(error)}`,
          );
          return result;
        }
        const targetsBySlug = new Map(
          state.manifest.targets.map((target) => [target.slug, target]),
        );
        const cache = openOciBuildCache({ cacheRoot: state.cacheRoot });
        for (const importedTarget of imported) {
          const trusted = targetsBySlug.get(importedTarget.slug);
          if (!trusted) {
            result.discarded.push(importedTarget.slug);
            result.errors.push(`Target cache preview tidak dikenal: ${importedTarget.slug}`);
            continue;
          }
          try {
            verifyImportedTargetRegular(importedTarget);
            const validated = validateOciCacheExport(importedTarget.directory);
            const imageDigest = importedTarget.metadata["imageDigest"];
            if (typeof imageDigest !== "string" || !IMAGE_DIGEST_PATTERN.test(imageDigest)) {
              fail("Digest image ekspor cache preview tidak valid");
            }
            const published = cache.publish({
              scope: previewCachePrivateScope(
                state.manifest.repositoryId,
                state.manifest.pullNumber,
              ),
              compatibilityKey: trusted.privateKey,
              ...(trusted.privateStage !== null ? { stage: trusted.privateStage } : {}),
              exportDir: validated.directory,
              expected: {
                runId: state.manifest.runId,
                runAttempt: String(state.manifest.generation),
                sha: state.manifest.candidateSha,
                targetId: trusted.targetId,
                platform: trusted.platform,
                imageDigest,
              },
              protectedBy: [
                `preview-private:${String(state.manifest.repositoryId)}:${String(state.manifest.pullNumber)}`,
              ],
              provenance: {
                source: "preview-guest-export",
                guestMetadataUntrusted: true,
                hostCompatibilityKey: trusted.privateKey,
                hostRuntimeExactKey: trusted.runtimeExactKey ?? trusted.privateKey,
                sharedWriteBlocked: true,
                targetSlug: trusted.slug,
                ...(trusted.privateStage !== null ? { stage: trusted.privateStage } : {}),
              },
            });
            result.published.push({
              slug: trusted.slug,
              created: published.created,
              entryId: published.entry.id,
              manifestDigest: published.entry.manifestDigest,
              compatibilityKey: trusted.privateKey,
              newBlobBytes: published.newBlobBytes,
              reusedBlobBytes: published.reusedBlobBytes,
              fileCount: importedTarget.files.length,
              totalBytes: importedTarget.totalBytes,
            });
          } catch (error) {
            result.errors.push(
              `Gagal menerbitkan cache privat ${trusted.slug}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
        result.ok = result.errors.length === 0;
        return result;
      } finally {
        rmSync(importRoot, { recursive: true, force: true });
      }
    },
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      try {
        releasePreviewBuildCacheLeases(state.cacheRoot, state.manifest.runId);
      } catch {
        void 0;
      }
      try {
        rmSync(state.workspaceDir, { recursive: true, force: true });
      } catch {
        void 0;
      }
    },
  };
  return handle;
}

interface PreparedPreviewWorkspace {
  workspaceDir: string;
  cacheRoot: string;
  sourceArchivePath: string;
  exportRawPath: string;
  sourceDir: string;
  inputDir: string;
  archivePath: string;
}

function cleanupFailedPreviewPrepare(
  options: PreparePreviewBuildCacheOptions,
  cacheRoot: string,
  workspaceDir: string,
): void {
  rmSync(workspaceDir, { recursive: true, force: true });
  try {
    const identity = previewBuildCacheRunId({
      repositoryId: options.repositoryId,
      pullNumber: options.pullNumber,
      sessionId: options.sessionId,
      generation: options.generation,
    });
    releasePreviewBuildCacheLeases(cacheRoot, identity);
  } catch {
    void 0;
  }
}

function beginPreparePreviewBuildCache(
  options: PreparePreviewBuildCacheOptions,
): PreparedPreviewWorkspace {
  const workspaceDir = requireAbsolutePath(options.workspaceDir, "workspaceDir");
  const cacheRoot = validateCacheRootPolicy(options.cacheRoot);
  if (pathInside(cacheRoot, workspaceDir) || pathInside(workspaceDir, cacheRoot)) {
    fail("Direktori kerja cache preview wajib terpisah dari cacheRoot");
  }
  const sourceArchivePath = requireAbsolutePath(options.sourceArchivePath, "sourceArchivePath");
  const exportRawPath = requireAbsolutePath(
    options.exportRawPath ?? path.join(workspaceDir, "cache-export.raw"),
    "exportRawPath",
  );
  rmSync(workspaceDir, { recursive: true, force: true });
  mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
  const sourceDir = safeJoin(workspaceDir, "source-snapshot");
  const inputDir = safeJoin(workspaceDir, "input");
  const archivePath = safeJoin(workspaceDir, "build-cache.tar");
  try {
    extractPreviewSourceArchive(sourceArchivePath, sourceDir);
    mkdirSync(inputDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    cleanupFailedPreviewPrepare(options, cacheRoot, workspaceDir);
    throw error;
  }
  return {
    workspaceDir,
    cacheRoot,
    sourceArchivePath,
    exportRawPath,
    sourceDir,
    inputDir,
    archivePath,
  };
}

function finishPreparePreviewBuildCache(
  options: PreparePreviewBuildCacheOptions,
  workspace: PreparedPreviewWorkspace,
): PreviewBuildCacheHandle {
  try {
    const state = buildPreparedState(
      {
        ...options,
        cacheRoot: workspace.cacheRoot,
        workspaceDir: workspace.workspaceDir,
      },
      workspace.sourceDir,
      workspace.inputDir,
      workspace.archivePath,
      workspace.exportRawPath,
    );
    atomicWriteJson(path.join(workspace.workspaceDir, STATE_FILE_NAME), state, 0o600);
    rmSync(workspace.sourceDir, { recursive: true, force: true });
    return createHandle(state);
  } catch (error) {
    cleanupFailedPreviewPrepare(options, workspace.cacheRoot, workspace.workspaceDir);
    throw error;
  }
}

export function preparePreviewBuildCache(
  options: PreparePreviewBuildCacheOptions,
): PreviewBuildCacheHandle {
  const workspace = beginPreparePreviewBuildCache(options);
  return finishPreparePreviewBuildCache(options, workspace);
}

export async function preparePreviewBuildCacheWithTrustedDependencies(
  options: PreparePreviewBuildCacheWithTrustedDependenciesOptions,
): Promise<PreviewBuildCacheHandle> {
  const workspace = beginPreparePreviewBuildCache(options);
  try {
    await buildPreviewDependenciesInTrustedController({
      cacheRoot: workspace.cacheRoot,
      sourceDir: workspace.sourceDir,
      sourceArchivePath: workspace.sourceArchivePath,
      workspaceDir: safeJoin(workspace.workspaceDir, "trusted-dependency-build"),
      identity: {
        repositoryId: options.repositoryId,
        pullNumber: options.pullNumber,
        sessionId: options.sessionId,
        generation: options.generation,
        candidateSha: options.candidateSha,
      },
      platform: options.platform,
      config: options.trustedDependencyBuilder,
      signal: options.signal,
      lifecycleFile: options.lifecycleFile,
      onLifecycle: options.onDependencyBuildLifecycle,
      now: options.now,
    });
  } catch (error) {
    cleanupFailedPreviewPrepare(options, workspace.cacheRoot, workspace.workspaceDir);
    throw error;
  }
  return finishPreparePreviewBuildCache(options, workspace);
}

export function resumePreviewBuildCache(input: {
  cacheRoot: string;
  workspaceDir: string;
  repositoryId: number;
  pullNumber: number;
  sessionId: number;
  generation: number;
  candidateSha: string;
}): PreviewBuildCacheHandle | null {
  const cacheRoot = validateCacheRootPolicy(input.cacheRoot);
  const workspaceDir = requireAbsolutePath(input.workspaceDir, "workspaceDir");
  const stateFile = safeJoin(workspaceDir, STATE_FILE_NAME);
  if (!existsSync(stateFile)) return null;
  let raw: unknown;
  try {
    raw = readJsonFile(stateFile);
  } catch {
    return null;
  }
  let state: PreparedState;
  try {
    state = parsePreparedState(raw);
  } catch {
    return null;
  }
  if (
    state.cacheRoot !== cacheRoot ||
    state.workspaceDir !== workspaceDir ||
    state.manifest.repositoryId !== input.repositoryId ||
    state.manifest.pullNumber !== input.pullNumber ||
    state.manifest.sessionId !== input.sessionId ||
    state.manifest.generation !== input.generation ||
    state.manifest.candidateSha !== input.candidateSha ||
    state.manifest.runId !==
      previewBuildCacheRunId({
        repositoryId: input.repositoryId,
        pullNumber: input.pullNumber,
        sessionId: input.sessionId,
        generation: input.generation,
      })
  ) {
    return null;
  }
  return createHandle(state);
}

export function dropPreviewPrivateBuildCacheIndex(
  cacheRoot: string,
  repositoryId: number,
  pullNumber: number,
): number {
  const cache = openOciBuildCache({
    cacheRoot: requireAbsolutePath(cacheRoot, "cacheRoot"),
  });
  return cache.dropPrivateIndex(
    previewCachePrivateScope(
      requirePositiveInteger(repositoryId, "repositoryId"),
      requirePositiveInteger(pullNumber, "pullNumber"),
    ),
  );
}

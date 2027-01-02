import { copyFileSync, existsSync, lstatSync, mkdtempSync, statfsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  catalogBlobUsage,
  inspectOciBuildCache,
  ociBuildCacheStoreRoot,
  openOciBuildCache,
} from "./oci-build-cache.ts";
import type { OciBuildCache, OciCacheCatalog, OciCacheEntry } from "./oci-build-cache.ts";
import {
  atomicWriteJson,
  ensureDir,
  isRecord,
  isUnknownArray,
  movePath,
  nearestExistingAncestor,
  normalizeRelativePath,
  pathInside,
  randomToken,
  readJsonFile,
  readdirSorted,
  removeDirectory,
  safeJoin,
  sha256File,
  sha256Text,
  stableDigest,
  treeSize,
  validateCacheRootPolicy,
  withFileLock,
} from "./util.ts";

export const GIB = 1024 ** 3;
export const DEFAULT_CACHE_ROOT = "/mnt/model-storage/ci-cache";
export const DEFAULT_MODEL_STORAGE_ROOT = "/mnt/model-storage";
export const CACHE_QUOTA_BYTES = 200 * GIB;
export const CACHE_EVICTION_START_RATIO = 0.8;
export const MIN_MODEL_STORAGE_FREE_BYTES = 120 * GIB;
export const DEFAULT_OCI_PRIVATE_QUOTA_BYTES = 5 * GIB;

export type CacheClass = "models" | "oci" | "pip" | "npm" | "playwright" | "trivy";

export const CACHE_CLASS_QUOTAS: Record<CacheClass, number> = {
  models: 80 * GIB,
  oci: 80 * GIB,
  pip: 20 * GIB,
  npm: 10 * GIB,
  playwright: 5 * GIB,
  trivy: 5 * GIB,
};

const CACHE_CLASSES: CacheClass[] = ["models", "oci", "pip", "npm", "playwright", "trivy"];

const TRUSTED_CACHE_ORIGINS = new Set(["supervisor", "trusted-service", "github-hosted"]);

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

export class CacheError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CacheError";
  }
}

export class CacheIntegrityError extends CacheError {
  constructor(message: string) {
    super(message);
    this.name = "CacheIntegrityError";
  }
}

export class CachePolicyError extends CacheError {
  constructor(message: string) {
    super(message);
    this.name = "CachePolicyError";
  }
}

export interface CacheFileEntry {
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface CacheSource {
  kind: string;
  reference: string;
  digest?: string | undefined;
  revision?: string | undefined;
  url?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface CacheEntrySpec {
  className: string;
  key: string;
  expectedFiles?: CacheFileEntry[] | undefined;
  source?: CacheSource | undefined;
  protectedBy?: string[] | undefined;
  policy?: string | undefined;
}

export interface CacheManifest {
  schemaVersion: 1;
  className: CacheClass;
  key: string;
  createdAt: string;
  lastAccessedAt: string;
  sizeBytes: number;
  files: CacheFileEntry[];
  source: CacheSource;
  provenance: Record<string, unknown>;
  protectedBy: string[];
  policy?: string | undefined;
}

export interface VerifiedCacheEntry {
  ok: boolean;
  errors: string[];
  manifest?: CacheManifest | undefined;
  contentDir?: string | undefined;
}

export interface AcquireCacheEntryOptions {
  cacheRoot?: string | undefined;
  spec: CacheEntrySpec;
  fetch: (destination: string) => void;
  mode?: "warm" | "cold" | undefined;
  coldRoot?: string | undefined;
  now?: (() => Date) | undefined;
}

export interface AcquireCacheEntryResult {
  hit: boolean;
  fetched: boolean;
  cold: boolean;
  contentPath: string;
  manifest?: CacheManifest | undefined;
  quarantinedPaths: string[];
}

export interface PublishCacheEntryOptions {
  cacheRoot: string;
  spec: CacheEntrySpec;
  sourceDir: string;
  origin: string;
  publisherId?: string | undefined;
  provenance?: Record<string, unknown> | undefined;
  now?: (() => Date) | undefined;
}

function isCacheClass(value: string): value is CacheClass {
  return (CACHE_CLASSES as readonly string[]).includes(value);
}

export function resolveCacheClass(value: string): CacheClass {
  const normalized = value.trim().toLowerCase();
  if (isCacheClass(normalized)) return normalized;
  if (["registry", "buildkit", "docker", "build-cache", "oci-buildkit"].includes(normalized)) {
    return "oci";
  }
  if (["ollama", "mineru", "reranker", "model"].includes(normalized)) return "models";
  if (normalized === "python" || normalized === "pip-cache") return "pip";
  if (normalized === "node" || normalized === "npm-cache") return "npm";
  throw new CacheError(`Kelas cache tidak dikenal: ${value}`);
}

function validateCacheKey(key: string): void {
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new CacheError("Kunci cache wajib diisi");
  }
  if (key.includes("\0") || key.length > 1024) {
    throw new CacheError("Kunci cache tidak valid");
  }
}

export function normalizeCacheSpec(
  spec: CacheEntrySpec,
): CacheEntrySpec & { className: CacheClass } {
  validateCacheKey(spec.key);
  const className = resolveCacheClass(spec.className);
  const expectedFiles = spec.expectedFiles ? normalizeFileEntries(spec.expectedFiles) : undefined;
  return {
    className,
    key: spec.key,
    ...(expectedFiles ? { expectedFiles } : {}),
    ...(spec.source ? { source: spec.source } : {}),
    ...(spec.protectedBy ? { protectedBy: [...new Set(spec.protectedBy)].sort() } : {}),
    ...(spec.policy ? { policy: spec.policy } : {}),
  };
}

export function normalizeFileEntries(entries: CacheFileEntry[]): CacheFileEntry[] {
  const result: CacheFileEntry[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const relative = normalizeRelativePath(entry.path);
    if (seen.has(relative)) throw new CacheError(`Entri file duplikat: ${relative}`);
    seen.add(relative);
    if (!Number.isInteger(entry.sizeBytes) || entry.sizeBytes < 0) {
      throw new CacheError(`Ukuran file tidak valid untuk ${relative}`);
    }
    if (!SHA256_PATTERN.test(entry.sha256)) {
      throw new CacheError(`SHA-256 file tidak valid untuk ${relative}`);
    }
    result.push({ path: relative, sizeBytes: entry.sizeBytes, sha256: entry.sha256 });
  }
  return result.sort((left, right) => left.path.localeCompare(right.path));
}

export function collectFileEntries(directory: string, relative = ""): CacheFileEntry[] {
  const absolute = relative ? path.join(directory, relative) : directory;
  if (!existsSync(absolute)) throw new CacheError(`Direktori cache tidak ditemukan: ${absolute}`);
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink()) {
    throw new CachePolicyError(
      `Simbolik tautan tidak diizinkan di cache: ${relative || directory}`,
    );
  }
  if (stat.isFile()) {
    return [
      {
        path: normalizeRelativePath(relative),
        sizeBytes: stat.size,
        sha256: sha256File(absolute),
      },
    ];
  }
  if (!stat.isDirectory()) {
    throw new CachePolicyError(`Jenis berkas cache tidak didukung: ${relative || directory}`);
  }
  const entries: CacheFileEntry[] = [];
  for (const name of readdirSorted(absolute)) {
    entries.push(...collectFileEntries(directory, relative ? `${relative}/${name}` : name));
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

export function contentDigest(files: CacheFileEntry[]): string {
  return stableDigest(
    files.map((file) => ({ path: file.path, bytes: file.sizeBytes, sha256: file.sha256 })),
  );
}

export function totalFileSize(files: CacheFileEntry[]): number {
  return files.reduce((total, file) => total + file.sizeBytes, 0);
}

export function verifyFileEntries(actual: CacheFileEntry[], expected: CacheFileEntry[]): string[] {
  const errors: string[] = [];
  const actualMap = new Map(actual.map((file) => [file.path, file]));
  const expectedMap = new Map(expected.map((file) => [file.path, file]));
  for (const [filePath, expectedEntry] of expectedMap) {
    const actualEntry = actualMap.get(filePath);
    if (!actualEntry) {
      errors.push(`Berkas cache hilang: ${filePath}`);
      continue;
    }
    if (actualEntry.sizeBytes !== expectedEntry.sizeBytes) {
      errors.push(
        `Ukuran berkas cache tidak cocok untuk ${filePath}: ${String(actualEntry.sizeBytes)} != ${String(expectedEntry.sizeBytes)}`,
      );
    }
    if (actualEntry.sha256 !== expectedEntry.sha256) {
      errors.push(`SHA-256 berkas cache tidak cocok untuk ${filePath}`);
    }
  }
  for (const filePath of actualMap.keys()) {
    if (!expectedMap.has(filePath)) errors.push(`Berkas cache tidak terduga: ${filePath}`);
  }
  return errors;
}

export function cacheEntryPath(cacheRoot: string, className: CacheClass, key: string): string {
  return safeJoin(cacheRoot, "entries", className, sha256Text(key));
}

function isCacheManifest(value: unknown): value is CacheManifest {
  if (!isRecord(value)) return false;
  if (value["schemaVersion"] !== 1) return false;
  if (typeof value["className"] !== "string" || typeof value["key"] !== "string") return false;
  if (typeof value["createdAt"] !== "string" || typeof value["lastAccessedAt"] !== "string") {
    return false;
  }
  if (typeof value["sizeBytes"] !== "number") return false;
  if (!isUnknownArray(value["files"])) return false;
  if (!isRecord(value["source"])) return false;
  if (!isRecord(value["provenance"])) return false;
  if (!isUnknownArray(value["protectedBy"])) return false;
  if (!(CACHE_CLASSES as string[]).includes(value["className"])) return false;
  for (const file of value["files"]) {
    if (
      !isRecord(file) ||
      typeof file["path"] !== "string" ||
      typeof file["sizeBytes"] !== "number" ||
      typeof file["sha256"] !== "string"
    ) {
      return false;
    }
  }
  return value["protectedBy"].every((item) => typeof item === "string");
}

export function verifyCacheEntry(entryDir: string, expectedKey?: string): VerifiedCacheEntry {
  const errors: string[] = [];
  const manifestPath = path.join(entryDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    return { ok: false, errors: ["Manifest cache tidak ditemukan"] };
  }
  let raw: unknown;
  try {
    raw = readJsonFile(manifestPath);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Manifest cache tidak dapat dibaca: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  if (!isCacheManifest(raw)) {
    return { ok: false, errors: ["Struktur manifest cache tidak valid"] };
  }
  const manifest = raw;
  if (expectedKey !== undefined && manifest.key !== expectedKey) {
    errors.push("Kunci manifest cache tidak cocok");
  }
  let files: CacheFileEntry[];
  try {
    files = normalizeFileEntries(manifest.files);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Daftar berkas manifest cache tidak valid: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  if (manifest.sizeBytes !== totalFileSize(files)) {
    errors.push("Ukuran total manifest cache tidak cocok");
  }
  const contentDir = path.join(entryDir, "content");
  if (!existsSync(contentDir)) {
    errors.push("Direktori konten cache tidak ditemukan");
    return { ok: false, errors };
  }
  let actual: CacheFileEntry[];
  try {
    actual = collectFileEntries(contentDir);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Konten cache tidak dapat diverifikasi: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  errors.push(...verifyFileEntries(actual, files));
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, errors: [], manifest, contentDir };
}

function quarantineDirectory(
  cacheRoot: string,
  sourcePath: string,
  reason: string,
  details: Record<string, unknown> = {},
): string | null {
  if (!existsSync(sourcePath)) return null;
  const quarantineRoot = safeJoin(cacheRoot, "quarantine");
  ensureDir(quarantineRoot);
  const destination = safeJoin(
    quarantineRoot,
    `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomToken(4)}`,
  );
  movePath(sourcePath, destination);
  if (existsSync(destination) && lstatSync(destination).isDirectory()) {
    atomicWriteJson(
      path.join(destination, "quarantine.json"),
      {
        schemaVersion: 1,
        reason,
        quarantinedAt: new Date().toISOString(),
        sourcePath,
        ...details,
      },
      0o600,
    );
  }
  return destination;
}

function updateLastAccess(entryDir: string, manifest: CacheManifest, now: () => Date): void {
  const updated: CacheManifest = { ...manifest, lastAccessedAt: now().toISOString() };
  atomicWriteJson(path.join(entryDir, "manifest.json"), updated, 0o600);
}

function buildManifest(
  normalized: ReturnType<typeof normalizeCacheSpec>,
  files: CacheFileEntry[],
  now: () => Date,
  provenance: Record<string, unknown>,
): CacheManifest {
  const timestamp = now().toISOString();
  return {
    schemaVersion: 1,
    className: normalized.className,
    key: normalized.key,
    createdAt: timestamp,
    lastAccessedAt: timestamp,
    sizeBytes: totalFileSize(files),
    files,
    source: normalized.source ?? {
      kind: normalized.className,
      reference: normalized.key,
    },
    provenance,
    protectedBy: normalized.protectedBy ?? [`key:${normalized.key}`],
    ...(normalized.policy ? { policy: normalized.policy } : {}),
  };
}

export function acquireCacheEntry(options: AcquireCacheEntryOptions): AcquireCacheEntryResult {
  const normalized = normalizeCacheSpec(options.spec);
  const now = options.now ?? (() => new Date());
  if (options.mode === "cold") {
    const coldRoot =
      options.coldRoot ?? mkdtempSync(path.join(tmpdir(), "ephemeral-staging-cold-"));
    ensureDir(coldRoot);
    const contentDir = safeJoin(
      coldRoot,
      "content",
      normalized.className,
      sha256Text(normalized.key),
    );
    ensureDir(contentDir);
    options.fetch(contentDir);
    let files: CacheFileEntry[];
    try {
      files = collectFileEntries(contentDir);
    } catch (error) {
      const quarantined = quarantineDirectory(coldRoot, contentDir, "fetch-gagal-diverifikasi", {
        key: normalized.key,
        detail: String(error),
      });
      throw new CacheIntegrityError(
        `Verifikasi cache cold gagal${quarantined ? ` (dikarantina di ${quarantined})` : ""}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (normalized.expectedFiles) {
      const errors = verifyFileEntries(files, normalized.expectedFiles);
      if (errors.length > 0) {
        const quarantined = quarantineDirectory(coldRoot, contentDir, "fetch-tidak-cocok", {
          key: normalized.key,
          errors,
        });
        throw new CacheIntegrityError(
          `Verifikasi cache cold gagal${quarantined ? ` (dikarantina di ${quarantined})` : ""}: ${errors.join("; ")}`,
        );
      }
    }
    return {
      hit: false,
      fetched: true,
      cold: true,
      contentPath: contentDir,
      manifest: buildManifest(normalized, files, now, { cold: true }),
      quarantinedPaths: [],
    };
  }

  const cacheRoot = options.cacheRoot ?? DEFAULT_CACHE_ROOT;
  ensureDir(cacheRoot);
  ensureDir(safeJoin(cacheRoot, "entries"));
  ensureDir(safeJoin(cacheRoot, "quarantine"));
  ensureDir(safeJoin(cacheRoot, "tmp"));
  const lockFile = safeJoin(
    cacheRoot,
    "locks",
    `${normalized.className}-${sha256Text(normalized.key)}.lock`,
  );
  return withFileLock(lockFile, () => {
    const quarantinedPaths: string[] = [];
    const entryDir = cacheEntryPath(cacheRoot, normalized.className, normalized.key);
    if (existsSync(entryDir)) {
      const verified = verifyCacheEntry(entryDir, normalized.key);
      if (verified.ok && verified.manifest) {
        const expectedErrors = normalized.expectedFiles
          ? verifyFileEntries(verified.manifest.files, normalized.expectedFiles)
          : [];
        if (expectedErrors.length === 0) {
          updateLastAccess(entryDir, verified.manifest, now);
          return {
            hit: true,
            fetched: false,
            cold: false,
            contentPath: path.join(entryDir, "content"),
            manifest: verified.manifest,
            quarantinedPaths,
          };
        }
        const quarantined = quarantineDirectory(cacheRoot, entryDir, "isi-tidak-cocok", {
          className: normalized.className,
          key: normalized.key,
          errors: expectedErrors,
        });
        if (quarantined) quarantinedPaths.push(quarantined);
      } else {
        const quarantined = quarantineDirectory(cacheRoot, entryDir, "entri-rusak", {
          className: normalized.className,
          key: normalized.key,
          errors: verified.errors,
        });
        if (quarantined) quarantinedPaths.push(quarantined);
      }
    }

    const tempDir = safeJoin(
      cacheRoot,
      "tmp",
      `${normalized.className}-${sha256Text(normalized.key).slice(0, 16)}-${randomToken(6)}`,
    );
    ensureDir(tempDir);
    const contentDir = path.join(tempDir, "content");
    ensureDir(contentDir);
    try {
      options.fetch(contentDir);
    } catch (error) {
      removeDirectory(tempDir);
      throw error;
    }
    let files: CacheFileEntry[];
    try {
      files = collectFileEntries(contentDir);
    } catch (error) {
      const quarantined = quarantineDirectory(cacheRoot, tempDir, "fetch-tidak-valid", {
        className: normalized.className,
        key: normalized.key,
        detail: error instanceof Error ? error.message : String(error),
      });
      if (quarantined) quarantinedPaths.push(quarantined);
      throw new CacheIntegrityError(
        `Verifikasi cache gagal untuk ${normalized.key}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (normalized.expectedFiles) {
      const errors = verifyFileEntries(files, normalized.expectedFiles);
      if (errors.length > 0) {
        const quarantined = quarantineDirectory(cacheRoot, tempDir, "fetch-tidak-cocok", {
          className: normalized.className,
          key: normalized.key,
          errors,
        });
        if (quarantined) quarantinedPaths.push(quarantined);
        throw new CacheIntegrityError(
          `Verifikasi cache gagal untuk ${normalized.key}: ${errors.join("; ")}`,
        );
      }
    }
    const manifest = buildManifest(normalized, files, now, {
      fetchedAt: now().toISOString(),
    });
    atomicWriteJson(path.join(tempDir, "manifest.json"), manifest, 0o600);
    const parent = path.dirname(entryDir);
    ensureDir(parent);
    if (existsSync(entryDir)) {
      const quarantined = quarantineDirectory(cacheRoot, entryDir, "entri-tidak-valid", {
        className: normalized.className,
        key: normalized.key,
      });
      if (quarantined) quarantinedPaths.push(quarantined);
    }
    movePath(tempDir, entryDir);
    return {
      hit: false,
      fetched: true,
      cold: false,
      contentPath: path.join(entryDir, "content"),
      manifest,
      quarantinedPaths,
    };
  });
}

export function publishCacheEntry(options: PublishCacheEntryOptions): CacheManifest {
  if (!TRUSTED_CACHE_ORIGINS.has(options.origin)) {
    throw new CachePolicyError(
      `Asal publikasi cache tidak tepercaya: ${options.origin}. Hanya layanan tepercaya atau supervisor yang boleh menerbitkan cache.`,
    );
  }
  const normalized = normalizeCacheSpec(options.spec);
  const now = options.now ?? (() => new Date());
  if (!existsSync(options.sourceDir)) {
    throw new CacheError(`Sumber cache tidak ditemukan: ${options.sourceDir}`);
  }
  const files = collectFileEntries(options.sourceDir);
  if (normalized.expectedFiles) {
    const errors = verifyFileEntries(files, normalized.expectedFiles);
    if (errors.length > 0) {
      throw new CacheIntegrityError(
        `Konten cache tidak cocok sebelum publikasi: ${errors.join("; ")}`,
      );
    }
  }
  const cacheRoot = options.cacheRoot;
  ensureDir(cacheRoot);
  ensureDir(safeJoin(cacheRoot, "entries"));
  ensureDir(safeJoin(cacheRoot, "quarantine"));
  ensureDir(safeJoin(cacheRoot, "tmp"));
  const lockFile = safeJoin(
    cacheRoot,
    "locks",
    `${normalized.className}-${sha256Text(normalized.key)}.lock`,
  );
  return withFileLock(lockFile, () => {
    const entryDir = cacheEntryPath(cacheRoot, normalized.className, normalized.key);
    if (existsSync(entryDir)) {
      const existing = verifyCacheEntry(entryDir, normalized.key);
      if (existing.ok && existing.manifest) {
        if (contentDigest(existing.manifest.files) === contentDigest(files)) {
          updateLastAccess(entryDir, existing.manifest, now);
          return existing.manifest;
        }
      }
      quarantineDirectory(cacheRoot, entryDir, "publikasi-pengganti", {
        className: normalized.className,
        key: normalized.key,
      });
    }
    const tempDir = safeJoin(
      cacheRoot,
      "tmp",
      `${normalized.className}-${sha256Text(normalized.key).slice(0, 16)}-${randomToken(6)}`,
    );
    const contentDir = path.join(tempDir, "content");
    ensureDir(contentDir);
    for (const file of files) {
      const source = safeJoin(options.sourceDir, file.path);
      const destination = safeJoin(contentDir, file.path);
      ensureDir(path.dirname(destination));
      copyFileSync(source, destination);
    }
    const copiedFiles = collectFileEntries(contentDir);
    const copyErrors = verifyFileEntries(copiedFiles, files);
    if (copyErrors.length > 0) {
      const quarantined = quarantineDirectory(cacheRoot, tempDir, "salinan-tidak-utuh", {
        className: normalized.className,
        key: normalized.key,
        errors: copyErrors,
      });
      throw new CacheIntegrityError(
        `Salinan cache tidak utuh${quarantined ? ` (dikarantina di ${quarantined})` : ""}: ${copyErrors.join("; ")}`,
      );
    }
    const manifest = buildManifest(normalized, copiedFiles, now, {
      ...options.provenance,
      publisher: {
        origin: options.origin,
        id: options.publisherId ?? options.origin,
      },
    });
    atomicWriteJson(path.join(tempDir, "manifest.json"), manifest, 0o600);
    movePath(tempDir, entryDir);
    return manifest;
  });
}

export interface CacheEntryInfo {
  className: CacheClass;
  key: string;
  path: string;
  sizeBytes: number;
  lastAccessedAt: string;
  protectedBy: string[];
  valid: boolean;
}

export interface OciCacheInventory {
  storeRoot: string;
  present: boolean;
  physicalBytes: number;
  sharedBytes: number;
  privateBytes: number;
  privateBytesByScope: Record<string, number>;
  uniqueBlobBytes: number;
  entryCount: number;
  sharedEntryCount: number;
  privateEntryCount: number;
  leaseCount: number;
  catalogValid: boolean;
}

export interface CacheStats {
  cacheRoot: string;
  totalBytes: number;
  byClass: Record<CacheClass, number>;
  entryCount: number;
  entries: CacheEntryInfo[];
  oci: OciCacheInventory;
  plugin: {
    quotaBytes: number;
    evictionStartBytes: number;
    classQuotas: Record<CacheClass, number>;
  };
}

function emptyClassTotals(): Record<CacheClass, number> {
  return { models: 0, oci: 0, pip: 0, npm: 0, playwright: 0, trivy: 0 };
}

const OCI_BLOB_PATH_PATTERN = /^blobs\/sha256\/([0-9a-f]{64})$/;

function allocatedFileBytes(stat: { size: number; blocks: number }): number {
  return stat.blocks > 0 ? stat.blocks * 512 : stat.size;
}

function openFileTreeSize(
  root: string,
  seenInodes = new Map<string, number>(),
  blobSizes?: Map<string, number>,
  relative = "",
): number {
  if (!existsSync(root)) return 0;
  const stat = lstatSync(root);
  if (stat.isSymbolicLink()) return 0;
  if (stat.isFile()) {
    const inodeKey = stat.ino !== 0 ? `${String(stat.dev)}:${String(stat.ino)}` : root;
    if (seenInodes.has(inodeKey)) return 0;
    seenInodes.set(inodeKey, stat.size);
    if (blobSizes !== undefined) {
      const match = OCI_BLOB_PATH_PATTERN.exec(relative);
      if (match?.[1] !== undefined) blobSizes.set(match[1], stat.size);
    }
    return allocatedFileBytes(stat);
  }
  if (!stat.isDirectory()) return 0;
  let total = 0;
  for (const name of readdirSorted(root)) {
    total += openFileTreeSize(
      path.join(root, name),
      seenInodes,
      blobSizes,
      relative === "" ? name : `${relative}/${name}`,
    );
  }
  return total;
}

export function inspectOciCacheInventory(cacheRoot: string): OciCacheInventory {
  const storeRoot = ociBuildCacheStoreRoot(cacheRoot);
  const inventory: OciCacheInventory = {
    storeRoot,
    present: existsSync(storeRoot),
    physicalBytes: 0,
    sharedBytes: 0,
    privateBytes: 0,
    privateBytesByScope: {},
    uniqueBlobBytes: 0,
    entryCount: 0,
    sharedEntryCount: 0,
    privateEntryCount: 0,
    leaseCount: 0,
    catalogValid: true,
  };
  if (!inventory.present) return inventory;
  let catalog: OciCacheCatalog | null = null;
  try {
    catalog = inspectOciBuildCache(cacheRoot).catalog;
  } catch {
    inventory.catalogValid = false;
  }
  const blobSizes = new Map<string, number>();
  inventory.physicalBytes = openFileTreeSize(
    storeRoot,
    new Map(),
    catalog === null ? undefined : blobSizes,
  );
  if (catalog === null) return inventory;
  const usage = catalogBlobUsage(catalog, blobSizes);
  return {
    ...inventory,
    sharedBytes: usage.sharedBytes,
    privateBytes: usage.privateBytes,
    privateBytesByScope: Object.fromEntries(usage.privateBytesByScope),
    uniqueBlobBytes: usage.totalBytes,
    entryCount: catalog.entries.length,
    sharedEntryCount: catalog.entries.filter((entry) => entry.scope.kind === "shared").length,
    privateEntryCount: catalog.entries.filter((entry) => entry.scope.kind === "private").length,
    leaseCount: catalog.leases.length,
  };
}

export function scanCache(cacheRoot: string): CacheStats {
  const byClass = emptyClassTotals();
  const entries: CacheEntryInfo[] = [];
  for (const className of CACHE_CLASSES) {
    const classDir = safeJoin(cacheRoot, "entries", className);
    if (!existsSync(classDir)) continue;
    for (const hashedKey of readdirSorted(classDir)) {
      const entryDir = safeJoin(classDir, hashedKey);
      if (!lstatSync(entryDir).isDirectory()) continue;
      const manifestPath = path.join(entryDir, "manifest.json");
      let manifest: CacheManifest | undefined;
      try {
        const raw: unknown = readJsonFile(manifestPath);
        if (isCacheManifest(raw)) manifest = raw;
      } catch {
        manifest = undefined;
      }
      const sizeBytes = existsSync(entryDir) ? treeSize(entryDir) : 0;
      const lastAccessedAt =
        manifest?.lastAccessedAt ??
        (existsSync(manifestPath)
          ? statSync(manifestPath).mtime.toISOString()
          : new Date(0).toISOString());
      const verified = existsSync(entryDir) ? verifyCacheEntry(entryDir) : { ok: false };
      byClass[className] += sizeBytes;
      entries.push({
        className,
        key: manifest?.key ?? hashedKey,
        path: entryDir,
        sizeBytes,
        lastAccessedAt,
        protectedBy: manifest?.protectedBy ?? [],
        valid: verified.ok,
      });
    }
  }
  const oci = inspectOciCacheInventory(cacheRoot);
  byClass.oci += oci.physicalBytes;
  const totalBytes = Object.values(byClass).reduce((total, value) => total + value, 0);
  return {
    cacheRoot,
    totalBytes,
    byClass,
    entryCount: entries.length,
    entries: entries.sort((left, right) => left.lastAccessedAt.localeCompare(right.lastAccessedAt)),
    oci,
    plugin: {
      quotaBytes: CACHE_QUOTA_BYTES,
      evictionStartBytes: Math.floor(CACHE_QUOTA_BYTES * CACHE_EVICTION_START_RATIO),
      classQuotas: { ...CACHE_CLASS_QUOTAS },
    },
  };
}

export interface EvictionOptions {
  cacheRoot: string;
  quotaBytes?: number | undefined;
  evictionStartRatio?: number | undefined;
  classQuotas?: Partial<Record<CacheClass, number>> | undefined;
  protectedTags?: string[] | undefined;
  activeRuns?: string[] | undefined;
  protectedKeys?: string[] | undefined;
  ociPrivateQuotaBytes?: number | undefined;
  ociPrivateQuotas?: ReadonlyMap<string, number> | Record<string, number> | undefined;
  now?: (() => Date) | undefined;
}

export interface EvictedEntry {
  className: CacheClass;
  key: string;
  path: string;
  sizeBytes: number;
}

export interface EvictionResult {
  evicted: EvictedEntry[];
  freedBytes: number;
  totalBytesBefore: number;
  totalBytesAfter: number;
  byClassBefore: Record<CacheClass, number>;
  byClassAfter: Record<CacheClass, number>;
  protectedBytes: number;
  started: boolean;
  warnings: string[];
  oci?: {
    physicalBytesBefore: number;
    physicalBytesAfter: number;
    privateBytesBefore: number;
    privateBytesAfter: number;
    removedEntryIds: string[];
    removedBlobDigests: string[];
  };
}

export function isCacheEntryProtected(
  entry: CacheEntryInfo,
  protectedTags: Set<string>,
  protectedKeys: Set<string>,
): boolean {
  if (protectedKeys.has(entry.key)) return true;
  return entry.protectedBy.some((tag) => protectedTags.has(tag));
}

export function evictCache(options: EvictionOptions): EvictionResult {
  const quotaBytes = options.quotaBytes ?? CACHE_QUOTA_BYTES;
  const ratio = options.evictionStartRatio ?? CACHE_EVICTION_START_RATIO;
  const classQuotas: Record<CacheClass, number> = {
    ...CACHE_CLASS_QUOTAS,
    ...options.classQuotas,
  };
  const protectedTags = new Set([
    "ref:main",
    "ref:staging",
    ...(options.protectedTags ?? []),
    ...(options.activeRuns ?? []).map((runKey) => `run:${runKey}`),
  ]);
  const protectedKeys = new Set(options.protectedKeys ?? []);
  const stats = scanCache(options.cacheRoot);
  const before = { ...stats.byClass };
  const totalBefore = stats.totalBytes;
  const evicted: EvictedEntry[] = [];
  const warnings: string[] = [];
  const startThreshold = Math.floor(quotaBytes * ratio);
  const byClass = { ...stats.byClass };
  let protectedBytes = 0;
  const legacyEntries = [...stats.entries].sort((left, right) =>
    left.lastAccessedAt.localeCompare(right.lastAccessedAt),
  );
  for (const entry of legacyEntries) {
    if (isCacheEntryProtected(entry, protectedTags, protectedKeys)) {
      protectedBytes += entry.sizeBytes;
    }
  }
  let started = totalBefore > startThreshold;
  const storeRoot = ociBuildCacheStoreRoot(options.cacheRoot);
  let ociCache: OciBuildCache | null = null;
  let ociInventory = stats.oci;
  const ociPhysicalBefore = ociInventory.physicalBytes;
  const ociPrivateBefore = ociInventory.privateBytes;
  let ociPhysical = ociPhysicalBefore;
  const legacyByClass: Record<CacheClass, number> = { ...stats.byClass };
  legacyByClass.oci = Math.max(0, legacyByClass.oci - ociPhysicalBefore);
  const ociRemovedEntryIds: string[] = [];
  const ociRemovedBlobDigests: string[] = [];
  const addOciEvictedEntries = (removedEntryIds: readonly string[], freedBytes: number): void => {
    if (removedEntryIds.length === 0) return;
    const sizeBytes = removedEntryIds.length === 1 ? Math.max(0, freedBytes) : 0;
    for (const id of removedEntryIds) {
      evicted.push({
        className: "oci",
        key: `oci:${id}`,
        path: storeRoot,
        sizeBytes,
      });
    }
  };
  if (ociInventory.present) {
    try {
      ociCache = openOciBuildCache({ cacheRoot: options.cacheRoot, now: options.now });
    } catch (error) {
      warnings.push(
        `Katalog cache OCI tidak dapat dibuka untuk eviction: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const refreshOciInventory = (): OciCacheInventory => {
    ociInventory = inspectOciCacheInventory(options.cacheRoot);
    return ociInventory;
  };
  const readOciCatalog = (): OciCacheCatalog | null => {
    if (ociCache === null) return null;
    try {
      return ociCache.catalog();
    } catch (error) {
      warnings.push(
        `Katalog cache OCI tidak dapat dibaca untuk eviction: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  };
  let catalog = readOciCatalog();
  const protectedOciEntryIds = new Set<string>();
  for (const entry of catalog?.entries ?? []) {
    if (protectedKeys.has(entry.compatibilityKey)) protectedOciEntryIds.add(entry.id);
  }

  if (ociCache !== null) {
    const explicitQuotas = new Map<string, number>();
    if (options.ociPrivateQuotas instanceof Map) {
      for (const [key, value] of options.ociPrivateQuotas as ReadonlyMap<string, number>) {
        explicitQuotas.set(key, value);
      }
    } else if (isRecord(options.ociPrivateQuotas)) {
      for (const [key, value] of Object.entries(options.ociPrivateQuotas)) {
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
          explicitQuotas.set(key, value);
        }
      }
    }
    const defaultPrivateQuota = options.ociPrivateQuotaBytes ?? DEFAULT_OCI_PRIVATE_QUOTA_BYTES;
    for (const [key, scopeBytes] of Object.entries(ociInventory.privateBytesByScope)) {
      if (scopeBytes > 0 && !explicitQuotas.has(key)) {
        explicitQuotas.set(key, defaultPrivateQuota);
      }
    }
    if (explicitQuotas.size > 0) {
      try {
        const result = ociCache.evict({
          maxPrivateBytes: explicitQuotas,
          protectedTags: [...protectedTags],
          protectedEntryIds: [...protectedOciEntryIds],
        });
        if (result.removedEntryIds.length > 0) {
          ociRemovedEntryIds.push(...result.removedEntryIds);
          ociRemovedBlobDigests.push(...result.removedBlobDigests);
          refreshOciInventory();
          catalog = readOciCatalog();
          const newPhysical = ociInventory.physicalBytes;
          const delta = Math.max(0, ociPhysical - newPhysical);
          ociPhysical = newPhysical;
          addOciEvictedEntries(result.removedEntryIds, delta);
          started = true;
        }
      } catch (error) {
        warnings.push(
          `Gagal menerapkan kuota privat cache OCI: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  byClass.oci = legacyByClass.oci + ociPhysical;
  let total = Object.entries(legacyByClass).reduce(
    (sum, [className, value]) =>
      className === "oci" ? sum + legacyByClass.oci + ociPhysical : sum + value,
    0,
  );
  const leasedOciEntryIds = new Set<string>((catalog?.leases ?? []).map((lease) => lease.entryId));
  const isOciEntryProtected = (entry: OciCacheEntry): boolean =>
    protectedKeys.has(entry.compatibilityKey) ||
    entry.protectedBy.some((tag) => protectedTags.has(tag)) ||
    leasedOciEntryIds.has(entry.id);
  const ociEntryIds = new Set<string>((catalog?.entries ?? []).map((entry) => entry.id));
  const candidates: Array<
    | { kind: "legacy"; at: string; key: string; entry: CacheEntryInfo }
    | { kind: "oci"; at: string; key: string; entry: OciCacheEntry }
  > = [
    ...legacyEntries.map((entry) => ({
      kind: "legacy" as const,
      at: entry.lastAccessedAt,
      key: entry.key,
      entry,
    })),
    ...(catalog?.entries ?? []).map((entry) => ({
      kind: "oci" as const,
      at: entry.lastAccessedAt,
      key: entry.compatibilityKey,
      entry,
    })),
  ].sort((left, right) => left.at.localeCompare(right.at) || left.key.localeCompare(right.key));
  for (const candidate of candidates) {
    const className = candidate.kind === "legacy" ? candidate.entry.className : "oci";
    const overallOver = total > startThreshold;
    const classOver = byClass[className] > classQuotas[className];
    if (!overallOver && !classOver) continue;
    if (candidate.kind === "legacy") {
      const entry = candidate.entry;
      if (isCacheEntryProtected(entry, protectedTags, protectedKeys)) continue;
      try {
        removeDirectory(entry.path);
      } catch (error) {
        warnings.push(
          `Gagal menghapus cache ${entry.key}: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      evicted.push({
        className: entry.className,
        key: entry.key,
        path: entry.path,
        sizeBytes: entry.sizeBytes,
      });
      total -= entry.sizeBytes;
      byClass[entry.className] -= entry.sizeBytes;
      if (entry.className === "oci") {
        legacyByClass.oci = Math.max(0, legacyByClass.oci - entry.sizeBytes);
      }
      started = true;
      continue;
    }
    const entry = candidate.entry;
    if (
      ociCache === null ||
      catalog === null ||
      !ociEntryIds.has(entry.id) ||
      isOciEntryProtected(entry)
    ) {
      continue;
    }
    const protectedEntryIds = [...ociEntryIds].filter((id) => id !== entry.id);
    let result: ReturnType<OciBuildCache["evict"]>;
    try {
      result = ociCache.evict({
        maxTotalBytes: 0,
        protectedTags: [...protectedTags],
        protectedEntryIds,
      });
    } catch (error) {
      warnings.push(
        `Gagal mengevakuasi cache OCI: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (!result.removedEntryIds.includes(entry.id)) continue;
    ociEntryIds.delete(entry.id);
    ociRemovedEntryIds.push(entry.id);
    ociRemovedBlobDigests.push(...result.removedBlobDigests);
    refreshOciInventory();
    const afterPhysical = ociInventory.physicalBytes;
    const delta = Math.max(0, ociPhysical - afterPhysical);
    ociPhysical = afterPhysical;
    evicted.push({
      className: "oci",
      key: `oci:${entry.id}`,
      path: storeRoot,
      sizeBytes: delta,
    });
    total = Math.max(0, total - delta);
    byClass.oci = Math.max(0, byClass.oci - delta);
    started = true;
  }
  if (ociInventory.present) {
    byClass.oci = legacyByClass.oci + ociInventory.physicalBytes;
    total = Object.values(byClass).reduce((sum, value) => sum + value, 0);
  }

  for (const className of CACHE_CLASSES) {
    const quota = classQuotas[className];
    if (byClass[className] > quota) {
      warnings.push(
        `Kuota kelas ${className} tetap terlampaui setelah eviction: ${String(byClass[className])} > ${String(quota)}`,
      );
    }
  }
  if (total > startThreshold) {
    warnings.push(
      `Total cache masih di atas ambang LRU setelah melindungi artefak: ${String(total)} > ${String(startThreshold)}`,
    );
  }
  const ociPhysicalAfter = ociInventory.present ? ociInventory.physicalBytes : 0;
  return {
    evicted,
    freedBytes: Math.max(0, totalBefore - total),
    totalBytesBefore: totalBefore,
    totalBytesAfter: total,
    byClassBefore: before,
    byClassAfter: byClass,
    protectedBytes,
    started,
    warnings,
    oci: {
      physicalBytesBefore: ociPhysicalBefore,
      physicalBytesAfter: ociPhysicalAfter,
      privateBytesBefore: ociPrivateBefore,
      privateBytesAfter: ociInventory.privateBytes,
      removedEntryIds: [...new Set(ociRemovedEntryIds)],
      removedBlobDigests: [...new Set(ociRemovedBlobDigests)],
    },
  };
}

export interface DiskSpaceSample {
  freeBytes: number;
  totalBytes: number;
  path: string;
}

export type DiskSpaceProbe = (directory: string) => DiskSpaceSample;

export const defaultDiskSpaceProbe: DiskSpaceProbe = (directory) => {
  const target = nearestExistingAncestor(directory);
  const stats = statfsSync(target);
  const blockSize = stats.bsize;
  return {
    freeBytes: stats.bavail * blockSize,
    totalBytes: stats.blocks * blockSize,
    path: target,
  };
};

export interface EnsureCacheCapacityOptions {
  cacheRoot: string;
  modelStorageRoot?: string | undefined;
  minFreeBytes?: number | undefined;
  reservedTempBytes?: number | undefined;
  quotaBytes?: number | undefined;
  evictionStartRatio?: number | undefined;
  classQuotas?: Partial<Record<CacheClass, number>> | undefined;
  protectedTags?: string[] | undefined;
  activeRuns?: string[] | undefined;
  protectedKeys?: string[] | undefined;
  ociPrivateQuotaBytes?: number | undefined;
  ociPrivateQuotas?: ReadonlyMap<string, number> | Record<string, number> | undefined;
  mode?: "warm" | "cold" | undefined;
  probe?: DiskSpaceProbe | undefined;
}

export interface EnsureCacheCapacityResult {
  ok: boolean;
  reason?: string | undefined;
  eviction?: EvictionResult | undefined;
  disk?: DiskSpaceSample | undefined;
  modelDisk?: DiskSpaceSample | undefined;
  requiredFreeBytes: number;
}

function mergeEvictionResults(first: EvictionResult, second: EvictionResult): EvictionResult {
  const mergedOci =
    first.oci && second.oci
      ? {
          physicalBytesBefore: first.oci.physicalBytesBefore,
          physicalBytesAfter: second.oci.physicalBytesAfter,
          privateBytesBefore: first.oci.privateBytesBefore,
          privateBytesAfter: second.oci.privateBytesAfter,
          removedEntryIds: [
            ...new Set([...first.oci.removedEntryIds, ...second.oci.removedEntryIds]),
          ],
          removedBlobDigests: [
            ...new Set([...first.oci.removedBlobDigests, ...second.oci.removedBlobDigests]),
          ],
        }
      : (second.oci ?? first.oci);
  return {
    evicted: [...first.evicted, ...second.evicted],
    freedBytes: Math.max(0, first.totalBytesBefore - second.totalBytesAfter),
    totalBytesBefore: first.totalBytesBefore,
    totalBytesAfter: second.totalBytesAfter,
    byClassBefore: first.byClassBefore,
    byClassAfter: second.byClassAfter,
    protectedBytes: second.protectedBytes,
    started: first.started || second.started,
    warnings: [...new Set([...first.warnings, ...second.warnings])],
    ...(mergedOci ? { oci: mergedOci } : {}),
  };
}

function sameFilesystem(left: string, right: string): boolean {
  try {
    return statSync(left).dev === statSync(right).dev;
  } catch {
    return false;
  }
}

export function ensureCacheCapacity(
  options: EnsureCacheCapacityOptions,
): EnsureCacheCapacityResult {
  const cacheRoot = validateCacheRootPolicy(options.cacheRoot);
  const modelStorageRoot = path.resolve(options.modelStorageRoot ?? DEFAULT_MODEL_STORAGE_ROOT);
  const minFreeBytes = options.minFreeBytes ?? MIN_MODEL_STORAGE_FREE_BYTES;
  const reservedTempBytes = options.reservedTempBytes ?? 0;
  const probe = options.probe ?? defaultDiskSpaceProbe;
  const cacheProbePath = nearestExistingAncestor(cacheRoot);
  const modelProbePath = nearestExistingAncestor(modelStorageRoot);
  const checkModelStorage = !sameFilesystem(cacheProbePath, modelProbePath);
  const readDisks = (): { disk: DiskSpaceSample; modelDisk?: DiskSpaceSample } => {
    const disk = probe(cacheProbePath);
    if (!checkModelStorage) return { disk };
    const modelDisk = probe(modelProbePath);
    return { disk, modelDisk };
  };
  const effectiveFree = (samples: { disk: DiskSpaceSample; modelDisk?: DiskSpaceSample }): number =>
    Math.min(samples.disk.freeBytes, samples.modelDisk?.freeBytes ?? samples.disk.freeBytes);
  let eviction: EvictionResult | undefined;
  if (options.mode !== "cold") {
    eviction = evictCache({
      cacheRoot,
      quotaBytes: options.quotaBytes,
      evictionStartRatio: options.evictionStartRatio,
      classQuotas: options.classQuotas,
      protectedTags: options.protectedTags,
      activeRuns: options.activeRuns,
      protectedKeys: options.protectedKeys,
      ociPrivateQuotaBytes: options.ociPrivateQuotaBytes,
      ociPrivateQuotas: options.ociPrivateQuotas,
    });
  }
  let samples: { disk: DiskSpaceSample; modelDisk?: DiskSpaceSample };
  try {
    samples = readDisks();
  } catch (error) {
    return {
      ok: false,
      reason: `Tidak dapat membaca ruang disk ${cacheProbePath}: ${error instanceof Error ? error.message : String(error)}`,
      ...(eviction ? { eviction } : {}),
      requiredFreeBytes: minFreeBytes + reservedTempBytes,
    };
  }
  const requiredFreeBytes = minFreeBytes + reservedTempBytes;
  if (effectiveFree(samples) < requiredFreeBytes && options.mode !== "cold" && eviction) {
    for (;;) {
      const free = effectiveFree(samples);
      if (free >= requiredFreeBytes) break;
      const deficit = requiredFreeBytes - free;
      const targetQuota = Math.max(0, eviction.totalBytesAfter - deficit);
      const extra = evictCache({
        cacheRoot,
        quotaBytes: targetQuota,
        evictionStartRatio: 1,
        classQuotas: options.classQuotas,
        protectedTags: options.protectedTags,
        activeRuns: options.activeRuns,
        protectedKeys: options.protectedKeys,
        ociPrivateQuotaBytes: options.ociPrivateQuotaBytes,
        ociPrivateQuotas: options.ociPrivateQuotas,
      });
      if (extra.evicted.length === 0 || extra.totalBytesAfter >= eviction.totalBytesAfter) {
        break;
      }
      eviction = mergeEvictionResults(eviction, extra);
      try {
        samples = readDisks();
      } catch (error) {
        return {
          ok: false,
          reason: `Tidak dapat membaca ruang disk ${cacheProbePath}: ${error instanceof Error ? error.message : String(error)}`,
          eviction,
          requiredFreeBytes,
        };
      }
    }
  }
  const free = effectiveFree(samples);
  if (free < requiredFreeBytes) {
    const limiting =
      samples.modelDisk !== undefined && samples.modelDisk.freeBytes < samples.disk.freeBytes
        ? samples.modelDisk
        : samples.disk;
    return {
      ok: false,
      reason: `Ruang model disk tidak cukup: bebas ${String(free)} byte pada ${limiting.path} < wajib ${String(requiredFreeBytes)} byte setelah memperhitungkan pekerjaan sementara`,
      eviction,
      disk: samples.disk,
      ...(samples.modelDisk ? { modelDisk: samples.modelDisk } : {}),
      requiredFreeBytes,
    };
  }
  return {
    ok: true,
    eviction,
    disk: samples.disk,
    ...(samples.modelDisk ? { modelDisk: samples.modelDisk } : {}),
    requiredFreeBytes,
  };
}

export interface PeakDiskUsage {
  schemaVersion: 1;
  peakUsedBytes: number;
  peakFreeBytes: number;
  samples: number;
  updatedAt: string;
}

export function recordDiskUsageSample(options: {
  stateFile: string;
  cacheRoot?: string | undefined;
  modelStorageRoot?: string | undefined;
  probe?: DiskSpaceProbe | undefined;
  now?: (() => Date) | undefined;
}): PeakDiskUsage {
  const probe = options.probe ?? defaultDiskSpaceProbe;
  const target = options.cacheRoot
    ? validateCacheRootPolicy(options.cacheRoot)
    : (options.modelStorageRoot ?? DEFAULT_MODEL_STORAGE_ROOT);
  const sample = probe(nearestExistingAncestor(target));
  const now = options.now ?? (() => new Date());
  let current: PeakDiskUsage = {
    schemaVersion: 1,
    peakUsedBytes: 0,
    peakFreeBytes: sample.freeBytes,
    samples: 0,
    updatedAt: now().toISOString(),
  };
  if (existsSync(options.stateFile)) {
    try {
      const parsed: unknown = readJsonFile(options.stateFile);
      if (
        isRecord(parsed) &&
        typeof parsed["peakUsedBytes"] === "number" &&
        typeof parsed["peakFreeBytes"] === "number" &&
        typeof parsed["samples"] === "number"
      ) {
        current = {
          schemaVersion: 1,
          peakUsedBytes: parsed["peakUsedBytes"],
          peakFreeBytes: parsed["peakFreeBytes"],
          samples: parsed["samples"],
          updatedAt:
            typeof parsed["updatedAt"] === "string" ? parsed["updatedAt"] : now().toISOString(),
        };
      }
    } catch {}
  }
  const usedBytes = Math.max(0, sample.totalBytes - sample.freeBytes);
  const next: PeakDiskUsage = {
    schemaVersion: 1,
    peakUsedBytes: Math.max(current.peakUsedBytes, usedBytes),
    peakFreeBytes: Math.min(current.peakFreeBytes, sample.freeBytes),
    samples: current.samples + 1,
    updatedAt: now().toISOString(),
  };
  atomicWriteJson(options.stateFile, next, 0o600);
  return next;
}

export interface ModelCacheSpecification extends CacheEntrySpec {
  className: "models";
  kind: "ollama" | "mineru" | "reranker";
  expectedFiles?: CacheFileEntry[] | undefined;
  expectedMetadata?: Record<string, unknown> | undefined;
}

export interface ModelCacheSpecResult {
  ok: boolean;
  errors: string[];
  specs: ModelCacheSpecification[];
}

function parsePositiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function parseSha256Hex(value: unknown): string | null {
  return typeof value === "string" && SHA256_PATTERN.test(value) ? value : null;
}

function parseRevision(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value) ? value : null;
}

export function validateRerankerChecksumManifest(manifest: unknown): {
  ok: boolean;
  errors: string[];
  files: CacheFileEntry[];
} {
  const errors: string[] = [];
  if (!isRecord(manifest)) {
    return { ok: false, errors: ["Manifest checksum reranker harus berupa object"], files: [] };
  }
  const rawFiles = manifest["files"];
  if (!isRecord(rawFiles)) {
    return { ok: false, errors: ["Manifest checksum reranker tidak memiliki files"], files: [] };
  }
  const files: CacheFileEntry[] = [];
  for (const [name, rawEntry] of Object.entries(rawFiles)) {
    let relative: string;
    try {
      relative = normalizeRelativePath(name);
    } catch {
      errors.push(`Path manifest reranker tidak aman: ${name}`);
      continue;
    }
    if (!isRecord(rawEntry)) {
      errors.push(`Entri manifest reranker tidak valid: ${name}`);
      continue;
    }
    const sizeBytes = parsePositiveInteger(rawEntry["bytes"]);
    const sha256 = parseSha256Hex(rawEntry["sha256"]);
    if (sizeBytes === null) errors.push(`Ukuran manifest reranker tidak valid: ${name}`);
    if (sha256 === null) errors.push(`SHA-256 manifest reranker tidak valid: ${name}`);
    if (sizeBytes !== null && sha256 !== null) {
      files.push({ path: relative, sizeBytes, sha256 });
    }
  }
  for (const required of ["config.json", "model.safetensors"]) {
    if (!files.some((file) => file.path === required)) {
      errors.push(`Berkas wajib reranker tidak ada di manifest: ${required}`);
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    files: files.sort((left, right) => left.path.localeCompare(right.path)),
  };
}

export function modelCacheSpecifications(
  lockPath: string,
  options: {
    rerankerManifest?: unknown;
    requireRerankerManifest?: boolean | undefined;
  } = {},
): ModelCacheSpecResult {
  const errors: string[] = [];
  const specs: ModelCacheSpecification[] = [];
  let lock: unknown;
  try {
    lock = readJsonFile(lockPath);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Lock model tidak dapat dibaca: ${error instanceof Error ? error.message : String(error)}`,
      ],
      specs: [],
    };
  }
  if (!isRecord(lock)) return { ok: false, errors: ["Lock model harus berupa object"], specs: [] };

  const ollama = lock["ollama"];
  if (isRecord(ollama)) {
    for (const [name, rawEntry] of Object.entries(ollama)) {
      if (!isRecord(rawEntry)) {
        errors.push(`Entri Ollama tidak valid: ${name}`);
        continue;
      }
      const digest = parseSha256Hex(rawEntry["digest"]);
      const size = parsePositiveInteger(rawEntry["size"]);
      if (!name.trim() || digest === null || size === null) {
        errors.push(`Entri Ollama tidak valid: ${name}`);
        continue;
      }
      specs.push({
        className: "models",
        key: `ollama:${name}@${digest}`,
        kind: "ollama",
        source: {
          kind: "ollama",
          reference: name,
          digest,
          metadata: { size },
        },
        expectedMetadata: { name, digest, size },
        protectedBy: ["ref:main", "ref:staging"],
      });
    }
  } else {
    errors.push("Lock model tidak memuat ollama");
  }

  const mineru = lock["mineru"];
  if (isRecord(mineru)) {
    const revisionKey = "opendatalab/MinerU-4_models_torch";
    const revision = parseRevision(mineru[revisionKey]);
    const rawFiles = mineru["files"];
    if (revision === null) {
      errors.push("Revisi MinerU pada lock model tidak valid");
    } else if (!isRecord(rawFiles) || Object.keys(rawFiles).length === 0) {
      errors.push("Manifest berkas MinerU pada lock model tidak valid");
    } else {
      const files: CacheFileEntry[] = [];
      for (const [name, rawEntry] of Object.entries(rawFiles)) {
        let relative: string;
        try {
          relative = normalizeRelativePath(name);
        } catch {
          errors.push(`Path MinerU tidak aman: ${name}`);
          continue;
        }
        if (!isRecord(rawEntry)) {
          errors.push(`Entri MinerU tidak valid: ${name}`);
          continue;
        }
        const sizeBytes = parsePositiveInteger(rawEntry["bytes"]);
        const sha256 = parseSha256Hex(rawEntry["sha256"]);
        if (sizeBytes === null || sha256 === null) {
          errors.push(`Entri MinerU tidak valid: ${name}`);
          continue;
        }
        files.push({ path: relative, sizeBytes, sha256 });
      }
      if (files.length > 0) {
        specs.push({
          className: "models",
          key: `mineru:${revisionKey}@${revision}`,
          kind: "mineru",
          expectedFiles: files.sort((left, right) => left.path.localeCompare(right.path)),
          source: {
            kind: "mineru",
            reference: revisionKey,
            revision,
          },
          protectedBy: ["ref:main", "ref:staging"],
        });
      }
    }
  } else {
    errors.push("Lock model tidak memuat mineru");
  }

  const reranker = lock["reranker"];
  if (isRecord(reranker)) {
    const repository = typeof reranker["repository"] === "string" ? reranker["repository"] : "";
    const revision = parseRevision(reranker["revision"]);
    if (!repository || revision === null) {
      errors.push("Entri reranker pada lock model tidak valid");
    } else if (options.rerankerManifest !== undefined) {
      const validation = validateRerankerChecksumManifest(options.rerankerManifest);
      if (!validation.ok) {
        errors.push(...validation.errors.map((error) => `Reranker: ${error}`));
      } else {
        specs.push({
          className: "models",
          key: `reranker:${repository}@${revision}`,
          kind: "reranker",
          expectedFiles: validation.files,
          source: { kind: "reranker", reference: repository, revision },
          protectedBy: ["ref:main", "ref:staging"],
        });
      }
    } else if (options.requireRerankerManifest) {
      errors.push("Manifest checksum reranker wajib tersedia dan ditinjau");
    } else {
      specs.push({
        className: "models",
        key: `reranker:${repository}@${revision}`,
        kind: "reranker",
        source: { kind: "reranker", reference: repository, revision },
        protectedBy: ["ref:main", "ref:staging"],
      });
    }
  } else {
    errors.push("Lock model tidak memuat reranker");
  }
  return { ok: errors.length === 0, errors, specs };
}

export interface BuildCacheTarget {
  id: string;
  dockerfile: string;
  target: string;
  platform: string;
  slug: string;
}

export interface BuildCacheProvenance {
  runId: string;
  runAttempt: string;
  sha: string;
  target: BuildCacheTarget;
  imageTag: string;
  imageDigest: string;
  cacheBackend: string;
  cacheRef?: string | undefined;
  cacheInput?:
    | {
        key: string;
        dockerfile: string;
        target: string;
        platform: string;
        baseImage: string;
        builderVersion: string;
        stage?: "dependencies" | "runtime" | undefined;
        dependencyKey?: string | undefined;
        runtimeFamilyKey?: string | undefined;
        runtimeExactKey?: string | undefined;
      }
    | undefined;
}

export interface BuildCacheExport {
  directory: string;
  digest: string;
  sizeBytes: number;
  files: CacheFileEntry[];
}

export interface BuildCacheMetadata {
  schemaVersion: 1;
  status: "success" | "failed";
  createdAt: string;
  provenance: BuildCacheProvenance;
  cacheExport?: BuildCacheExport | undefined;
  error?: string | undefined;
}

const FORBIDDEN_CACHE_PATH =
  /(?:^|\/)(?:\.env(?:\..+)?|id_rsa|id_ed25519|.*\.(?:pem|key|p12|pfx))$/i;
const FORBIDDEN_CACHE_DIRECTORY =
  /(?:^|\/)(?:tests?|fixtures?|__fixtures__|mocks?|playwright-report|test-results)(?:\/|$)/i;

export function validateBuildCacheContentPolicy(files: CacheFileEntry[]): string[] {
  const errors: string[] = [];
  for (const file of files) {
    if (FORBIDDEN_CACHE_DIRECTORY.test(file.path)) {
      errors.push(`Data uji tidak boleh masuk cache build: ${file.path}`);
      continue;
    }
    if (FORBIDDEN_CACHE_PATH.test(file.path)) {
      if (file.path.endsWith(".env.example") || file.path.endsWith(".env.sample")) continue;
      errors.push(
        `Rahasia atau konfigurasi environment tidak boleh masuk cache build: ${file.path}`,
      );
    }
  }
  return errors;
}

function validateProvenance(provenance: BuildCacheProvenance): string[] {
  const errors: string[] = [];
  if (!provenance.runId.trim()) errors.push("runId provenance wajib diisi");
  if (!/^\d+$/.test(provenance.runAttempt)) errors.push("runAttempt provenance harus angka");
  if (!/^[0-9a-f]{40}$/.test(provenance.sha)) errors.push("SHA provenance harus SHA Git penuh");
  if (!provenance.target.id || !provenance.target.dockerfile || !provenance.target.platform) {
    errors.push("Target provenance build tidak lengkap");
  }
  if (!IMAGE_DIGEST_PATTERN.test(provenance.imageDigest)) {
    errors.push("Digest image provenance harus sha256 penuh");
  }
  if (!provenance.cacheBackend.trim()) errors.push("Backend cache provenance wajib diisi");
  return errors;
}

export function writeBuildCacheMetadata(options: {
  metadataPath: string;
  status: "success" | "failed";
  provenance: BuildCacheProvenance;
  exportDir?: string | undefined;
  error?: string | undefined;
  now?: (() => Date) | undefined;
}): BuildCacheMetadata {
  const provenanceErrors = validateProvenance(options.provenance);
  if (provenanceErrors.length > 0) {
    throw new CacheError(`Provenance build tidak valid: ${provenanceErrors.join("; ")}`);
  }
  const now = options.now ?? (() => new Date());
  let cacheExport: BuildCacheExport | undefined;
  if (options.status === "success" && options.exportDir) {
    if (!existsSync(options.exportDir)) {
      throw new CacheError(`Direktori ekspor cache build tidak ditemukan: ${options.exportDir}`);
    }
    const files = collectFileEntries(options.exportDir);
    const policyErrors = validateBuildCacheContentPolicy(files);
    if (policyErrors.length > 0) {
      throw new CachePolicyError(policyErrors.join("; "));
    }
    cacheExport = {
      directory: path.resolve(options.exportDir),
      digest: contentDigest(files),
      sizeBytes: totalFileSize(files),
      files,
    };
  }
  const metadata: BuildCacheMetadata = {
    schemaVersion: 1,
    status: options.status,
    createdAt: now().toISOString(),
    provenance: options.provenance,
    ...(cacheExport ? { cacheExport } : {}),
    ...(options.error ? { error: options.error } : {}),
  };
  atomicWriteJson(options.metadataPath, metadata, 0o600);
  return metadata;
}

export interface BuildCheckResult {
  name: string;
  result: "success" | "failure" | "cancelled" | "skipped";
}

export interface PublishBuildCacheOptions {
  cacheRoot: string;
  quarantineRoot: string;
  metadataPath: string;
  checksPassed: boolean;
  checks?: BuildCheckResult[] | undefined;
  expected: {
    runId: string;
    runAttempt: string;
    sha: string;
    targetId: string;
    platform: string;
    imageDigest: string;
  };
  now?: (() => Date) | undefined;
  publisherId?: string | undefined;
  allowedExportRoots?: string[] | undefined;
}

export function publishBuildCache(options: PublishBuildCacheOptions): CacheManifest {
  if (!options.checksPassed) {
    throw new CachePolicyError(
      "Cache build tidak boleh diterbitkan sebelum seluruh pemeriksaan berhasil",
    );
  }
  if (options.checks !== undefined) {
    if (options.checks.length === 0) {
      throw new CachePolicyError("Daftar pemeriksaan wajib tidak boleh kosong");
    }
    const failed = options.checks.filter((check) => check.result !== "success");
    if (failed.length > 0) {
      throw new CachePolicyError(
        `Pemeriksaan wajib tidak sukses: ${failed.map((check) => `${check.name}=${check.result}`).join(", ")}`,
      );
    }
  }
  const metadataPath = path.resolve(options.metadataPath);
  if (!existsSync(metadataPath)) {
    throw new CacheError(`Metadata build tidak ditemukan: ${metadataPath}`);
  }
  const raw: unknown = readJsonFile(metadataPath);
  if (!isRecord(raw) || raw["schemaVersion"] !== 1) {
    throw new CacheError("Metadata build bukan format yang dikenal");
  }
  if (raw["status"] !== "success") {
    throw new CachePolicyError("Build yang gagal atau dibatalkan tidak boleh menerbitkan cache");
  }
  const provenanceRaw = raw["provenance"];
  if (!isRecord(provenanceRaw)) throw new CacheError("Metadata build tidak memiliki provenance");
  const targetRaw = provenanceRaw["target"];
  if (!isRecord(targetRaw)) throw new CacheError("Provenance build tidak memiliki target");
  const provenance: BuildCacheProvenance = {
    runId: typeof provenanceRaw["runId"] === "string" ? provenanceRaw["runId"] : "",
    runAttempt: typeof provenanceRaw["runAttempt"] === "string" ? provenanceRaw["runAttempt"] : "",
    sha: typeof provenanceRaw["sha"] === "string" ? provenanceRaw["sha"] : "",
    target: {
      id: typeof targetRaw["id"] === "string" ? targetRaw["id"] : "",
      dockerfile: typeof targetRaw["dockerfile"] === "string" ? targetRaw["dockerfile"] : "",
      target: typeof targetRaw["target"] === "string" ? targetRaw["target"] : "",
      platform: typeof targetRaw["platform"] === "string" ? targetRaw["platform"] : "",
      slug: typeof targetRaw["slug"] === "string" ? targetRaw["slug"] : "",
    },
    imageTag: typeof provenanceRaw["imageTag"] === "string" ? provenanceRaw["imageTag"] : "",
    imageDigest:
      typeof provenanceRaw["imageDigest"] === "string" ? provenanceRaw["imageDigest"] : "",
    cacheBackend:
      typeof provenanceRaw["cacheBackend"] === "string" ? provenanceRaw["cacheBackend"] : "",
    ...(typeof provenanceRaw["cacheRef"] === "string"
      ? { cacheRef: provenanceRaw["cacheRef"] }
      : {}),
  };
  const validation = validateProvenance(provenance);
  if (validation.length > 0) {
    throw new CacheError(`Provenance build tidak valid: ${validation.join("; ")}`);
  }
  if (
    provenance.runId !== options.expected.runId ||
    provenance.runAttempt !== options.expected.runAttempt ||
    provenance.sha !== options.expected.sha ||
    provenance.target.id !== options.expected.targetId ||
    provenance.target.platform !== options.expected.platform ||
    provenance.imageDigest !== options.expected.imageDigest
  ) {
    throw new CachePolicyError(
      "Provenance build tidak cocok dengan run, SHA, target, platform, atau digest yang diharapkan",
    );
  }
  const exportRaw = raw["cacheExport"];
  if (!isRecord(exportRaw)) throw new CacheError("Metadata build tidak memiliki ekspor cache");
  const exportDirectory = typeof exportRaw["directory"] === "string" ? exportRaw["directory"] : "";
  const allowedExportRoots = [options.quarantineRoot, ...(options.allowedExportRoots ?? [])].map(
    (root) => path.resolve(root),
  );
  if (!exportDirectory || !allowedExportRoots.some((root) => pathInside(root, exportDirectory))) {
    throw new CachePolicyError("Ekspor cache build harus berada di area karantina per run");
  }
  if (!existsSync(exportDirectory)) {
    throw new CacheError(`Ekspor cache build hilang: ${exportDirectory}`);
  }
  if (!isUnknownArray(exportRaw["files"])) {
    throw new CacheError("Daftar berkas ekspor cache build tidak valid");
  }
  const expectedFiles: CacheFileEntry[] = [];
  for (const item of exportRaw["files"]) {
    if (
      !isRecord(item) ||
      typeof item["path"] !== "string" ||
      typeof item["sizeBytes"] !== "number" ||
      typeof item["sha256"] !== "string"
    ) {
      throw new CacheError("Entri berkas ekspor cache build tidak valid");
    }
    expectedFiles.push({
      path: item["path"],
      sizeBytes: item["sizeBytes"],
      sha256: item["sha256"],
    });
  }
  const normalizedExpected = normalizeFileEntries(expectedFiles);
  const actualFiles = collectFileEntries(exportDirectory);
  const fileErrors = verifyFileEntries(actualFiles, normalizedExpected);
  if (fileErrors.length > 0) {
    throw new CacheIntegrityError(`Ekspor cache build tidak utuh: ${fileErrors.join("; ")}`);
  }
  const policyErrors = validateBuildCacheContentPolicy(actualFiles);
  if (policyErrors.length > 0) throw new CachePolicyError(policyErrors.join("; "));
  const exportDigest = contentDigest(actualFiles);
  if (typeof exportRaw["digest"] === "string" && exportRaw["digest"] !== exportDigest) {
    throw new CacheIntegrityError("Digest ekspor cache build tidak cocok");
  }
  const key = [
    "build",
    provenance.target.id,
    provenance.target.platform,
    provenance.imageDigest,
    exportDigest,
  ].join(":");
  return publishCacheEntry({
    cacheRoot: options.cacheRoot,
    origin: "supervisor",
    publisherId: options.publisherId ?? "ephemeral-supervisor",
    spec: {
      className: "oci",
      key,
      expectedFiles: actualFiles,
      source: {
        kind: "buildkit",
        reference: provenance.cacheRef ?? provenance.target.id,
        digest: exportDigest,
        metadata: {
          imageDigest: provenance.imageDigest,
          cacheBackend: provenance.cacheBackend,
        },
      },
      protectedBy: [
        "ref:staging",
        `sha:${provenance.sha}`,
        `run:${provenance.runId}-${provenance.runAttempt}`,
      ],
    },
    sourceDir: exportDirectory,
    provenance: {
      provenance,
      checks: options.checks ?? [],
      exportDigest,
    },
    now: options.now,
  });
}

function parseCliArgs(argv: string[]): {
  command: string;
  options: Record<string, string | boolean>;
} {
  const [command = "help", ...rest] = argv;
  const options: Record<string, string | boolean> = {};
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? "";
    if (!arg.startsWith("--")) throw new CacheError(`Argumen tidak dikenal: ${arg}`);
    const key = arg.slice(2);
    const next = rest[index + 1];
    if (next === undefined || next.startsWith("--")) {
      options[key] = true;
    } else {
      options[key] = next;
      index += 1;
    }
  }
  return { command, options };
}

function stringOption(
  options: Record<string, string | boolean>,
  key: string,
  required = false,
): string | undefined {
  const value = options[key];
  if (typeof value === "string") return value;
  if (required) throw new CacheError(`Opsi --${key} wajib diisi`);
  return undefined;
}

function cacheCliUsage(): string {
  return [
    "Pemakaian: node scripts/ephemeral-staging/cache.ts <perintah> [opsi]",
    "Perintah:",
    "  status --cache-root <dir>",
    "  evict --cache-root <dir> [--quota-bytes <n>] [--class-quotas <json>] [--protected-tags a,b] [--active-runs a,b]",
    "  capacity --cache-root <dir> --model-storage-root <dir> [--reserved-temp-bytes <n>] [--mode warm|cold]",
    "  verify-models --lock <path> [--reranker-manifest <path>] [--require-reranker-manifest]",
    "  publish-build-cache --cache-root <dir> --quarantine-root <dir> --metadata <path> --run-id <id> --run-attempt <n> --sha <sha> --target-id <id> --platform <platform> --image-digest <sha256:...> --checks-passed [--checks-json <json>]",
  ].join("\n");
}

function cacheCliMain(): void {
  const { command, options } = parseCliArgs(process.argv.slice(2));
  if (command === "help" || options["help"] === true) {
    console.log(cacheCliUsage());
    return;
  }
  if (command === "status") {
    const stats = scanCache(stringOption(options, "cache-root", true) ?? "");
    process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`);
    return;
  }
  if (command === "evict") {
    const classQuotasRaw = stringOption(options, "class-quotas");
    const classQuotas = classQuotasRaw
      ? (parseJsonObject(classQuotasRaw, "class-quotas") as Partial<Record<CacheClass, number>>)
      : undefined;
    const quotaRaw = stringOption(options, "quota-bytes");
    const result = evictCache({
      cacheRoot: stringOption(options, "cache-root", true) ?? "",
      quotaBytes: quotaRaw ? Number(quotaRaw) : undefined,
      classQuotas,
      protectedTags: stringOption(options, "protected-tags")?.split(",").filter(Boolean),
      activeRuns: stringOption(options, "active-runs")?.split(",").filter(Boolean),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (command === "capacity") {
    const reservedRaw = stringOption(options, "reserved-temp-bytes");
    const modeRaw = stringOption(options, "mode");
    const result = ensureCacheCapacity({
      cacheRoot: stringOption(options, "cache-root", true) ?? "",
      modelStorageRoot: stringOption(options, "model-storage-root", true),
      reservedTempBytes: reservedRaw ? Number(reservedRaw) : undefined,
      mode: modeRaw === "cold" ? "cold" : "warm",
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "verify-models") {
    const lock = stringOption(options, "lock", true) ?? "";
    const manifestPath = stringOption(options, "reranker-manifest");
    const rerankerManifest = manifestPath ? readJsonFile(manifestPath) : undefined;
    const result = modelCacheSpecifications(lock, {
      rerankerManifest,
      requireRerankerManifest: options["require-reranker-manifest"] === true,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "publish-build-cache") {
    const checksRaw = stringOption(options, "checks-json");
    const checks = checksRaw
      ? parseBuildChecks(parseJsonArray(checksRaw, "checks-json"))
      : undefined;
    const manifest = publishBuildCache({
      cacheRoot: stringOption(options, "cache-root", true) ?? "",
      quarantineRoot: stringOption(options, "quarantine-root", true) ?? "",
      metadataPath: stringOption(options, "metadata", true) ?? "",
      checksPassed: options["checks-passed"] === true,
      checks,
      expected: {
        runId: stringOption(options, "run-id", true) ?? "",
        runAttempt: stringOption(options, "run-attempt", true) ?? "",
        sha: stringOption(options, "sha", true) ?? "",
        targetId: stringOption(options, "target-id", true) ?? "",
        platform: stringOption(options, "platform", true) ?? "",
        imageDigest: stringOption(options, "image-digest", true) ?? "",
      },
    });
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }
  throw new CacheError(`Perintah cache tidak dikenal: ${command}`);
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CacheError(`Nilai JSON tidak valid untuk ${label}`);
  }
  if (!isRecord(parsed)) throw new CacheError(`Nilai JSON harus object untuk ${label}`);
  return parsed;
}

function parseJsonArray(text: string, label: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CacheError(`Nilai JSON tidak valid untuk ${label}`);
  }
  if (!isUnknownArray(parsed)) throw new CacheError(`Nilai JSON harus array untuk ${label}`);
  return parsed;
}

function parseBuildChecks(values: unknown[]): BuildCheckResult[] {
  const result: BuildCheckResult[] = [];
  for (const value of values) {
    if (!isRecord(value) || typeof value["name"] !== "string") continue;
    const status = value["result"];
    if (
      status === "success" ||
      status === "failure" ||
      status === "cancelled" ||
      status === "skipped"
    ) {
      result.push({ name: value["name"], result: status });
    }
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    cacheCliMain();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

export function markCacheEntriesProtected(
  cacheRoot: string,
  selector: { keys?: string[] | undefined; tagToAdd: string },
): number {
  if (!selector.keys && !selector.tagToAdd) return 0;
  const stats = scanCache(cacheRoot);
  let changed = 0;
  for (const entry of stats.entries) {
    if (selector.keys && !selector.keys.includes(entry.key)) continue;
    const verified = verifyCacheEntry(entry.path, entry.key);
    if (!verified.ok || !verified.manifest) continue;
    if (verified.manifest.protectedBy.includes(selector.tagToAdd)) continue;
    const manifest: CacheManifest = {
      ...verified.manifest,
      protectedBy: [...new Set([...verified.manifest.protectedBy, selector.tagToAdd])].sort(),
    };
    atomicWriteJson(path.join(entry.path, "manifest.json"), manifest, 0o600);
    changed += 1;
  }
  return changed;
}

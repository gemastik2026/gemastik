import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { createHash } from "node:crypto";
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
  readdirSorted,
  safeJoin,
  sha256File,
  sha256Text,
  stableDigest,
  withFileLock,
} from "./util.ts";
import { validateBuildCacheContentPolicy } from "./cache.ts";

const STORE_VERSION = 1;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/;

export class OciBuildCacheError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OciBuildCacheError";
  }
}

export class OciBuildCachePolicyError extends OciBuildCacheError {
  constructor(message: string) {
    super(message);
    this.name = "OciBuildCachePolicyError";
  }
}

export class OciBuildCacheIntegrityError extends OciBuildCacheError {
  constructor(message: string) {
    super(message);
    this.name = "OciBuildCacheIntegrityError";
  }
}

export type OciCacheScope =
  { kind: "shared" } | { kind: "private"; repositoryId: number; pullNumber: number };

export type OciCacheStage = "dependencies" | "runtime" | "final";

export interface OciCacheFileEntry {
  path: string;
  sha256: string;
  sizeBytes: number;
}

export interface OciCacheEntry {
  id: string;
  scope: OciCacheScope;
  compatibilityKey: string;
  stage?: OciCacheStage | undefined;
  manifestDigest: string;
  files: OciCacheFileEntry[];
  totalSizeBytes: number;
  createdAt: string;
  lastAccessedAt: string;
  protectedBy: string[];
  provenance: Record<string, unknown>;
}

export interface OciCacheLease {
  id: string;
  scope: OciCacheScope;
  entryId: string;
  runId: string;
  createdAt: string;
}

export interface OciCacheCatalog {
  schemaVersion: 1;
  updatedAt: string;
  entries: OciCacheEntry[];
  leases: OciCacheLease[];
  pendingPrivateDrops: Array<{ repositoryId: number; pullNumber: number }>;
}

export interface OciBuildCacheOptions {
  cacheRoot: string;
  now?: (() => Date) | undefined;
}

export interface PublishOciExportInput {
  scope: OciCacheScope;
  compatibilityKey: string;
  stage?: OciCacheStage | undefined;
  exportDir: string;
  expected: {
    runId: string;
    runAttempt: string;
    sha: string;
    targetId: string;
    platform: string;
    imageDigest: string;
  };
  protectedBy?: readonly string[] | undefined;
  provenance?: Record<string, unknown> | undefined;
}

export interface PublishOciResult {
  created: boolean;
  entry: OciCacheEntry;
  newBlobBytes: number;
  reusedBlobBytes: number;
}

export interface MaterializeOciInput {
  scope: OciCacheScope;
  compatibilityKey: string;
  stage?: OciCacheStage | undefined;
  runId: string;
  destinationDir: string;
}

export interface HasOciEntryInput {
  scope: OciCacheScope;
  compatibilityKey: string;
  stage?: OciCacheStage | undefined;
}

export interface MaterializedOciCache {
  directory: string;
  scope: OciCacheScope;
  entryId: string;
  compatibilityKey: string;
  stage?: OciCacheStage | undefined;
  manifestDigest: string;
  leaseId: string;
  files: OciCacheFileEntry[];
}

export interface OciCacheUsage {
  sharedBytes: number;
  privateBytes: number;
  uniqueBlobBytes: number;
  blobCount: number;
  entryCount: number;
  sharedEntryCount: number;
  privateEntryCount: number;
  leaseCount: number;
  unreferencedBlobCount: number;
  unreferencedBlobBytes: number;
}

export interface OciEvictionOptions {
  maxTotalBytes?: number | undefined;
  maxPrivateBytes?: ReadonlyMap<string, number> | undefined;
  protectedEntryIds?: readonly string[] | undefined;
  protectedTags?: readonly string[] | undefined;
}

export interface OciEvictionResult {
  removedEntryIds: string[];
  removedBlobDigests: string[];
  freedBytes: number;
  remainingBytes: number;
  remainingEntryCount: number;
}

export interface OciBuildCache {
  publish(input: PublishOciExportInput): PublishOciResult;
  has(input: HasOciEntryInput): boolean;
  materialize(input: MaterializeOciInput): MaterializedOciCache | null;
  releaseLease(leaseId: string): boolean;
  releaseRunLeases(runId: string): number;
  dropPrivateIndex(scope: Extract<OciCacheScope, { kind: "private" }>): number;
  usage(): OciCacheUsage;
  evict(options?: OciEvictionOptions): OciEvictionResult;
  recover(): { removedOrphanBlobs: number; removedTempFiles: number };
  catalog(): OciCacheCatalog;
}

function validateScope(scope: unknown): OciCacheScope {
  if (!isRecord(scope) || typeof scope["kind"] !== "string") {
    throw new OciBuildCachePolicyError("Scope cache build OCI tidak valid");
  }
  if (scope["kind"] === "shared") return { kind: "shared" };
  if (scope["kind"] !== "private") {
    throw new OciBuildCachePolicyError("Jenis scope cache build OCI tidak dikenal");
  }
  const repositoryId = scope["repositoryId"];
  const pullNumber = scope["pullNumber"];
  if (
    typeof repositoryId !== "number" ||
    !Number.isSafeInteger(repositoryId) ||
    repositoryId <= 0 ||
    typeof pullNumber !== "number" ||
    !Number.isSafeInteger(pullNumber) ||
    pullNumber <= 0
  ) {
    throw new OciBuildCachePolicyError("Scope privat cache build OCI tidak valid");
  }
  return { kind: "private", repositoryId, pullNumber };
}

function scopeKey(scope: OciCacheScope): string {
  return scope.kind === "shared"
    ? "shared"
    : `private:${String(scope.repositoryId)}:${String(scope.pullNumber)}`;
}

function validateCompatibilityKey(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 1024 ||
    /[\0\r\n]/.test(value)
  ) {
    throw new OciBuildCachePolicyError("Kunci kompatibilitas cache build OCI tidak valid");
  }
  return value;
}

function validateRelativeFile(value: unknown): string {
  if (typeof value !== "string") {
    throw new OciBuildCachePolicyError("Path berkas cache build OCI tidak valid");
  }
  try {
    return normalizeRelativePath(value);
  } catch {
    throw new OciBuildCachePolicyError(`Path berkas cache build OCI tidak aman: ${value}`);
  }
}

function validateStage(value: unknown): OciCacheStage | undefined {
  if (value === undefined) return undefined;
  if (value !== "dependencies" && value !== "runtime" && value !== "final") {
    throw new OciBuildCachePolicyError("Tahap cache build OCI tidak dikenal");
  }
  return value;
}

function resolveStage(
  value: unknown,
  provenance: Record<string, unknown>,
): OciCacheStage | undefined {
  const explicit = validateStage(value);
  const fromProvenance = validateStage(provenance["stage"]);
  const cacheInput = provenance["cacheInput"];
  const fromInput =
    isRecord(cacheInput) && typeof cacheInput["stage"] === "string"
      ? validateStage(cacheInput["stage"])
      : undefined;
  const stages = new Set(
    [explicit, fromProvenance, fromInput].filter(
      (entry): entry is OciCacheStage => entry !== undefined,
    ),
  );
  if (stages.size > 1) {
    throw new OciBuildCachePolicyError("Tahap cache build OCI tidak konsisten");
  }
  return [...stages][0];
}

export const TRUSTED_SHARED_PUBLICATION_SOURCES = [
  "staging-controller",
  "preview-isolated-builder",
] as const;

export type TrustedSharedPublicationSource = (typeof TRUSTED_SHARED_PUBLICATION_SOURCES)[number];

export interface TrustedSharedPublicationMarker {
  schemaVersion: 1;
  source: TrustedSharedPublicationSource;
  stage: "dependencies";
  compatibilityKey: string;
  controller: string;
  isolation: string;
}

function isTrustedSharedPublicationSource(value: unknown): value is TrustedSharedPublicationSource {
  return TRUSTED_SHARED_PUBLICATION_SOURCES.some((source) => source === value);
}

export function createTrustedSharedPublicationMarker(input: {
  source: TrustedSharedPublicationSource;
  compatibilityKey: string;
  controller: string;
  isolation: string;
}): TrustedSharedPublicationMarker {
  const compatibilityKey = validateCompatibilityKey(input.compatibilityKey);
  if (input.controller.trim().length === 0 || input.isolation.trim().length === 0) {
    throw new OciBuildCachePolicyError("Identitas pengendali publikasi tepercaya tidak lengkap");
  }
  return {
    schemaVersion: 1,
    source: input.source,
    stage: "dependencies",
    compatibilityKey,
    controller: input.controller,
    isolation: input.isolation,
  };
}

function assertScopeStage(scope: OciCacheScope, stage: OciCacheStage | undefined): void {
  if (scope.kind === "shared" && stage !== "dependencies") {
    throw new OciBuildCachePolicyError(
      "Cache bersama hanya boleh menyimpan tahap dependensi yang tervalidasi",
    );
  }
}

function validateTrustedSharedPublication(
  provenanceInput: Record<string, unknown>,
  compatibilityKey: string,
  stage: OciCacheStage | undefined,
): TrustedSharedPublicationMarker {
  if (provenanceInput["guestMetadataUntrusted"] === true) {
    throw new OciBuildCachePolicyError(
      "Metadata guest yang tidak tepercaya tidak boleh diterbitkan ke cache bersama",
    );
  }
  if (provenanceInput["source"] === "preview-guest-export") {
    throw new OciBuildCachePolicyError(
      "Ekspor cache guest preview tidak boleh diterbitkan ke cache bersama",
    );
  }
  const raw = provenanceInput["trustedPublication"];
  if (!isRecord(raw)) {
    throw new OciBuildCachePolicyError(
      "Publikasi cache bersama wajib berasal dari pengendali build tepercaya",
    );
  }
  if (raw["schemaVersion"] !== 1) {
    throw new OciBuildCachePolicyError("schemaVersion penanda publikasi tepercaya tidak valid");
  }
  const source = raw["source"];
  if (!isTrustedSharedPublicationSource(source)) {
    throw new OciBuildCachePolicyError("Sumber publikasi cache bersama tidak tepercaya");
  }
  if (raw["stage"] !== "dependencies" || stage !== "dependencies") {
    throw new OciBuildCachePolicyError(
      "Cache bersama hanya boleh menyimpan tahap dependensi yang tervalidasi",
    );
  }
  if (raw["compatibilityKey"] !== compatibilityKey) {
    throw new OciBuildCachePolicyError(
      "Kunci kompatibilitas penanda publikasi tepercaya tidak cocok",
    );
  }
  const controller = raw["controller"];
  const isolation = raw["isolation"];
  if (
    typeof controller !== "string" ||
    controller.trim().length === 0 ||
    typeof isolation !== "string" ||
    isolation.trim().length === 0
  ) {
    throw new OciBuildCachePolicyError("Identitas pengendali publikasi tepercaya tidak lengkap");
  }
  return {
    schemaVersion: 1,
    source,
    stage: "dependencies",
    compatibilityKey,
    controller,
    isolation,
  };
}

function isTrustedSharedEntry(entry: OciCacheEntry): boolean {
  if (entry.scope.kind !== "shared") return false;
  if (entry.stage !== "dependencies") return false;
  try {
    validateTrustedSharedPublication(entry.provenance, entry.compatibilityKey, entry.stage);
    return true;
  } catch {
    return false;
  }
}

function validateCatalogFile(value: unknown): OciCacheFileEntry {
  if (!isRecord(value)) {
    throw new OciBuildCacheError("Entri berkas katalog cache build OCI tidak valid");
  }
  const filePath = validateRelativeFile(value["path"]);
  const sha256 = value["sha256"];
  const sizeBytes = value["sizeBytes"];
  if (
    typeof sha256 !== "string" ||
    !SHA256_PATTERN.test(sha256) ||
    typeof sizeBytes !== "number" ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 0
  ) {
    throw new OciBuildCacheError("Digest atau ukuran berkas katalog cache build OCI tidak valid");
  }
  return { path: filePath, sha256, sizeBytes };
}

function parseScope(value: unknown): OciCacheScope {
  if (!isRecord(value)) {
    throw new OciBuildCacheError("Scope katalog cache build OCI tidak valid");
  }
  return validateScope(value);
}

function parseCatalog(value: unknown): OciCacheCatalog {
  if (!isRecord(value) || value["schemaVersion"] !== 1) {
    throw new OciBuildCacheError("Katalog cache build OCI tidak valid");
  }
  if (!isUnknownArray(value["entries"])) {
    throw new OciBuildCacheError("Entri katalog cache build OCI tidak valid");
  }
  if (!isUnknownArray(value["leases"])) {
    throw new OciBuildCacheError("Lease katalog cache build OCI tidak valid");
  }
  const pendingRaw = value["pendingPrivateDrops"];
  if (pendingRaw !== undefined && !isUnknownArray(pendingRaw)) {
    throw new OciBuildCacheError("Daftar hapus privat cache build OCI tidak valid");
  }
  const entries: OciCacheEntry[] = [];
  for (const rawEntry of value["entries"]) {
    if (!isRecord(rawEntry)) throw new OciBuildCacheError("Entri cache build OCI tidak valid");
    const id = rawEntry["id"];
    const manifestDigest = rawEntry["manifestDigest"];
    const createdAt = rawEntry["createdAt"];
    const lastAccessedAt = rawEntry["lastAccessedAt"];
    const totalSizeBytes = rawEntry["totalSizeBytes"];
    const provenance = rawEntry["provenance"];
    if (
      typeof id !== "string" ||
      !SHA256_PATTERN.test(id) ||
      typeof manifestDigest !== "string" ||
      !SHA256_PATTERN.test(manifestDigest) ||
      typeof createdAt !== "string" ||
      typeof lastAccessedAt !== "string" ||
      typeof totalSizeBytes !== "number" ||
      !Number.isSafeInteger(totalSizeBytes) ||
      totalSizeBytes < 0 ||
      !isUnknownArray(rawEntry["files"]) ||
      !isUnknownArray(rawEntry["protectedBy"]) ||
      !isRecord(provenance)
    ) {
      throw new OciBuildCacheError("Entri cache build OCI tidak lengkap");
    }
    const protectedBy = rawEntry["protectedBy"].filter(
      (item): item is string => typeof item === "string",
    );
    if (protectedBy.length !== rawEntry["protectedBy"].length) {
      throw new OciBuildCacheError("Tag perlindungan cache build OCI tidak valid");
    }
    const files = rawEntry["files"].map(validateCatalogFile);
    const stage = validateStage(rawEntry["stage"]);
    const scope = parseScope(rawEntry["scope"]);
    entries.push({
      id,
      scope,
      compatibilityKey: validateCompatibilityKey(rawEntry["compatibilityKey"]),
      ...(stage !== undefined ? { stage } : {}),
      manifestDigest,
      files,
      totalSizeBytes,
      createdAt,
      lastAccessedAt,
      protectedBy,
      provenance,
    });
  }
  const leases: OciCacheLease[] = [];
  for (const rawLease of value["leases"]) {
    if (!isRecord(rawLease)) throw new OciBuildCacheError("Lease cache build OCI tidak valid");
    const id = rawLease["id"];
    const entryId = rawLease["entryId"];
    const runId = rawLease["runId"];
    const createdAt = rawLease["createdAt"];
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      typeof entryId !== "string" ||
      !SHA256_PATTERN.test(entryId) ||
      typeof runId !== "string" ||
      runId.length === 0 ||
      typeof createdAt !== "string"
    ) {
      throw new OciBuildCacheError("Lease cache build OCI tidak lengkap");
    }
    leases.push({
      id,
      scope: parseScope(rawLease["scope"]),
      entryId,
      runId,
      createdAt,
    });
  }
  const pendingPrivateDrops: Array<{ repositoryId: number; pullNumber: number }> = [];
  for (const rawDrop of pendingRaw ?? []) {
    if (
      !isRecord(rawDrop) ||
      typeof rawDrop["repositoryId"] !== "number" ||
      !Number.isSafeInteger(rawDrop["repositoryId"]) ||
      rawDrop["repositoryId"] <= 0 ||
      typeof rawDrop["pullNumber"] !== "number" ||
      !Number.isSafeInteger(rawDrop["pullNumber"]) ||
      rawDrop["pullNumber"] <= 0
    ) {
      throw new OciBuildCacheError("Entri hapus privat cache build OCI tidak valid");
    }
    pendingPrivateDrops.push({
      repositoryId: rawDrop["repositoryId"],
      pullNumber: rawDrop["pullNumber"],
    });
  }
  if (typeof value["updatedAt"] !== "string") {
    throw new OciBuildCacheError("Waktu katalog cache build OCI tidak valid");
  }
  return {
    schemaVersion: 1,
    updatedAt: value["updatedAt"],
    entries,
    leases,
    pendingPrivateDrops,
  };
}

function collectExportFiles(root: string, relative = ""): OciCacheFileEntry[] {
  const absolute = relative ? path.join(root, relative) : root;
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink()) {
    throw new OciBuildCachePolicyError(
      `Simbolik tautan tidak diizinkan di cache build: ${relative}`,
    );
  }
  if (stat.isFile()) {
    const normalized = validateRelativeFile(relative);
    return [
      {
        path: normalized,
        sha256: sha256File(absolute),
        sizeBytes: stat.size,
      },
    ];
  }
  if (!stat.isDirectory()) {
    throw new OciBuildCachePolicyError(`Jenis berkas cache build tidak didukung: ${relative}`);
  }
  const entries: OciCacheFileEntry[] = [];
  for (const name of readdirSorted(absolute)) {
    entries.push(...collectExportFiles(root, relative ? `${relative}/${name}` : name));
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

export interface ValidatedOciExport {
  directory: string;
  files: OciCacheFileEntry[];
  manifestDigest: string;
  totalSizeBytes: number;
}

const MAX_OCI_EXPORT_BYTES = 64 * 1024 * 1024 * 1024;
const MAX_OCI_EXPORT_JSON_BYTES = 16 * 1024 * 1024;
const MAX_OCI_EXPORT_FILES = 100_000;
const BLOB_FILE_PATTERN = /^blobs\/sha256\/([0-9a-f]{64})$/;

function readBoundedJsonFile(file: string, label: string): Record<string, unknown> {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new OciBuildCachePolicyError(`${label} harus berkas reguler tanpa symlink`);
  }
  if (stat.size > MAX_OCI_EXPORT_JSON_BYTES) {
    throw new OciBuildCachePolicyError(`${label} melebihi batas ukuran`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSyncText(file));
  } catch {
    throw new OciBuildCachePolicyError(`${label} bukan JSON yang valid`);
  }
  if (!isRecord(parsed)) {
    throw new OciBuildCachePolicyError(`${label} wajib berupa objek JSON`);
  }
  return parsed;
}

function readFileSyncText(file: string): string {
  const fd = openSync(file, "r");
  const chunks: Buffer[] = [];
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let total = 0;
  try {
    for (;;) {
      const bytes = readSync(fd, buffer, 0, buffer.length, null);
      if (bytes <= 0) break;
      total += bytes;
      if (total > MAX_OCI_EXPORT_JSON_BYTES) {
        throw new OciBuildCachePolicyError("Berkas JSON cache build OCI terlalu besar");
      }
      chunks.push(Buffer.from(buffer.subarray(0, bytes)));
    }
  } finally {
    closeSync(fd);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function validateOciCacheExport(exportDirInput: string): ValidatedOciExport {
  if (
    typeof exportDirInput !== "string" ||
    !path.isAbsolute(exportDirInput) ||
    /[\0\r\n]/.test(exportDirInput)
  ) {
    throw new OciBuildCachePolicyError("Direktori ekspor cache build OCI wajib path absolut");
  }
  const exportDir = path.resolve(exportDirInput);
  if (!existsSync(exportDir)) {
    throw new OciBuildCacheError("Direktori ekspor cache build OCI tidak ditemukan");
  }
  const rootStat = lstatSync(exportDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new OciBuildCachePolicyError("Ekspor cache build OCI harus direktori reguler");
  }
  const files = collectExportFiles(exportDir);
  if (files.length === 0) {
    throw new OciBuildCachePolicyError("Ekspor cache build OCI kosong");
  }
  if (files.length > MAX_OCI_EXPORT_FILES) {
    throw new OciBuildCachePolicyError("Jumlah berkas ekspor cache build OCI melebihi batas");
  }
  let totalSizeBytes = 0;
  for (const file of files) {
    totalSizeBytes += file.sizeBytes;
    if (totalSizeBytes > MAX_OCI_EXPORT_BYTES) {
      throw new OciBuildCachePolicyError("Ukuran ekspor cache build OCI melebihi batas");
    }
  }
  const contentErrors = validateBuildCacheContentPolicy(files);
  if (contentErrors.length > 0) {
    throw new OciBuildCachePolicyError(contentErrors.join("; "));
  }
  const names = new Set(files.map((file) => file.path));
  for (const required of ["oci-layout", "index.json"]) {
    if (!names.has(required)) {
      throw new OciBuildCachePolicyError(`Ekspor cache build OCI tidak memuat ${required}`);
    }
  }
  for (const file of files) {
    if (file.path === "oci-layout" || file.path === "index.json") continue;
    if (file.path === "manifest.json") {
      readBoundedJsonFile(safeJoin(exportDir, "manifest.json"), "manifest.json");
      continue;
    }
    const match = BLOB_FILE_PATTERN.exec(file.path);
    if (!match?.[1]) {
      throw new OciBuildCachePolicyError(
        `Path ekspor cache build OCI tidak diizinkan: ${file.path}`,
      );
    }
    if (file.sha256 !== match[1]) {
      throw new OciBuildCacheIntegrityError(
        `Isi blob cache build OCI tidak cocok dengan digest nama: ${file.path}`,
      );
    }
  }
  const layout = readBoundedJsonFile(safeJoin(exportDir, "oci-layout"), "oci-layout");
  if (
    typeof layout["imageLayoutVersion"] !== "string" ||
    layout["imageLayoutVersion"].length === 0
  ) {
    throw new OciBuildCachePolicyError("oci-layout cache build OCI tidak valid");
  }
  const index = readBoundedJsonFile(safeJoin(exportDir, "index.json"), "index.json");
  if (!isUnknownArray(index["manifests"])) {
    throw new OciBuildCachePolicyError("index.json cache build OCI tidak memuat manifests");
  }
  const manifestDigest = stableDigest(
    files.map((file) => ({ path: file.path, sha256: file.sha256, sizeBytes: file.sizeBytes })),
  );
  return { directory: exportDir, files, manifestDigest, totalSizeBytes };
}

function validateExpected(input: PublishOciExportInput["expected"]): void {
  if (typeof input.runId !== "string" || input.runId.trim().length === 0) {
    throw new OciBuildCachePolicyError("runId cache build OCI wajib diisi");
  }
  if (!/^\d+$/.test(input.runAttempt)) {
    throw new OciBuildCachePolicyError("runAttempt cache build OCI harus angka");
  }
  if (!GIT_SHA_PATTERN.test(input.sha)) {
    throw new OciBuildCachePolicyError("SHA provenance cache build OCI harus SHA Git penuh");
  }
  if (typeof input.targetId !== "string" || input.targetId.trim().length === 0) {
    throw new OciBuildCachePolicyError("targetId cache build OCI wajib diisi");
  }
  if (typeof input.platform !== "string" || !/^[a-z0-9]+\/[a-z0-9]+$/.test(input.platform)) {
    throw new OciBuildCachePolicyError("Platform cache build OCI tidak valid");
  }
  if (!IMAGE_DIGEST_PATTERN.test(input.imageDigest)) {
    throw new OciBuildCachePolicyError("Digest image provenance cache build OCI tidak valid");
  }
}

function emptyCatalog(now: Date): OciCacheCatalog {
  return {
    schemaVersion: 1,
    updatedAt: now.toISOString(),
    entries: [],
    leases: [],
    pendingPrivateDrops: [],
  };
}

function blobPath(storeRoot: string, digest: string): string {
  if (!SHA256_PATTERN.test(digest)) {
    throw new OciBuildCacheError("Digest blob cache build OCI tidak valid");
  }
  return safeJoin(storeRoot, "blobs", "sha256", digest);
}

function ociStoreRootPath(cacheRoot: string): string {
  if (
    typeof cacheRoot !== "string" ||
    cacheRoot.trim().length === 0 ||
    /[\0\r\n]/.test(cacheRoot) ||
    !path.isAbsolute(cacheRoot)
  ) {
    throw new OciBuildCachePolicyError("cacheRoot wajib path absolut");
  }
  return safeJoin(path.resolve(cacheRoot), "oci-build", `v${String(STORE_VERSION)}`);
}

function ensureStoreRoot(cacheRoot: string): string {
  const storeRoot = ociStoreRootPath(cacheRoot);
  ensureDir(storeRoot, 0o700);
  for (const directory of ["blobs", "blobs/sha256", "locks", "tmp"]) {
    ensureDir(safeJoin(storeRoot, directory), 0o700);
  }
  return storeRoot;
}

export function ociBuildCacheStoreRoot(cacheRoot: string): string {
  return ociStoreRootPath(cacheRoot);
}

export function releaseOciBuildRunLeases(cacheRoot: string, runId: string): number {
  if (!existsSync(catalogPath(ociStoreRootPath(cacheRoot)))) return 0;
  return openOciBuildCache({ cacheRoot }).releaseRunLeases(runId);
}

export interface OciCacheSnapshot {
  storeRoot: string;
  catalog: OciCacheCatalog | null;
}

export function inspectOciBuildCache(cacheRoot: string): OciCacheSnapshot {
  const storeRoot = ociStoreRootPath(cacheRoot);
  const file = catalogPath(storeRoot);
  if (!existsSync(file)) return { storeRoot, catalog: null };
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new OciBuildCachePolicyError("Katalog cache build OCI harus berkas reguler");
  }
  return { storeRoot, catalog: parseCatalog(readJsonFile(file)) };
}

function catalogPath(storeRoot: string): string {
  return safeJoin(storeRoot, "catalog.json");
}

function lockPath(storeRoot: string): string {
  return safeJoin(storeRoot, "locks", "catalog.lock");
}

function readCatalog(storeRoot: string, now: Date): OciCacheCatalog {
  const file = catalogPath(storeRoot);
  if (!existsSync(file)) return emptyCatalog(now);
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new OciBuildCachePolicyError("Katalog cache build OCI harus berkas reguler");
  }
  return parseCatalog(readJsonFile(file));
}

function writeCatalog(storeRoot: string, catalog: OciCacheCatalog, now: Date): void {
  const updated: OciCacheCatalog = { ...catalog, updatedAt: now.toISOString() };
  atomicWriteJson(catalogPath(storeRoot), updated, 0o600);
}

function copyBlobVerified(
  source: string,
  destination: string,
  expectedSha: string,
  expectedSize: number,
): void {
  ensureDir(path.dirname(destination), 0o700);
  const temporary = `${destination}.tmp-${String(process.pid)}-${randomToken(6)}`;
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const input = openSync(source, "r");
  const output = openSync(temporary, "w", 0o600);
  let sizeBytes = 0;
  try {
    for (;;) {
      const bytes = readSync(input, buffer, 0, buffer.length, null);
      if (bytes <= 0) break;
      const chunk = buffer.subarray(0, bytes);
      hash.update(chunk);
      writeSync(output, chunk);
      sizeBytes += bytes;
    }
    fsyncSync(output);
  } finally {
    closeSync(input);
    closeSync(output);
  }
  const digest = hash.digest("hex");
  if (digest !== expectedSha || sizeBytes !== expectedSize) {
    rmSync(temporary, { force: true });
    throw new OciBuildCacheIntegrityError(
      `Blob cache build tidak cocok dengan digest/ukuran: ${expectedSha}`,
    );
  }
  if (existsSync(destination)) {
    const existing = lstatSync(destination);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      rmSync(temporary, { force: true });
      throw new OciBuildCachePolicyError("Blob cache build OCI harus berkas reguler");
    }
    rmSync(destination, { force: true });
  }
  renameSync(temporary, destination);
}

function materializeBlob(options: {
  source: string;
  destination: string;
  expectedSha: string;
  expectedSize: number;
}): void {
  const stat = lstatSync(options.source);
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    stat.size !== options.expectedSize ||
    sha256File(options.source) !== options.expectedSha
  ) {
    throw new OciBuildCacheIntegrityError(
      `Blob cache build tidak cocok dengan digest/ukuran: ${options.expectedSha}`,
    );
  }
  ensureDir(path.dirname(options.destination), 0o700);
  try {
    linkSync(options.source, options.destination);
    return;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
    if (!["EXDEV", "EPERM", "EACCES", "ENOTSUP", "ENOSYS"].includes(code)) {
      throw error;
    }
  }
  copyBlobVerified(options.source, options.destination, options.expectedSha, options.expectedSize);
}

function verifyAndInstallBlob(options: {
  storeRoot: string;
  source: string;
  file: OciCacheFileEntry;
}): boolean {
  const target = blobPath(options.storeRoot, options.file.sha256);
  if (existsSync(target)) {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new OciBuildCachePolicyError("Blob cache build OCI harus berkas reguler");
    }
    if (stat.size === options.file.sizeBytes) {
      return false;
    }
  }
  copyBlobVerified(options.source, target, options.file.sha256, options.file.sizeBytes);
  return true;
}

function referencedBlobMap(catalog: OciCacheCatalog): Map<string, number> {
  const references = new Map<string, number>();
  for (const entry of catalog.entries) {
    for (const file of entry.files) {
      references.set(file.sha256, (references.get(file.sha256) ?? 0) + 1);
    }
  }
  return references;
}

export function catalogBlobUsage(
  catalog: OciCacheCatalog,
  blobSizes: ReadonlyMap<string, number>,
): {
  totalBytes: number;
  sharedBytes: number;
  privateBytes: number;
  privateBytesByScope: Map<string, number>;
} {
  const sharedBlobs = new Set<string>();
  const privateBlobSets = new Map<string, Set<string>>();
  for (const entry of catalog.entries) {
    if (entry.scope.kind === "shared") {
      for (const file of entry.files) sharedBlobs.add(file.sha256);
    } else {
      const key = scopeKey(entry.scope);
      const existing = privateBlobSets.get(key) ?? new Set<string>();
      for (const file of entry.files) existing.add(file.sha256);
      privateBlobSets.set(key, existing);
    }
  }
  const totalBlobs = new Set<string>([...sharedBlobs]);
  for (const blobs of privateBlobSets.values()) {
    for (const digest of blobs) totalBlobs.add(digest);
  }
  let totalBytes = 0;
  for (const digest of totalBlobs) totalBytes += blobSizes.get(digest) ?? 0;
  let sharedBytes = 0;
  for (const digest of sharedBlobs) sharedBytes += blobSizes.get(digest) ?? 0;
  let privateBytes = 0;
  const privateBytesByScope = new Map<string, number>();
  for (const [key, blobs] of privateBlobSets) {
    let scopeBytes = 0;
    for (const digest of blobs) {
      if (sharedBlobs.has(digest)) continue;
      scopeBytes += blobSizes.get(digest) ?? 0;
      privateBytes += blobSizes.get(digest) ?? 0;
    }
    privateBytesByScope.set(key, scopeBytes);
  }
  return { totalBytes, sharedBytes, privateBytes, privateBytesByScope };
}

function entryIdsProtectedByLease(catalog: OciCacheCatalog): Set<string> {
  return new Set(catalog.leases.map((lease) => lease.entryId));
}

function cleanupPendingDrops(catalog: OciCacheCatalog): number {
  let removed = 0;
  const stillPending: OciCacheCatalog["pendingPrivateDrops"] = [];
  for (const drop of catalog.pendingPrivateDrops) {
    const hasLease = catalog.leases.some(
      (lease) =>
        lease.scope.kind === "private" &&
        lease.scope.repositoryId === drop.repositoryId &&
        lease.scope.pullNumber === drop.pullNumber,
    );
    if (hasLease) {
      stillPending.push(drop);
      continue;
    }
    const before = catalog.entries.length;
    catalog.entries = catalog.entries.filter(
      (entry) =>
        !(
          entry.scope.kind === "private" &&
          entry.scope.repositoryId === drop.repositoryId &&
          entry.scope.pullNumber === drop.pullNumber
        ),
    );
    removed += before - catalog.entries.length;
  }
  catalog.pendingPrivateDrops = stillPending;
  return removed;
}

function deleteUnreferencedBlobs(
  storeRoot: string,
  catalog: OciCacheCatalog,
): { removedDigests: string[]; freedBytes: number } {
  const referenced = referencedBlobMap(catalog);
  const removedDigests: string[] = [];
  let freedBytes = 0;
  const blobsRoot = safeJoin(storeRoot, "blobs", "sha256");
  for (const name of readdirSorted(blobsRoot)) {
    if (!SHA256_PATTERN.test(name) || referenced.has(name)) continue;
    const file = path.join(blobsRoot, name);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    rmSync(file, { force: true });
    removedDigests.push(name);
    freedBytes += stat.size;
  }
  return { removedDigests, freedBytes };
}

export function openOciBuildCache(options: OciBuildCacheOptions): OciBuildCache {
  const now = options.now ?? (() => new Date());
  const storeRoot = ensureStoreRoot(options.cacheRoot);
  const withCatalog = <T>(callback: (catalog: OciCacheCatalog) => T): T =>
    withFileLock(
      lockPath(storeRoot),
      () => {
        const catalog = readCatalog(storeRoot, now());
        const result = callback(catalog);
        writeCatalog(storeRoot, catalog, now());
        return result;
      },
      { owner: "oci-build-cache" },
    );
  const withReadCatalog = <T>(callback: (catalog: OciCacheCatalog) => T): T =>
    withFileLock(lockPath(storeRoot), () => callback(readCatalog(storeRoot, now())), {
      owner: "oci-build-cache-read",
    });

  return {
    publish(input) {
      const scope = validateScope(input.scope);
      const compatibilityKey = validateCompatibilityKey(input.compatibilityKey);
      const provenanceInput = isRecord(input.provenance) ? { ...input.provenance } : {};
      const stage = resolveStage(input.stage, provenanceInput);
      assertScopeStage(scope, stage);
      const trustedPublication =
        scope.kind === "shared"
          ? validateTrustedSharedPublication(provenanceInput, compatibilityKey, stage)
          : undefined;
      validateExpected(input.expected);
      if (
        typeof input.exportDir !== "string" ||
        !path.isAbsolute(input.exportDir) ||
        /[\0\r\n]/.test(input.exportDir)
      ) {
        throw new OciBuildCachePolicyError("exportDir cache build OCI wajib path absolut");
      }
      const exportDir = path.resolve(input.exportDir);
      if (pathInside(options.cacheRoot, exportDir)) {
        throw new OciBuildCachePolicyError("exportDir tidak boleh berada di dalam cacheRoot");
      }
      if (!existsSync(exportDir)) {
        throw new OciBuildCacheError("Direktori ekspor cache build OCI tidak ditemukan");
      }
      const exportStat = lstatSync(exportDir);
      if (exportStat.isSymbolicLink() || !exportStat.isDirectory()) {
        throw new OciBuildCachePolicyError("ekspor cache build OCI harus direktori reguler");
      }
      const files = collectExportFiles(exportDir);
      if (files.length === 0) {
        throw new OciBuildCachePolicyError("ekspor cache build OCI kosong");
      }
      const contentErrors = validateBuildCacheContentPolicy(
        files.map((file) => ({ path: file.path, sha256: file.sha256, sizeBytes: file.sizeBytes })),
      );
      if (contentErrors.length > 0) {
        throw new OciBuildCachePolicyError(contentErrors.join("; "));
      }
      const manifestDigest = stableDigest(
        files.map((file) => ({ path: file.path, sha256: file.sha256, sizeBytes: file.sizeBytes })),
      );
      const id = sha256Text(
        JSON.stringify({
          scope: scopeKey(scope),
          compatibilityKey,
          ...(stage !== undefined ? { stage } : {}),
          manifestDigest,
        }),
      );
      const totalSizeBytes = files.reduce((total, file) => total + file.sizeBytes, 0);
      const timestamp = now().toISOString();
      const protectedBy = [...new Set(input.protectedBy ?? [])].sort();
      const provenance: Record<string, unknown> = {
        ...provenanceInput,
        ...(trustedPublication !== undefined ? { trustedPublication } : {}),
        ...(stage !== undefined ? { stage } : {}),
        expected: { ...input.expected },
        compatibilityKey,
      };
      const result = withCatalog((catalog) => {
        let newBlobBytes = 0;
        let reusedBlobBytes = 0;
        for (const file of files) {
          const installed = verifyAndInstallBlob({
            storeRoot,
            source: safeJoin(exportDir, ...file.path.split("/")),
            file,
          });
          if (installed) newBlobBytes += file.sizeBytes;
          else reusedBlobBytes += file.sizeBytes;
        }
        const existing = catalog.entries.find((entry) => entry.id === id);
        if (existing) {
          existing.lastAccessedAt = timestamp;
          existing.protectedBy = [...new Set([...existing.protectedBy, ...protectedBy])].sort();
          return { created: false, entry: existing, newBlobBytes, reusedBlobBytes };
        }
        const entry: OciCacheEntry = {
          id,
          scope,
          compatibilityKey,
          ...(stage !== undefined ? { stage } : {}),
          manifestDigest,
          files,
          totalSizeBytes,
          createdAt: timestamp,
          lastAccessedAt: timestamp,
          protectedBy,
          provenance,
        };
        catalog.entries.push(entry);
        return { created: true, entry, newBlobBytes, reusedBlobBytes };
      });
      return result;
    },

    has(input) {
      const scope = validateScope(input.scope);
      const compatibilityKey = validateCompatibilityKey(input.compatibilityKey);
      const requestedStage = validateStage(input.stage);
      assertScopeStage(scope, requestedStage);
      return withReadCatalog((catalog) =>
        catalog.entries.some((entry) => {
          if (
            scopeKey(entry.scope) !== scopeKey(scope) ||
            entry.compatibilityKey !== compatibilityKey ||
            (requestedStage !== undefined && entry.stage !== requestedStage) ||
            (scope.kind === "shared" && !isTrustedSharedEntry(entry))
          ) {
            return false;
          }
          return entry.files.every((file) => {
            const blob = blobPath(storeRoot, file.sha256);
            if (!existsSync(blob)) return false;
            const stat = lstatSync(blob);
            return !stat.isSymbolicLink() && stat.isFile() && stat.size === file.sizeBytes;
          });
        }),
      );
    },

    materialize(input) {
      const scope = validateScope(input.scope);
      const compatibilityKey = validateCompatibilityKey(input.compatibilityKey);
      const requestedStage = validateStage(input.stage);
      assertScopeStage(scope, requestedStage);
      if (typeof input.runId !== "string" || input.runId.trim().length === 0) {
        throw new OciBuildCachePolicyError("runId materialisasi cache build OCI wajib diisi");
      }
      if (
        typeof input.destinationDir !== "string" ||
        !path.isAbsolute(input.destinationDir) ||
        /[\0\r\n]/.test(input.destinationDir)
      ) {
        throw new OciBuildCachePolicyError("destinationDir cache build OCI wajib path absolut");
      }
      const destinationDir = path.resolve(input.destinationDir);
      if (pathInside(options.cacheRoot, destinationDir)) {
        throw new OciBuildCachePolicyError("destinationDir tidak boleh berada di dalam cacheRoot");
      }
      if (existsSync(destinationDir)) {
        const stat = lstatSync(destinationDir);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new OciBuildCachePolicyError("destinationDir harus direktori reguler");
        }
        if (readdirSorted(destinationDir).length > 0) {
          throw new OciBuildCachePolicyError("destinationDir materialisasi harus kosong");
        }
      }
      return withCatalog((catalog) => {
        const candidates = catalog.entries
          .filter(
            (entry) =>
              scopeKey(entry.scope) === scopeKey(scope) &&
              entry.compatibilityKey === compatibilityKey &&
              (requestedStage === undefined || entry.stage === requestedStage) &&
              (scope.kind !== "shared" || isTrustedSharedEntry(entry)),
          )
          .sort((left, right) => right.lastAccessedAt.localeCompare(left.lastAccessedAt));
        for (const entry of candidates) {
          const previousEntries = catalog.entries;
          let valid = true;
          for (const file of entry.files) {
            const blob = blobPath(storeRoot, file.sha256);
            if (!existsSync(blob)) {
              valid = false;
              break;
            }
            const stat = lstatSync(blob);
            if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== file.sizeBytes) {
              valid = false;
              break;
            }
          }
          if (!valid) {
            catalog.entries = previousEntries.filter((candidate) => candidate.id !== entry.id);
            continue;
          }
          ensureDir(destinationDir, 0o700);
          try {
            for (const file of entry.files) {
              const blob = blobPath(storeRoot, file.sha256);
              const target = safeJoin(destinationDir, ...file.path.split("/"));
              materializeBlob({
                source: blob,
                destination: target,
                expectedSha: file.sha256,
                expectedSize: file.sizeBytes,
              });
            }
          } catch {
            for (const name of readdirSorted(destinationDir)) {
              rmSync(path.join(destinationDir, name), { recursive: true, force: true });
            }
            catalog.entries = previousEntries.filter((candidate) => candidate.id !== entry.id);
            continue;
          }
          const timestamp = now().toISOString();
          entry.lastAccessedAt = timestamp;
          const leaseId = `lease-${String(process.pid)}-${randomToken(8)}`;
          catalog.leases.push({
            id: leaseId,
            scope,
            entryId: entry.id,
            runId: input.runId,
            createdAt: timestamp,
          });
          return {
            directory: destinationDir,
            scope,
            entryId: entry.id,
            compatibilityKey,
            ...(entry.stage !== undefined ? { stage: entry.stage } : {}),
            manifestDigest: entry.manifestDigest,
            leaseId,
            files: entry.files.map((file) => ({ ...file })),
          };
        }
        return null;
      });
    },

    releaseLease(leaseId) {
      return withCatalog((catalog) => {
        const before = catalog.leases.length;
        catalog.leases = catalog.leases.filter((lease) => lease.id !== leaseId);
        const removed = cleanupPendingDrops(catalog);
        if (removed > 0) deleteUnreferencedBlobs(storeRoot, catalog);
        return catalog.leases.length !== before;
      });
    },

    releaseRunLeases(runId) {
      return withCatalog((catalog) => {
        const before = catalog.leases.length;
        catalog.leases = catalog.leases.filter((lease) => lease.runId !== runId);
        if (cleanupPendingDrops(catalog) > 0) deleteUnreferencedBlobs(storeRoot, catalog);
        return before - catalog.leases.length;
      });
    },

    dropPrivateIndex(scope) {
      const validated = validateScope(scope);
      if (validated.kind !== "private") {
        throw new OciBuildCachePolicyError("Hanya indeks privat yang dapat dihapus");
      }
      return withCatalog((catalog) => {
        const key = scopeKey(validated);
        const hasLease = catalog.leases.some((lease) => scopeKey(lease.scope) === key);
        if (hasLease) {
          if (
            !catalog.pendingPrivateDrops.some(
              (drop) =>
                drop.repositoryId === validated.repositoryId &&
                drop.pullNumber === validated.pullNumber,
            )
          ) {
            catalog.pendingPrivateDrops.push({
              repositoryId: validated.repositoryId,
              pullNumber: validated.pullNumber,
            });
          }
          return 0;
        }
        const before = catalog.entries.length;
        catalog.entries = catalog.entries.filter((entry) => scopeKey(entry.scope) !== key);
        deleteUnreferencedBlobs(storeRoot, catalog);
        return before - catalog.entries.length;
      });
    },

    usage() {
      return withReadCatalog((catalog) => {
        const referenced = referencedBlobMap(catalog);
        const blobSizes = new Map<string, number>();
        const blobsRoot = safeJoin(storeRoot, "blobs", "sha256");
        for (const name of readdirSorted(blobsRoot)) {
          if (!SHA256_PATTERN.test(name)) continue;
          const stat = lstatSync(path.join(blobsRoot, name));
          if (stat.isSymbolicLink() || !stat.isFile()) continue;
          blobSizes.set(name, stat.size);
        }
        let uniqueBlobBytes = 0;
        for (const size of blobSizes.values()) uniqueBlobBytes += size;
        let unreferencedBlobBytes = 0;
        let unreferencedBlobCount = 0;
        for (const [digest, size] of blobSizes) {
          if (!referenced.has(digest)) {
            unreferencedBlobBytes += size;
            unreferencedBlobCount += 1;
          }
        }
        const usage = catalogBlobUsage(catalog, blobSizes);
        const sharedEntries = catalog.entries.filter((entry) => entry.scope.kind === "shared");
        const privateEntries = catalog.entries.filter((entry) => entry.scope.kind === "private");
        return {
          sharedBytes: usage.sharedBytes,
          privateBytes: usage.privateBytes,
          uniqueBlobBytes,
          blobCount: blobSizes.size,
          entryCount: catalog.entries.length,
          sharedEntryCount: sharedEntries.length,
          privateEntryCount: privateEntries.length,
          leaseCount: catalog.leases.length,
          unreferencedBlobCount,
          unreferencedBlobBytes,
        };
      });
    },

    evict(evictionOptions = {}) {
      return withCatalog((catalog) => {
        const leased = entryIdsProtectedByLease(catalog);
        const protectedEntryIds = new Set(evictionOptions.protectedEntryIds ?? []);
        const protectedTags = new Set(evictionOptions.protectedTags ?? []);
        const blobSizes = new Map<string, number>();
        const blobsRoot = safeJoin(storeRoot, "blobs", "sha256");
        for (const name of readdirSorted(blobsRoot)) {
          if (!SHA256_PATTERN.test(name)) continue;
          const stat = lstatSync(path.join(blobsRoot, name));
          if (stat.isSymbolicLink() || !stat.isFile()) continue;
          blobSizes.set(name, stat.size);
        }
        const initialUsage = catalogBlobUsage(catalog, blobSizes);
        const materializationLeaseRequired = (entry: OciCacheEntry): boolean =>
          leased.has(entry.id) ||
          protectedEntryIds.has(entry.id) ||
          entry.protectedBy.some((tag) => protectedTags.has(tag));
        const removedEntryIds: string[] = [];
        const evictOldest = (predicate: (entry: OciCacheEntry) => boolean): boolean => {
          const candidate = catalog.entries
            .filter((entry) => predicate(entry) && !materializationLeaseRequired(entry))
            .sort((left, right) =>
              left.lastAccessedAt === right.lastAccessedAt
                ? left.id.localeCompare(right.id)
                : left.lastAccessedAt.localeCompare(right.lastAccessedAt),
            )[0];
          if (!candidate) return false;
          catalog.entries = catalog.entries.filter((entry) => entry.id !== candidate.id);
          removedEntryIds.push(candidate.id);
          return true;
        };
        const evictPrivateOverQuota = (): boolean => {
          if (!evictionOptions.maxPrivateBytes) return false;
          let progress = false;
          for (const [key, maximum] of evictionOptions.maxPrivateBytes) {
            for (;;) {
              const current = catalogBlobUsage(catalog, blobSizes);
              if ((current.privateBytesByScope.get(key) ?? 0) <= maximum) break;
              if (
                !evictOldest(
                  (entry) => entry.scope.kind === "private" && scopeKey(entry.scope) === key,
                )
              ) {
                break;
              }
              progress = true;
            }
          }
          return progress;
        };
        const evictTotalOverQuota = (): boolean => {
          if (evictionOptions.maxTotalBytes === undefined) return false;
          let progress = false;
          for (;;) {
            const current = catalogBlobUsage(catalog, blobSizes);
            if (current.totalBytes <= evictionOptions.maxTotalBytes) break;
            if (!evictOldest(() => true)) break;
            progress = true;
          }
          return progress;
        };
        for (let pass = 0; pass < 4; pass += 1) {
          const privateProgress = evictPrivateOverQuota();
          const totalProgress = evictTotalOverQuota();
          if (!privateProgress && !totalProgress) break;
        }
        const blobs = deleteUnreferencedBlobs(storeRoot, catalog);
        const remaining = catalogBlobUsage(catalog, blobSizes);
        return {
          removedEntryIds,
          removedBlobDigests: blobs.removedDigests,
          freedBytes: Math.max(0, initialUsage.totalBytes - remaining.totalBytes),
          remainingBytes: remaining.totalBytes,
          remainingEntryCount: catalog.entries.length,
        };
      });
    },

    recover() {
      return withCatalog((catalog) => {
        cleanupPendingDrops(catalog);
        const tmpRoot = safeJoin(storeRoot, "tmp");
        let removedTempFiles = 0;
        for (const name of readdirSorted(tmpRoot)) {
          const target = path.join(tmpRoot, name);
          const stat = lstatSync(target);
          if (stat.isDirectory() && !stat.isSymbolicLink()) {
            rmSync(target, { recursive: true, force: true });
          } else {
            rmSync(target, { force: true });
          }
          removedTempFiles += 1;
        }
        const blobsRoot = safeJoin(storeRoot, "blobs", "sha256");
        for (const name of readdirSorted(blobsRoot)) {
          if (!name.includes(".tmp-")) continue;
          rmSync(path.join(blobsRoot, name), { force: true });
          removedTempFiles += 1;
        }
        const blobs = deleteUnreferencedBlobs(storeRoot, catalog);
        return {
          removedOrphanBlobs: blobs.removedDigests.length,
          removedTempFiles,
        };
      });
    },

    catalog() {
      return withReadCatalog((catalog) => catalog);
    },
  };
}

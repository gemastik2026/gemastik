import { execFile } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  CACHE_ROOT_CONFIG_FILES,
  CACHE_ROOT_SERVICE_ENV_FILE,
  cacheRootFromExistingConfig,
  isCacheRootInventoryAsset,
  remapInventoryCacheRoot,
  replaceServiceCacheRoot,
  serviceCacheRootFromEnv,
  updateConfigCacheRoot,
} from "./cache-root-config.ts";
import { resolveHostLayout } from "./host-layout.ts";
import type { HostLayout } from "./host-layout.ts";
import {
  appendJournalEntry,
  loadServerInventory,
  validateInstallationInventory,
} from "./installation-inventory.ts";
import type { InstallationInventory } from "./installation-inventory.ts";
import { maintenanceMarkerFile, readMaintenanceState } from "./maintenance-lock.ts";
import { PreviewQueueStore, previewQueueDatabaseFile } from "./preview-queue.ts";
import { hostQuarantineFile, runLockFile } from "./runtime.ts";
import {
  atomicWriteFile,
  atomicWriteJson,
  canonicalServerCacheRoot,
  isRecord,
  isUnknownArray,
  normalizeCacheRootPath,
  pathInside,
  randomToken,
  readJsonFile,
  safeJoin,
  sha256File,
  sha256Text,
  stableDigest,
  validateCacheRootPolicy,
  validateTrustedCacheRootFilesystem,
} from "./util.ts";

const STATE_FILE_NAME = "cache-root-migration.json";
const BACKUP_DIRECTORY_NAME = "cache-root-migration";
const MAINTENANCE_TTL_MS = 30 * 60 * 1000;
const FORBIDDEN_CACHE_PATHS = [
  "/mnt/model-storage/production",
  "/mnt/model-storage/research",
  "/mnt/model-storage/ci-cache",
  "/srv/production",
] as const;
const AI_SERVICES = ["gemastik-ai-reranker.service", "gemastik-ai-mineru.service"] as const;
const DEFAULT_SUPERVISOR_SERVICE = "gemastik-supervisor.service";
const DEFAULT_EDGE_SERVICES = ["gemastik-preview-proxy.service"] as const;
const MANAGED_SYSTEMD_UNITS = [
  "gemastik-supervisor.service",
  "gemastik-preview-proxy.service",
  "gemastik-result-relay.service",
  "gemastik-ai-reranker.service",
  "gemastik-ai-mineru.service",
] as const;

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type CacheRootMigrationRunner = (
  command: string,
  args: readonly string[],
) => Promise<CommandResult>;

export interface CacheRootMigrationBaseOptions {
  home: string;
  xdgRuntimeDir?: string | undefined;
  xdgConfigHome?: string | undefined;
  uid?: number | undefined;
  runner?: CacheRootMigrationRunner | undefined;
  services?: readonly string[] | undefined;
  now?: (() => Date) | undefined;
  lockTtlMs?: number | undefined;
}

export interface CacheRootMigrationOptions extends CacheRootMigrationBaseOptions {
  sourceRoot?: string | undefined;
  targetRoot?: string | undefined;
}

export type CacheRootMigrationStatus = "migrating" | "migrated" | "rolled_back" | "rollback_failed";

export interface CacheRootMigrationState {
  schemaVersion: 1;
  status: CacheRootMigrationStatus;
  phase: string;
  installationId: string;
  sourceRoot: string;
  targetRoot: string;
  planDigest: string;
  backupDir: string;
  token: string;
  owner: string;
  runKey: string;
  startedAt: string;
  updatedAt: string;
  activeServices?: readonly string[] | undefined;
  error?: string | undefined;
}

export interface CacheRootMigrationResult {
  ok: true;
  installationId: string;
  sourceRoot: string;
  targetRoot: string;
  backupDir: string | null;
  changed: boolean;
  alreadyMigrated: boolean;
  status: CacheRootMigrationStatus | "noop";
  filesUpdated: readonly string[];
  servicesRestarted: readonly string[];
  updatedAt: string;
}

export interface CacheRootMigrationPlanSummary {
  installationId: string;
  sourceRoot: string;
  targetRoot: string;
  alreadyMigrated: boolean;
  files: readonly string[];
  planDigest: string;
}

export interface CacheRootMigrationStatusResult {
  state: CacheRootMigrationState | null;
  maintenance: ReturnType<typeof readMaintenanceState>;
  lockPresent: boolean;
  markerPresent: boolean;
}

interface PlannedFile {
  name: string;
  target: string;
  before: string;
  after: string;
  mode: number;
}

interface MigrationPlan {
  installationId: string;
  sourceRoot: string;
  targetRoot: string;
  files: readonly PlannedFile[];
  digest: string;
}

interface LockIdentity {
  installationId: string;
  owner: string;
  runKey: string;
  token: string;
  planDigest: string;
}

interface MigrationLock {
  lockFile: string;
  markerFile: string;
  identity: LockIdentity;
  acquiredAt: string;
  expiresAt: string;
  adopted: boolean;
}

interface BackupEntry {
  name: string;
  target: string;
  existed: boolean;
  backupFile: string | null;
  sha256: string | null;
  afterSha256: string;
  mode: number | null;
}

interface BackupManifest {
  schemaVersion: 1;
  kind: "cache-root-migration";
  installationId: string;
  sourceRoot: string;
  targetRoot: string;
  planDigest: string;
  createdAt: string;
  files: readonly BackupEntry[];
}

interface ValidatedBackup {
  backupDir: string;
  manifest: BackupManifest;
  contents: ReadonlyMap<string, Buffer | null>;
}

function fail(message: string): never {
  throw new Error(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveUid(options: CacheRootMigrationBaseOptions): number | undefined {
  if (options.uid !== undefined) return options.uid;
  return typeof process.getuid === "function" ? process.getuid() : undefined;
}

function baseLayout(options: CacheRootMigrationBaseOptions): HostLayout {
  return resolveHostLayout({
    home: options.home,
    xdgRuntimeDir: options.xdgRuntimeDir,
    xdgConfigHome: options.xdgConfigHome,
    uid: resolveUid(options),
  });
}

function stateFile(layout: HostLayout): string {
  return safeJoin(layout.state, STATE_FILE_NAME);
}

function backupBase(layout: HostLayout): string {
  return safeJoin(layout.backups, BACKUP_DIRECTORY_NAME);
}

function migrationTargetFiles(layout: HostLayout): string[] {
  return [
    ...CACHE_ROOT_CONFIG_FILES.map((name) => path.join(layout.config, name)),
    path.join(layout.config, "receiver-launcher.json"),
    path.join(layout.config, CACHE_ROOT_SERVICE_ENV_FILE),
    layout.installationFile,
  ];
}

function allowedMigrationTargetNames(
  layout: HostLayout,
): Map<string, { name: string; target: string }> {
  const allowed = new Map<string, { name: string; target: string }>();
  for (const target of migrationTargetFiles(layout)) {
    allowed.set(path.resolve(target), { name: path.basename(target), target });
  }
  for (const name of MANAGED_SYSTEMD_UNITS) {
    const target = path.join(layout.systemdUser, name);
    allowed.set(path.resolve(target), { name, target });
  }
  return allowed;
}

function managedSystemdUnitTargets(
  layout: HostLayout,
  inventory: InstallationInventory,
): { name: string; target: string }[] {
  const result: { name: string; target: string }[] = [];
  const seen = new Set<string>();
  for (const asset of inventory.assets) {
    if (
      asset.scope !== "server" ||
      asset.kind !== "unit" ||
      asset.ownership !== "project-exclusive"
    ) {
      continue;
    }
    const target = path.resolve(asset.location);
    if (path.dirname(target) !== path.resolve(layout.systemdUser)) continue;
    const name = path.basename(target);
    if (!MANAGED_SYSTEMD_UNITS.some((unit) => unit === name)) continue;
    if (seen.has(name)) throw new Error(`Aset unit systemd ganda: ${name}`);
    seen.add(name);
    result.push({ name, target: path.join(layout.systemdUser, name) });
  }
  return result.sort((left, right) => left.name.localeCompare(right.name));
}

function planDigestFor(input: {
  installationId: string;
  sourceRoot: string;
  targetRoot: string;
  files: readonly {
    name: string;
    target: string;
    beforeSha256: string;
    afterSha256: string;
  }[];
}): string {
  return stableDigest(input);
}

function readReceiverCacheConfig(layout: HostLayout, cacheRoot: string): Record<string, unknown> {
  const file = path.join(layout.config, "receiver-launcher.json");
  const config = readJsonFile(file);
  if (
    !isRecord(config) ||
    config["egressMetaCachePath"] !== path.join(cacheRoot, "receiver-github-meta.json")
  ) {
    throw new Error("Lokasi cache metadata receiver tidak sesuai dengan root cache");
  }
  return config;
}

function defaultHomeCacheRoot(layout: HostLayout): string {
  return path.resolve(layout.installRoot, "cache");
}

function validateRootPolicy(
  layout: HostLayout,
  root: string,
  options: { allowDefault: boolean; uid: number | undefined },
): string {
  const normalized = normalizeCacheRootPath(root, "root cache");
  const defaultCache = defaultHomeCacheRoot(layout);
  validateCacheRootPolicy(normalized, {
    home: layout.home,
    installRoot: layout.installRoot,
    uid: options.uid,
    allowedDefaultRoot: options.allowDefault ? defaultCache : undefined,
    forbiddenPaths: FORBIDDEN_CACHE_PATHS,
  });
  if (normalized !== defaultCache && pathInside(layout.installRoot, normalized)) {
    throw new Error("cacheRoot kustom tidak boleh berada di dalam root instalasi");
  }
  return normalized;
}

function assertCacheDirectory(label: string, root: string, uid: number | undefined): void {
  if (!existsSync(root)) {
    throw new Error(`${label} tidak ditemukan: ${root}`);
  }
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(root);
  } catch (error) {
    throw new Error(`${label} tidak dapat diperiksa: ${errorMessage(error)}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} wajib direktori reguler tanpa symlink: ${root}`);
  }
  validateTrustedCacheRootFilesystem(root, { uid });
}

function assertRootsSeparated(sourceRoot: string, targetRoot: string): void {
  if (sourceRoot === targetRoot) throw new Error("sourceRoot dan targetRoot wajib berbeda");
  if (pathInside(sourceRoot, targetRoot) || pathInside(targetRoot, sourceRoot)) {
    throw new Error("sourceRoot dan targetRoot tidak boleh saling memuat");
  }
}

function looksAlreadyMigrated(
  layout: HostLayout,
  inventory: InstallationInventory | null,
  targetRoot: string,
): boolean {
  if (inventory === null) return false;
  try {
    assertActiveRoot(layout, targetRoot);
    return true;
  } catch {
    return false;
  }
}

function buildPlan(input: {
  layout: HostLayout;
  inventory: InstallationInventory | null;
  sourceRoot: string;
  targetRoot: string;
  nowIso: string;
}): MigrationPlan {
  const { layout, inventory, sourceRoot, targetRoot, nowIso } = input;
  const files: PlannedFile[] = [];
  for (const name of CACHE_ROOT_CONFIG_FILES) {
    const file = path.join(layout.config, name);
    if (!existsSync(file)) throw new Error(`Konfigurasi ${name} tidak ditemukan`);
    const before = readFileSync(file, "utf8");
    const parsed = readJsonFile(file);
    const configured = cacheRootFromExistingConfig(file, parsed);
    if (
      configured === undefined &&
      (name === "broker.json" || sourceRoot !== path.join(layout.installRoot, "cache"))
    ) {
      throw new Error(`cacheRoot pada ${name} belum ditetapkan; migrasi tidak dapat dilakukan`);
    }
    if (configured !== undefined && configured !== sourceRoot) {
      throw new Error(
        `cacheRoot pada ${name} (${configured}) tidak cocok dengan sourceRoot (${sourceRoot})`,
      );
    }
    const updated = updateConfigCacheRoot(file, parsed, targetRoot);
    files.push({
      name,
      target: file,
      before,
      after: JSON.stringify(updated, null, 2) + "\n",
      mode: 0o600,
    });
  }
  const receiverFile = path.join(layout.config, "receiver-launcher.json");
  const receiverConfig = readReceiverCacheConfig(layout, sourceRoot);
  files.push({
    name: "receiver-launcher.json",
    target: receiverFile,
    before: readFileSync(receiverFile, "utf8"),
    after:
      JSON.stringify(
        {
          ...receiverConfig,
          egressMetaCachePath: path.join(targetRoot, "receiver-github-meta.json"),
        },
        null,
        2,
      ) + "\n",
    mode: 0o600,
  });
  const envFile = path.join(layout.config, CACHE_ROOT_SERVICE_ENV_FILE);
  if (!existsSync(envFile))
    throw new Error(`Env layanan ${CACHE_ROOT_SERVICE_ENV_FILE} tidak ditemukan`);
  const envBefore = readFileSync(envFile, "utf8");
  const envConfigured = serviceCacheRootFromEnv(envBefore, envFile);
  if (envConfigured === undefined && sourceRoot !== path.join(layout.installRoot, "cache")) {
    throw new Error(`GEMASTIK_CACHE_ROOT pada ${CACHE_ROOT_SERVICE_ENV_FILE} belum ditetapkan`);
  }
  if (envConfigured !== undefined && envConfigured !== sourceRoot) {
    throw new Error(
      `GEMASTIK_CACHE_ROOT pada ${CACHE_ROOT_SERVICE_ENV_FILE} (${envConfigured}) tidak cocok dengan sourceRoot (${sourceRoot})`,
    );
  }
  files.push({
    name: CACHE_ROOT_SERVICE_ENV_FILE,
    target: envFile,
    before: envBefore,
    after: replaceServiceCacheRoot(envBefore, targetRoot, envFile),
    mode: 0o600,
  });
  if (inventory === null) throw new Error("Inventaris instalasi tidak ditemukan");
  for (const unit of managedSystemdUnitTargets(layout, inventory)) {
    const template = path.join(
      layout.current,
      "lib",
      "infra",
      "ephemeral-staging",
      "relays",
      unit.name,
    );
    if (!existsSync(template)) {
      throw new Error(`Template unit systemd tidak ditemukan: ${unit.name}`);
    }
    const stat = lstatSync(template);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Template unit systemd tidak aman: ${unit.name}`);
    }
    const before = existsSync(unit.target) ? readFileSync(unit.target, "utf8") : "";
    files.push({
      name: unit.name,
      target: unit.target,
      before,
      after: readFileSync(template, "utf8"),
      mode: 0o644,
    });
  }
  if (!existsSync(layout.installationFile))
    throw new Error("Berkas inventaris instalasi tidak ditemukan");
  const inventoryBefore = readFileSync(layout.installationFile, "utf8");
  const updatedInventory = remapInventoryCacheRoot({
    inventory,
    sourceRoot,
    targetRoot,
    now: nowIso,
  });
  validateInstallationInventory(updatedInventory);
  files.push({
    name: path.basename(layout.installationFile),
    target: layout.installationFile,
    before: inventoryBefore,
    after: JSON.stringify(updatedInventory, null, 2) + "\n",
    mode: 0o600,
  });
  const digest = planDigestFor({
    installationId: inventory.installationId,
    sourceRoot,
    targetRoot,
    files: files.map((file) => ({
      name: file.name,
      target: file.target,
      beforeSha256: sha256Text(file.before),
      afterSha256: sha256Text(file.after),
    })),
  });
  return {
    installationId: inventory.installationId,
    sourceRoot,
    targetRoot,
    files,
    digest,
  };
}

function isOwnedRecord(
  raw: unknown,
  identity: Pick<LockIdentity, "installationId" | "owner" | "runKey" | "token">,
): boolean {
  return (
    isRecord(raw) &&
    raw["owner"] === identity.owner &&
    raw["runKey"] === identity.runKey &&
    raw["token"] === identity.token &&
    (raw["installationId"] === undefined || raw["installationId"] === identity.installationId)
  );
}

function readLockRecord(file: string): unknown {
  if (!existsSync(file)) return null;
  return readJsonFile(file);
}

function assertHostIdle(
  layout: HostLayout,
  ownIdentity?: Pick<LockIdentity, "installationId" | "owner" | "runKey" | "token">,
): void {
  const lockFile = runLockFile(layout.state);
  if (existsSync(lockFile)) {
    if (ownIdentity === undefined || !isOwnedRecord(readLockRecord(lockFile), ownIdentity)) {
      throw new Error("Kunci host masih ada; host tidak kosong atau pemeliharaan lain berjalan");
    }
  }
  const markerFile = maintenanceMarkerFile(layout.state);
  if (existsSync(markerFile)) {
    if (ownIdentity === undefined || !isOwnedRecord(readLockRecord(markerFile), ownIdentity)) {
      throw new Error(
        "Penanda pemeliharaan masih ada; host tidak kosong atau pemeliharaan lain berjalan",
      );
    }
  }
  if (existsSync(hostQuarantineFile(layout.state))) {
    throw new Error("Host masih dikarantina");
  }
  const queueFile = previewQueueDatabaseFile(layout.state);
  if (existsSync(queueFile)) {
    const queue = new PreviewQueueStore({ stateRoot: layout.state });
    try {
      if (queue.isSlotBlocked()) {
        throw new Error(`Slot host diblokir: ${queue.slotBlockReason() ?? "tanpa alasan"}`);
      }
      if (queue.getActiveSession() !== null) {
        throw new Error("Masih ada sesi aktif di slot host preview");
      }
      if (queue.waitingNightlyReservations().length > 0) {
        throw new Error("Masih ada reservasi nightly yang menunggu slot");
      }
      if (queue.getActiveNightlyOwner() !== null) {
        throw new Error("Masih ada pemilik nightly aktif di slot host");
      }
      if (queue.listRoutes().some((route) => route.state === "active")) {
        throw new Error("Masih ada route preview aktif");
      }
    } finally {
      queue.close();
    }
  }
  for (const workRoot of [
    path.join(layout.runs, "previews"),
    path.join(layout.runs, "nightly"),
    path.join(layout.runs, "receiver"),
  ]) {
    if (!existsSync(workRoot)) continue;
    const stat = lstatSync(workRoot);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`WorkRoot tidak aman: ${workRoot}`);
    }
    const entries = readdirSync(workRoot);
    if (entries.length > 0) {
      throw new Error(`WorkRoot ${workRoot} tidak kosong: ${entries.slice(0, 5).join(", ")}`);
    }
  }
}

function lockRecordFor(
  identity: LockIdentity,
  input: { acquiredAt: string; expiresAt: string },
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    runKey: identity.runKey,
    owner: identity.owner,
    pid: process.pid,
    acquiredAt: input.acquiredAt,
    expiresAt: input.expiresAt,
    token: identity.token,
    maintenance: true,
  };
}

function markerRecordFor(
  identity: LockIdentity,
  input: { acquiredAt: string; heartbeatAt: string; expiresAt: string },
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    installationId: identity.installationId,
    planDigest: identity.planDigest,
    owner: identity.owner,
    runKey: identity.runKey,
    token: identity.token,
    phase: "exclusive",
    pid: process.pid,
    acquiredAt: input.acquiredAt,
    heartbeatAt: input.heartbeatAt,
    expiresAt: input.expiresAt,
  };
}

function lockIdentityForState(state: CacheRootMigrationState): LockIdentity {
  return {
    installationId: state.installationId,
    owner: state.owner,
    runKey: state.runKey,
    token: state.token,
    planDigest: state.planDigest,
  };
}

function writeExclusiveLockFile(
  file: string,
  identity: LockIdentity,
  input: { acquiredAt: string; expiresAt: string },
  errorPrefix: string,
): void {
  let fd: number | undefined;
  try {
    fd = openSync(file, "wx", 0o600);
  } catch (error) {
    throw new Error(`${errorPrefix}: ${errorMessage(error)}`);
  }
  try {
    writeFileSync(fd, JSON.stringify(lockRecordFor(identity, input), null, 2) + "\n");
    fsyncSync(fd);
  } catch (error) {
    try {
      closeSync(fd);
    } catch {
      void 0;
    }
    fd = undefined;
    rmSync(file, { force: true });
    throw new Error(`${errorPrefix}: ${errorMessage(error)}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function acquireMigrationLock(
  layout: HostLayout,
  identity: LockIdentity,
  now: () => Date,
  ttlMs: number,
): MigrationLock {
  const lockFile = runLockFile(layout.state);
  const markerFile = maintenanceMarkerFile(layout.state);
  if (existsSync(lockFile)) throw new Error("Kunci host sudah ada; migrasi lain atau host sibuk");
  if (existsSync(markerFile))
    throw new Error("Penanda pemeliharaan sudah ada; host sedang dipelihara");
  mkdirSync(layout.state, { recursive: true, mode: 0o700 });
  const acquiredAt = now().toISOString();
  const expiresAt = new Date(now().getTime() + ttlMs).toISOString();
  writeExclusiveLockFile(
    lockFile,
    identity,
    { acquiredAt, expiresAt },
    "Gagal memperoleh kunci host migrasi",
  );
  try {
    atomicWriteJson(
      markerFile,
      markerRecordFor(identity, { acquiredAt, heartbeatAt: acquiredAt, expiresAt }),
      0o600,
    );
  } catch (error) {
    rmSync(lockFile, { force: true });
    throw new Error(`Gagal menulis penanda pemeliharaan: ${errorMessage(error)}`);
  }
  return {
    lockFile,
    markerFile,
    identity,
    acquiredAt,
    expiresAt,
    adopted: false,
  };
}

function validateExistingRecoveryLock(
  layout: HostLayout,
  identity: LockIdentity,
): { lockFile: string; markerFile: string; acquiredAt: string | null } {
  const lockFile = runLockFile(layout.state);
  const markerFile = maintenanceMarkerFile(layout.state);
  const lockExists = existsSync(lockFile);
  const markerExists = existsSync(markerFile);
  if (!lockExists && !markerExists) {
    return { lockFile, markerFile, acquiredAt: null };
  }
  let acquiredAt: string | null = null;
  if (lockExists) {
    const raw = readLockRecord(lockFile);
    if (!isOwnedRecord(raw, identity)) {
      throw new Error("Kunci host dimiliki proses lain; pemulihan migrasi ditolak");
    }
    if (isRecord(raw) && typeof raw["acquiredAt"] === "string") acquiredAt = raw["acquiredAt"];
  }
  if (markerExists) {
    const raw = readLockRecord(markerFile);
    if (!isOwnedRecord(raw, identity)) {
      throw new Error("Penanda pemeliharaan dimiliki proses lain; pemulihan ditolak");
    }
  }
  return { lockFile, markerFile, acquiredAt };
}

function adoptOrAcquireRecoveryLock(
  layout: HostLayout,
  state: CacheRootMigrationState,
  now: () => Date,
  ttlMs: number,
): MigrationLock {
  const identity = lockIdentityForState(state);
  const existing = validateExistingRecoveryLock(layout, identity);
  const acquiredAt = existing.acquiredAt ?? now().toISOString();
  const heartbeat = now().toISOString();
  const expiresAt = new Date(now().getTime() + ttlMs).toISOString();
  let createdLock = false;
  try {
    if (!existsSync(existing.lockFile)) {
      writeExclusiveLockFile(
        existing.lockFile,
        identity,
        { acquiredAt, expiresAt },
        "Gagal memperoleh ulang kunci migrasi",
      );
      createdLock = true;
    }
    atomicWriteJson(existing.lockFile, lockRecordFor(identity, { acquiredAt, expiresAt }), 0o600);
    atomicWriteJson(
      existing.markerFile,
      markerRecordFor(identity, { acquiredAt, heartbeatAt: heartbeat, expiresAt }),
      0o600,
    );
  } catch (error) {
    if (createdLock) rmSync(existing.lockFile, { force: true });
    throw new Error(`Gagal memperoleh ulang kunci migrasi: ${errorMessage(error)}`);
  }
  return {
    lockFile: existing.lockFile,
    markerFile: existing.markerFile,
    identity,
    acquiredAt,
    expiresAt,
    adopted: true,
  };
}

function releaseMigrationLock(layout: HostLayout, lock: MigrationLock): void {
  const lockFile = runLockFile(layout.state);
  const markerFile = maintenanceMarkerFile(layout.state);
  const lockExists = existsSync(lockFile);
  const markerExists = existsSync(markerFile);
  if (lockExists && !isOwnedRecord(readLockRecord(lockFile), lock.identity)) {
    throw new Error("Kunci host bukan milik migrasi ini; pelepasan ditolak");
  }
  if (markerExists && !isOwnedRecord(readLockRecord(markerFile), lock.identity)) {
    throw new Error("Penanda pemeliharaan bukan milik migrasi ini; pelepasan ditolak");
  }
  if (markerExists) rmSync(markerFile, { force: true });
  if (lockExists) rmSync(lockFile, { force: true });
}

function statePathForBackup(layout: HostLayout, backupDir: string): string {
  const base = backupBase(layout);
  const resolvedBackup = path.resolve(backupDir);
  if (resolvedBackup === base || !pathInside(base, resolvedBackup)) {
    throw new Error("Direktori backup migrasi di luar ruang backup yang diizinkan");
  }
  return resolvedBackup;
}

function createBackup(
  layout: HostLayout,
  plan: MigrationPlan,
  now: () => Date,
): { backupDir: string; manifest: BackupManifest } {
  const base = backupBase(layout);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const stamp = now().toISOString().replace(/[:.]/g, "-");
  let backupDir = safeJoin(base, `migration-${stamp}-${randomToken(4)}`);
  for (let attempt = 0; existsSync(backupDir); attempt += 1) {
    if (attempt >= 5) throw new Error("Gagal membuat direktori backup migrasi unik");
    backupDir = safeJoin(base, `migration-${stamp}-${randomToken(4)}`);
  }
  mkdirSync(backupDir, { mode: 0o700 });
  try {
    const entries: BackupEntry[] = [];
    for (const [index, file] of plan.files.entries()) {
      const afterSha256 = sha256Text(file.after);
      if (existsSync(file.target)) {
        if (sha256File(file.target) !== sha256Text(file.before)) {
          throw new Error(`Berkas berubah sejak rencana migrasi: ${file.target}`);
        }
        const backupFile = `file-${String(index)}`;
        const destination = safeJoin(backupDir, backupFile);
        const content = readFileSync(file.target);
        atomicWriteFile(destination, content, { mode: 0o600 });
        const stat = lstatSync(file.target);
        entries.push({
          name: file.name,
          target: file.target,
          existed: true,
          backupFile,
          sha256: sha256File(destination),
          afterSha256,
          mode: stat.mode & 0o777,
        });
      } else {
        if (sha256Text(file.before) !== sha256Text("")) {
          throw new Error(`Berkas hilang sejak rencana migrasi: ${file.target}`);
        }
        entries.push({
          name: file.name,
          target: file.target,
          existed: false,
          backupFile: null,
          sha256: null,
          afterSha256,
          mode: null,
        });
      }
    }
    const manifest: BackupManifest = {
      schemaVersion: 1,
      kind: "cache-root-migration",
      installationId: plan.installationId,
      sourceRoot: plan.sourceRoot,
      targetRoot: plan.targetRoot,
      planDigest: plan.digest,
      createdAt: now().toISOString(),
      files: entries,
    };
    atomicWriteJson(safeJoin(backupDir, "backup-manifest.json"), manifest, 0o600);
    return { backupDir, manifest };
  } catch (error) {
    rmSync(backupDir, { recursive: true, force: true });
    throw error;
  }
}

function validateBackup(
  layout: HostLayout,
  backupDirInput: string,
  state: CacheRootMigrationState,
): ValidatedBackup {
  const backupDir = statePathForBackup(layout, backupDirInput);
  if (!existsSync(backupDir))
    throw new Error(`Direktori backup migrasi tidak ditemukan: ${backupDir}`);
  const raw = readJsonFile(safeJoin(backupDir, "backup-manifest.json"));
  if (
    !isRecord(raw) ||
    raw["schemaVersion"] !== 1 ||
    raw["kind"] !== "cache-root-migration" ||
    raw["installationId"] !== state.installationId ||
    typeof raw["sourceRoot"] !== "string" ||
    typeof raw["targetRoot"] !== "string" ||
    typeof raw["planDigest"] !== "string" ||
    typeof raw["createdAt"] !== "string" ||
    !isUnknownArray(raw["files"])
  ) {
    throw new Error("Manifest backup migrasi tidak valid");
  }
  if (raw["planDigest"] !== state.planDigest) {
    throw new Error("Digest rencana pada manifest backup tidak cocok dengan state");
  }
  if (
    path.resolve(raw["sourceRoot"]) !== path.resolve(state.sourceRoot) ||
    path.resolve(raw["targetRoot"]) !== path.resolve(state.targetRoot)
  ) {
    throw new Error("Root pada manifest backup migrasi tidak cocok dengan state");
  }
  const expectedTargets = allowedMigrationTargetNames(layout);
  const seen = new Set<string>();
  const entries: BackupEntry[] = [];
  const contents = new Map<string, Buffer | null>();
  for (const item of raw["files"]) {
    if (
      !isRecord(item) ||
      typeof item["name"] !== "string" ||
      item["name"].length === 0 ||
      typeof item["target"] !== "string" ||
      typeof item["existed"] !== "boolean" ||
      typeof item["afterSha256"] !== "string" ||
      !/^[0-9a-f]{64}$/.test(item["afterSha256"]) ||
      (item["backupFile"] !== null && typeof item["backupFile"] !== "string") ||
      (item["sha256"] !== null && typeof item["sha256"] !== "string") ||
      (item["mode"] !== null &&
        (typeof item["mode"] !== "number" ||
          !Number.isSafeInteger(item["mode"]) ||
          item["mode"] < 0 ||
          item["mode"] > 0o777))
    ) {
      throw new Error("Entri manifest backup migrasi tidak valid");
    }
    const resolvedTarget = path.resolve(item["target"]);
    const expectedTarget = expectedTargets.get(resolvedTarget);
    if (expectedTarget === undefined) {
      throw new Error(`Target backup migrasi tidak dikenal: ${item["target"]}`);
    }
    if (item["name"] !== expectedTarget.name) {
      throw new Error(`Nama target backup migrasi tidak cocok: ${item["target"]}`);
    }
    if (seen.has(resolvedTarget)) {
      throw new Error(`Target backup migrasi ganda: ${expectedTarget.target}`);
    }
    seen.add(resolvedTarget);
    if (item["existed"]) {
      if (
        typeof item["backupFile"] !== "string" ||
        typeof item["sha256"] !== "string" ||
        !/^[0-9a-f]{64}$/.test(item["sha256"])
      ) {
        throw new Error(`Metadata berkas backup tidak lengkap: ${expectedTarget.target}`);
      }
      const source = safeJoin(backupDir, item["backupFile"]);
      if (!existsSync(source)) {
        throw new Error(`Berkas backup migrasi hilang: ${expectedTarget.target}`);
      }
      if (sha256File(source) !== item["sha256"]) {
        throw new Error(`Digest backup migrasi tidak cocok: ${expectedTarget.target}`);
      }
      entries.push({
        name: item["name"],
        target: expectedTarget.target,
        existed: true,
        backupFile: item["backupFile"],
        sha256: item["sha256"],
        afterSha256: item["afterSha256"],
        mode: item["mode"],
      });
      contents.set(expectedTarget.target, readFileSync(source));
    } else {
      if (item["backupFile"] !== null || item["sha256"] !== null || item["mode"] !== null) {
        throw new Error(`Metadata berkas backup tidak lengkap: ${expectedTarget.target}`);
      }
      entries.push({
        name: item["name"],
        target: expectedTarget.target,
        existed: false,
        backupFile: null,
        sha256: null,
        afterSha256: item["afterSha256"],
        mode: null,
      });
      contents.set(expectedTarget.target, null);
    }
  }
  for (const target of migrationTargetFiles(layout)) {
    if (!seen.has(path.resolve(target))) {
      throw new Error(`Manifest backup migrasi tidak memuat target wajib: ${target}`);
    }
  }
  const computedDigest = planDigestFor({
    installationId: state.installationId,
    sourceRoot: state.sourceRoot,
    targetRoot: state.targetRoot,
    files: entries.map((entry) => ({
      name: entry.name,
      target: entry.target,
      beforeSha256: entry.sha256 ?? sha256Text(""),
      afterSha256: entry.afterSha256,
    })),
  });
  if (computedDigest !== state.planDigest) {
    throw new Error("Manifest backup migrasi tidak cocok dengan rencana migrasi");
  }
  return {
    backupDir,
    manifest: {
      schemaVersion: 1,
      kind: "cache-root-migration",
      installationId: state.installationId,
      sourceRoot: state.sourceRoot,
      targetRoot: state.targetRoot,
      planDigest: state.planDigest,
      createdAt: raw["createdAt"],
      files: entries,
    },
    contents,
  };
}

function restoreBackup(backup: ValidatedBackup): void {
  for (const entry of backup.manifest.files) {
    const content = backup.contents.get(entry.target);
    if (entry.existed) {
      if (content === undefined || content === null) {
        throw new Error(`Isi backup hilang: ${entry.target}`);
      }
      const mode = entry.mode ?? 0o600;
      atomicWriteFile(entry.target, content, { mode });
      chmodSync(entry.target, mode);
    } else {
      rmSync(entry.target, { force: true });
    }
  }
  for (const entry of backup.manifest.files) {
    if (entry.existed) {
      if (!existsSync(entry.target)) {
        throw new Error(`Berkas rollback hilang setelah pemulihan: ${entry.target}`);
      }
      const stat = lstatSync(entry.target);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(`Berkas rollback tidak aman: ${entry.target}`);
      }
      if (sha256File(entry.target) !== entry.sha256) {
        throw new Error(`Verifikasi isi berkas rollback gagal: ${entry.target}`);
      }
    } else if (existsSync(entry.target)) {
      throw new Error(`Berkas rollback seharusnya tidak ada: ${entry.target}`);
    }
  }
}

function assertActiveRoot(layout: HostLayout, expectedRoot: string): InstallationInventory {
  const expected = path.resolve(expectedRoot);
  for (const name of CACHE_ROOT_CONFIG_FILES) {
    const file = path.join(layout.config, name);
    if (!existsSync(file)) throw new Error(`Konfigurasi ${name} hilang setelah migrasi`);
    const configured = cacheRootFromExistingConfig(file, readJsonFile(file));
    if (
      configured === undefined &&
      expected === defaultHomeCacheRoot(layout) &&
      name !== "broker.json"
    )
      continue;
    if (configured !== expected) {
      throw new Error(`cacheRoot pada ${name} (${configured ?? "tidak ada"}) bukan ${expected}`);
    }
  }
  const envFile = path.join(layout.config, CACHE_ROOT_SERVICE_ENV_FILE);
  if (!existsSync(envFile)) throw new Error(`Env layanan ${CACHE_ROOT_SERVICE_ENV_FILE} hilang`);
  const envRoot = serviceCacheRootFromEnv(readFileSync(envFile, "utf8"), envFile);
  if (
    envRoot !== expected &&
    !(envRoot === undefined && expected === defaultHomeCacheRoot(layout))
  ) {
    throw new Error(
      `GEMASTIK_CACHE_ROOT pada ${CACHE_ROOT_SERVICE_ENV_FILE} (${envRoot ?? "tidak ada"}) bukan ${expected}`,
    );
  }
  readReceiverCacheConfig(layout, expected);
  const inventory = loadServerInventory(layout);
  if (inventory === null) throw new Error("Inventaris instalasi hilang");
  let cacheRootAssets = 0;
  for (const asset of inventory.assets) {
    if (!isCacheRootInventoryAsset(asset)) continue;
    cacheRootAssets += 1;
    const location = normalizeCacheRootPath(asset.location, `cacheRoot inventaris ${asset.name}`);
    if (location !== expected) {
      throw new Error(`cacheRoot inventaris (${location}) bukan ${expected}`);
    }
  }
  if (cacheRootAssets === 0) throw new Error("Inventaris tidak mencatat root cache aktif");
  return inventory;
}

function assertRollbackFresh(backup: ValidatedBackup): void {
  for (const entry of backup.manifest.files) {
    if (!existsSync(entry.target)) {
      throw new Error(
        `Rollback ditolak: berkas hasil migrasi berubah atau hilang (stale): ${entry.target}`,
      );
    }
    const stat = lstatSync(entry.target);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Rollback ditolak: berkas hasil migrasi tidak aman (stale): ${entry.target}`);
    }
    if (sha256File(entry.target) !== entry.afterSha256) {
      throw new Error(
        `Rollback ditolak: berkas hasil migrasi berubah setelah migrasi (stale): ${entry.target}`,
      );
    }
  }
}

function applyPlan(plan: MigrationPlan): void {
  for (const file of plan.files) {
    atomicWriteFile(file.target, file.after, { mode: file.mode });
    if (readFileSync(file.target, "utf8") !== file.after) {
      throw new Error(`Verifikasi penulisan gagal: ${file.target}`);
    }
  }
}

function defaultRunner(command: string, args: readonly string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(command, [...args], { encoding: "utf8", timeout: 60_000 }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ code: 0, stdout, stderr });
        return;
      }
      const rawCode = (error as { code?: unknown }).code;
      const code = typeof rawCode === "number" ? rawCode : typeof rawCode === "string" ? 1 : 1;
      resolve({ code, stdout, stderr: stderr || error.message });
    });
  });
}

function dedupeServices(services: readonly string[]): string[] {
  const result: string[] = [];
  for (const service of services) {
    if (!/^[A-Za-z0-9@_.-]{1,120}$/.test(service)) {
      throw new Error(`Nama layanan systemd migrasi tidak valid: ${service}`);
    }
    if (!result.includes(service)) result.push(service);
  }
  return result;
}

function serviceOrder(
  layout: HostLayout,
  override: readonly string[] | undefined,
): { stop: string[]; start: string[] } {
  if (override !== undefined) {
    const list = dedupeServices(override);
    return { stop: list, start: [...list].reverse() };
  }
  let supervisor = DEFAULT_SUPERVISOR_SERVICE;
  let edge: string[] = [...DEFAULT_EDGE_SERVICES];
  let ingress: string[] = [];
  const releaseConfigFile = path.join(layout.config, "preview-release.json");
  if (existsSync(releaseConfigFile)) {
    try {
      const raw = readJsonFile(releaseConfigFile);
      if (isRecord(raw) && isRecord(raw["services"])) {
        const services = raw["services"];
        if (typeof services["supervisor"] === "string") supervisor = services["supervisor"];
        if (
          isUnknownArray(services["edge"]) &&
          services["edge"].every((entry): entry is string => typeof entry === "string")
        ) {
          edge = [...services["edge"]];
        }
        if (
          isUnknownArray(services["ingress"]) &&
          services["ingress"].every((entry): entry is string => typeof entry === "string")
        ) {
          ingress = [...services["ingress"]];
        }
      }
    } catch {
      void 0;
    }
  }
  const stop = dedupeServices([...ingress, ...edge, supervisor, ...AI_SERVICES]);
  const start = dedupeServices([...AI_SERVICES, supervisor, ...edge, ...ingress]);
  return { stop, start };
}

async function activeServicesInOrder(
  runner: CacheRootMigrationRunner,
  services: readonly string[],
): Promise<string[]> {
  const active: string[] = [];
  for (const service of services) {
    const result = await runner("systemctl", ["--user", "is-active", service]);
    const state = result.stdout.trim();
    if (result.code === 0) {
      active.push(service);
      continue;
    }
    if (
      state === "inactive" ||
      state === "failed" ||
      state === "unknown" ||
      state === "activating" ||
      state === "deactivating"
    ) {
      continue;
    }
    throw new Error(
      `Gagal memeriksa status layanan ${service} (kode ${String(result.code)}): ${(result.stderr || result.stdout).trim().slice(-300)}`,
    );
  }
  return active;
}

async function stopServices(
  runner: CacheRootMigrationRunner,
  services: readonly string[],
  stoppedOut?: string[],
): Promise<string[]> {
  const stopped: string[] = [];
  for (const service of services) {
    const result = await runner("systemctl", ["--user", "stop", service]);
    if (result.code !== 0) {
      throw new Error(
        `Gagal menghentikan layanan ${service} (kode ${String(result.code)}): ${(result.stderr || result.stdout).trim().slice(-300)}`,
      );
    }
    stopped.push(service);
    stoppedOut?.push(service);
  }
  return stopped;
}

async function reloadSystemd(runner: CacheRootMigrationRunner): Promise<void> {
  const result = await runner("systemctl", ["--user", "daemon-reload"]);
  if (result.code !== 0) {
    throw new Error(
      `Gagal memuat ulang systemd user (kode ${String(result.code)}): ${(result.stderr || result.stdout).trim().slice(-300)}`,
    );
  }
}

async function verifyTargetData(
  runner: CacheRootMigrationRunner,
  sourceRoot: string,
  targetRoot: string,
): Promise<void> {
  const source = `${path.resolve(sourceRoot)}${path.sep}`;
  const target = `${path.resolve(targetRoot)}${path.sep}`;
  const result = await runner("rsync", [
    "--archive",
    "--hard-links",
    "--checksum",
    "--delete",
    "--dry-run",
    "--itemize-changes",
    source,
    target,
  ]);
  if (result.code !== 0) {
    throw new Error(
      `Verifikasi data target gagal (kode ${String(result.code)}): ${(result.stderr || result.stdout).trim().slice(-300)}`,
    );
  }
  const changes = result.stdout.trim();
  if (changes.length > 0) {
    throw new Error(
      `Data target belum terverifikasi sama dengan sourceRoot: ${changes.slice(0, 300)}`,
    );
  }
}

async function assertAiUnitsUseCacheRoot(runner: CacheRootMigrationRunner): Promise<void> {
  for (const service of AI_SERVICES) {
    const result = await runner("systemctl", ["--user", "cat", service]);
    const lines = result.stdout.split(/\r?\n/);
    const start = lines.filter((line) => /^ExecStart=.+/.test(line));
    if (
      result.code !== 0 ||
      !lines.includes("EnvironmentFile=%h/.gemastik/config/ai-plane-host.env") ||
      start.length !== 1 ||
      !start[0]?.includes("${GEMASTIK_CACHE_ROOT}/models/") ||
      start[0].includes("%h/.gemastik/cache/models/")
    ) {
      throw new Error(`Unit ${service} belum memakai root cache dari env rilis aktif`);
    }
  }
}

async function startServices(
  runner: CacheRootMigrationRunner,
  services: readonly string[],
): Promise<string[]> {
  const started: string[] = [];
  for (const service of services) {
    const result = await runner("systemctl", ["--user", "start", service]);
    if (result.code !== 0) {
      throw new Error(
        `Gagal menyalakan layanan ${service} (kode ${String(result.code)}): ${(result.stderr || result.stdout).trim().slice(-300)}`,
      );
    }
    started.push(service);
  }
  return started;
}

function readMigrationState(layout: HostLayout): CacheRootMigrationState | null {
  const file = stateFile(layout);
  if (!existsSync(file)) return null;
  const raw = readJsonFile(file);
  if (!isRecord(raw) || raw["schemaVersion"] !== 1) {
    throw new Error("State migrasi root cache tidak valid");
  }
  const status = raw["status"];
  if (
    status !== "migrating" &&
    status !== "migrated" &&
    status !== "rolled_back" &&
    status !== "rollback_failed"
  ) {
    throw new Error("Status state migrasi root cache tidak valid");
  }
  const requireField = (key: string): string => {
    const value = raw[key];
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`Field state migrasi tidak valid: ${key}`);
    }
    return value;
  };
  if (raw["error"] !== undefined && typeof raw["error"] !== "string") {
    throw new Error("Field error state migrasi tidak valid");
  }
  let activeServices: string[] | undefined;
  if (raw["activeServices"] !== undefined) {
    if (
      !isUnknownArray(raw["activeServices"]) ||
      !raw["activeServices"].every((entry): entry is string => typeof entry === "string")
    ) {
      throw new Error("Field activeServices state migrasi tidak valid");
    }
    activeServices = dedupeServices(raw["activeServices"]);
  }
  const state: CacheRootMigrationState = {
    schemaVersion: 1,
    status,
    phase: requireField("phase"),
    installationId: requireField("installationId"),
    sourceRoot: normalizeCacheRootPath(requireField("sourceRoot"), "sourceRoot state"),
    targetRoot: normalizeCacheRootPath(requireField("targetRoot"), "targetRoot state"),
    planDigest: requireField("planDigest"),
    backupDir: requireField("backupDir"),
    token: requireField("token"),
    owner: requireField("owner"),
    runKey: requireField("runKey"),
    startedAt: requireField("startedAt"),
    updatedAt: requireField("updatedAt"),
    ...(activeServices !== undefined ? { activeServices } : {}),
    ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {}),
  };
  return state;
}

function saveMigrationState(layout: HostLayout, state: CacheRootMigrationState): void {
  atomicWriteJson(stateFile(layout), state, 0o600);
}

function appendJournalBestEffort(
  layout: HostLayout,
  installationId: string,
  entry: {
    kind: string;
    target: string;
    phase: "intent" | "result" | "note";
    status?: "ok" | "noop" | "failed";
    changed?: boolean;
    message?: string;
    error?: string;
    at: string;
  },
): void {
  try {
    appendJournalEntry(layout, installationId, {
      schemaVersion: 1,
      installationId,
      ...entry,
    });
  } catch {
    void 0;
  }
}

function resultFromState(
  state: CacheRootMigrationState,
  input: {
    changed: boolean;
    alreadyMigrated?: boolean;
    filesUpdated?: readonly string[];
    servicesRestarted?: readonly string[];
  },
): CacheRootMigrationResult {
  return {
    ok: true,
    installationId: state.installationId,
    sourceRoot: state.sourceRoot,
    targetRoot: state.targetRoot,
    backupDir: state.backupDir,
    changed: input.changed,
    alreadyMigrated: input.alreadyMigrated === true,
    status: state.status,
    filesUpdated: input.filesUpdated ?? [],
    servicesRestarted: input.servicesRestarted ?? [],
    updatedAt: state.updatedAt,
  };
}

function alreadyResult(
  layout: HostLayout,
  targetRoot: string,
  nowIso: string,
): CacheRootMigrationResult {
  const existing = readMigrationState(layout);
  if (existing !== null && path.resolve(existing.targetRoot) === path.resolve(targetRoot)) {
    if (existing.status !== "migrated") {
      throw new Error(
        `Status migrasi sebelumnya ${existing.status}; jalankan rollback terlebih dahulu`,
      );
    }
    return resultFromState(existing, { changed: false, alreadyMigrated: true });
  }
  const installationId = loadServerInventory(layout)?.installationId ?? "unknown";
  return {
    ok: true,
    installationId,
    sourceRoot: existing?.sourceRoot ?? targetRoot,
    targetRoot: path.resolve(targetRoot),
    backupDir: existing?.backupDir ?? null,
    changed: false,
    alreadyMigrated: true,
    status: "noop",
    filesUpdated: [],
    servicesRestarted: [],
    updatedAt: nowIso,
  };
}

function resolveMigrationInputs(options: CacheRootMigrationOptions): {
  layout: HostLayout;
  sourceRoot: string;
  targetRoot: string;
  uid: number | undefined;
} {
  const uid = resolveUid(options);
  const targetRaw =
    options.targetRoot ??
    (uid === undefined
      ? fail("UID diperlukan untuk menentukan root cache kanonis")
      : canonicalServerCacheRoot(uid));
  const layout = resolveHostLayout({
    home: options.home,
    xdgRuntimeDir: options.xdgRuntimeDir,
    xdgConfigHome: options.xdgConfigHome,
    uid,
    cacheRoot: targetRaw,
  });
  const targetRoot = path.resolve(layout.cache);
  const defaultSource = defaultHomeCacheRoot(layout);
  const sourceRoot = validateRootPolicy(layout, options.sourceRoot ?? defaultSource, {
    allowDefault: true,
    uid,
  });
  assertRootsSeparated(sourceRoot, targetRoot);
  assertCacheDirectory("sourceRoot", sourceRoot, uid);
  assertCacheDirectory("targetRoot", targetRoot, uid);
  return { layout, sourceRoot, targetRoot, uid };
}

function loadPlanForMigration(options: CacheRootMigrationOptions): {
  layout: HostLayout;
  plan: MigrationPlan;
  now: () => Date;
} {
  const inputs = resolveMigrationInputs(options);
  const inventory = loadServerInventory(inputs.layout);
  if (inventory === null) {
    throw new Error(
      "Inventaris instalasi tidak ditemukan; migrasi hanya untuk instalasi eksisting",
    );
  }
  const now = options.now ?? (() => new Date());
  const plan = buildPlan({
    layout: inputs.layout,
    inventory,
    sourceRoot: inputs.sourceRoot,
    targetRoot: inputs.targetRoot,
    nowIso: now().toISOString(),
  });
  return { layout: inputs.layout, plan, now };
}

export function planCacheRootMigration(
  options: CacheRootMigrationOptions,
): CacheRootMigrationPlanSummary {
  const uid = resolveUid(options);
  const targetRaw =
    options.targetRoot ??
    (uid === undefined
      ? fail("UID diperlukan untuk menentukan root cache kanonis")
      : canonicalServerCacheRoot(uid));
  const base = resolveHostLayout({
    home: options.home,
    xdgRuntimeDir: options.xdgRuntimeDir,
    xdgConfigHome: options.xdgConfigHome,
    uid,
  });
  const targetRoot = validateRootPolicy(base, targetRaw, { allowDefault: true, uid });
  const inventory = loadServerInventory(base);
  if (looksAlreadyMigrated(base, inventory, targetRoot)) {
    const existing = readMigrationState(base);
    return {
      installationId: inventory?.installationId ?? existing?.installationId ?? "unknown",
      sourceRoot: existing?.sourceRoot ?? path.resolve(base.installRoot, "cache"),
      targetRoot,
      alreadyMigrated: true,
      files: [],
      planDigest: existing?.planDigest ?? "",
    };
  }
  const { plan } = loadPlanForMigration(options);
  return {
    installationId: plan.installationId,
    sourceRoot: plan.sourceRoot,
    targetRoot: plan.targetRoot,
    alreadyMigrated: false,
    files: plan.files.map((file) => file.target),
    planDigest: plan.digest,
  };
}

export async function migrateCacheRoot(
  options: CacheRootMigrationOptions,
): Promise<CacheRootMigrationResult> {
  const uid = resolveUid(options);
  const targetRaw =
    options.targetRoot ??
    (uid === undefined
      ? fail("UID diperlukan untuk menentukan root cache kanonis")
      : canonicalServerCacheRoot(uid));
  const base = resolveHostLayout({
    home: options.home,
    xdgRuntimeDir: options.xdgRuntimeDir,
    xdgConfigHome: options.xdgConfigHome,
    uid,
  });
  const targetRoot = validateRootPolicy(base, targetRaw, { allowDefault: true, uid });
  const now = options.now ?? (() => new Date());
  const preInventory = loadServerInventory(base);
  if (looksAlreadyMigrated(base, preInventory, targetRoot)) {
    assertCacheDirectory("targetRoot", targetRoot, uid);
    return alreadyResult(base, targetRoot, now().toISOString());
  }
  const inputs = resolveMigrationInputs(options);
  const layout = inputs.layout;
  const inventory = loadServerInventory(layout);
  if (inventory === null) {
    throw new Error(
      "Inventaris instalasi tidak ditemukan; migrasi hanya untuk instalasi eksisting",
    );
  }
  const plannedAt = now().toISOString();
  const plan = buildPlan({
    layout,
    inventory,
    sourceRoot: inputs.sourceRoot,
    targetRoot: inputs.targetRoot,
    nowIso: plannedAt,
  });
  assertHostIdle(layout);
  const identity: LockIdentity = {
    installationId: plan.installationId,
    owner: `migration:${plan.installationId}`,
    runKey: `maintenance:${plan.installationId}`,
    token: randomToken(24),
    planDigest: plan.digest,
  };
  const ttlMs = options.lockTtlMs ?? MAINTENANCE_TTL_MS;
  const lock = acquireMigrationLock(layout, identity, now, ttlMs);
  let stateWritten = false;
  let backup: { backupDir: string; manifest: BackupManifest } | null = null;
  let state: CacheRootMigrationState | null = null;
  const serviceOrderValue = serviceOrder(layout, options.services);
  const runner = options.runner ?? defaultRunner;
  let activeServices: string[] = [];
  const stoppedServices: string[] = [];
  let applyStarted = false;
  let successResult: CacheRootMigrationResult | null = null;
  try {
    assertHostIdle(layout, identity);
    const lockedPlan = buildPlan({
      layout,
      inventory: loadServerInventory(layout),
      sourceRoot: plan.sourceRoot,
      targetRoot: plan.targetRoot,
      nowIso: plannedAt,
    });
    if (lockedPlan.digest !== plan.digest) {
      throw new Error("Konfigurasi atau inventaris berubah saat pengambilan lock; ulangi migrasi");
    }
    await assertAiUnitsUseCacheRoot(runner);
    activeServices = await activeServicesInOrder(runner, serviceOrderValue.stop);
    backup = createBackup(layout, lockedPlan, now);
    const startedAt = now().toISOString();
    state = {
      schemaVersion: 1,
      status: "migrating",
      phase: "prepared",
      installationId: plan.installationId,
      sourceRoot: plan.sourceRoot,
      targetRoot: plan.targetRoot,
      planDigest: plan.digest,
      backupDir: backup.backupDir,
      token: identity.token,
      owner: identity.owner,
      runKey: identity.runKey,
      startedAt,
      updatedAt: startedAt,
      activeServices: [...activeServices],
    };
    validateBackup(layout, backup.backupDir, state);
    saveMigrationState(layout, state);
    stateWritten = true;
    appendJournalBestEffort(layout, plan.installationId, {
      kind: "migrate-cache-root",
      target: plan.targetRoot,
      phase: "intent",
      message: `migrasi cache root ${plan.sourceRoot} ke ${plan.targetRoot}`,
      at: startedAt,
    });
    const activeSet = new Set(activeServices);
    await stopServices(
      runner,
      serviceOrderValue.stop.filter((service) => activeSet.has(service)),
      stoppedServices,
    );
    state = { ...state, phase: "applying", updatedAt: now().toISOString() };
    saveMigrationState(layout, state);
    await verifyTargetData(runner, plan.sourceRoot, plan.targetRoot);
    applyStarted = true;
    applyPlan(lockedPlan);
    assertActiveRoot(layout, plan.targetRoot);
    await reloadSystemd(runner);
    const servicesStarted = await startServices(
      runner,
      serviceOrderValue.start.filter((service) => activeSet.has(service)),
    );
    const completedAt = now().toISOString();
    state = {
      ...state,
      status: "migrated",
      phase: "complete",
      updatedAt: completedAt,
    };
    saveMigrationState(layout, state);
    appendJournalBestEffort(layout, plan.installationId, {
      kind: "migrate-cache-root",
      target: plan.targetRoot,
      phase: "result",
      status: "ok",
      changed: true,
      message: `cache root dimigrasikan ke ${plan.targetRoot}`,
      at: completedAt,
    });
    successResult = resultFromState(state, {
      changed: true,
      filesUpdated: lockedPlan.files.map((file) => file.target),
      servicesRestarted: servicesStarted,
    });
  } catch (error) {
    const original = errorMessage(error);
    if (!stateWritten || state === null || backup === null) {
      if (backup !== null && existsSync(backup.backupDir)) {
        rmSync(backup.backupDir, { recursive: true, force: true });
      }
      let releaseFailure: unknown = null;
      try {
        releaseMigrationLock(layout, lock);
      } catch (releaseError) {
        releaseFailure = releaseError;
      }
      if (releaseFailure !== null) {
        throw new Error(`${original}; gagal melepas lock migrasi: ${errorMessage(releaseFailure)}`);
      }
      throw error;
    }
    const backupDir = backup.backupDir;
    const failedAt = now().toISOString();
    const activeSet = new Set(state.activeServices ?? activeServices);
    const touchedServices = applyStarted || stoppedServices.length > 0;
    try {
      const validatedBackup = validateBackup(layout, backupDir, state);
      if (touchedServices) {
        await stopServices(
          runner,
          serviceOrderValue.stop.filter((service) => activeSet.has(service)),
        );
      }
      restoreBackup(validatedBackup);
      assertActiveRoot(layout, state.sourceRoot);
      if (touchedServices) {
        await reloadSystemd(runner);
        await startServices(
          runner,
          serviceOrderValue.start.filter((service) => activeSet.has(service)),
        );
      }
      const rolledBack: CacheRootMigrationState = {
        ...state,
        status: "rolled_back",
        phase: "rolled_back",
        updatedAt: failedAt,
        error: original,
      };
      saveMigrationState(layout, rolledBack);
      appendJournalBestEffort(layout, state.installationId, {
        kind: "migrate-cache-root",
        target: state.targetRoot,
        phase: "result",
        status: "failed",
        changed: true,
        message: "migrasi gagal dan telah di-rollback",
        error: original.slice(0, 200),
        at: failedAt,
      });
    } catch (rollbackError) {
      const rollbackMessage = errorMessage(rollbackError);
      try {
        const failedState: CacheRootMigrationState = {
          ...state,
          status: "rollback_failed",
          phase: "rollback_failed",
          updatedAt: now().toISOString(),
          error: `${original}; rollback: ${rollbackMessage}`.slice(0, 500),
        };
        saveMigrationState(layout, failedState);
      } catch {
        void 0;
      }
      appendJournalBestEffort(layout, state.installationId, {
        kind: "migrate-cache-root",
        target: state.targetRoot,
        phase: "result",
        status: "failed",
        changed: true,
        message: "migrasi dan rollback gagal; lock pemeliharaan dipertahankan",
        error: `${original}; rollback: ${rollbackMessage}`.slice(0, 200),
        at: now().toISOString(),
      });
      throw new Error(
        `Migrasi cache root gagal: ${original}; rollback gagal: ${rollbackMessage}; lock pemeliharaan dipertahankan untuk pemulihan`,
      );
    }
    try {
      releaseMigrationLock(layout, lock);
    } catch (releaseError) {
      throw new Error(
        `Migrasi cache root gagal dan telah di-rollback: ${original}; gagal melepas lock: ${errorMessage(releaseError)}`,
      );
    }
    throw new Error(`Migrasi cache root gagal dan telah di-rollback: ${original}`);
  }
  try {
    releaseMigrationLock(layout, lock);
  } catch (error) {
    throw new Error(`Migrasi cache root selesai tetapi gagal melepas lock: ${errorMessage(error)}`);
  }
  return successResult;
}

export async function rollbackCacheRootMigration(
  options: CacheRootMigrationBaseOptions,
): Promise<CacheRootMigrationResult> {
  const layout = baseLayout(options);
  const now = options.now ?? (() => new Date());
  const state = readMigrationState(layout);
  if (state === null) throw new Error("State migrasi root cache tidak ditemukan");
  if (state.status === "rolled_back") {
    return resultFromState(state, { changed: false, alreadyMigrated: false });
  }
  const backup = validateBackup(layout, state.backupDir, state);
  if (state.status === "migrated") {
    assertRollbackFresh(backup);
  }
  const identity = lockIdentityForState(state);
  const ttlMs = options.lockTtlMs ?? MAINTENANCE_TTL_MS;
  const serviceOrderValue = serviceOrder(layout, options.services);
  const runner = options.runner ?? defaultRunner;
  const existingLock = validateExistingRecoveryLock(layout, identity);
  if (existingLock.acquiredAt === null) {
    assertHostIdle(layout);
  }
  const hadExistingLock =
    existsSync(runLockFile(layout.state)) || existsSync(maintenanceMarkerFile(layout.state));
  const lock = adoptOrAcquireRecoveryLock(layout, state, now, ttlMs);
  let rollingBackState: CacheRootMigrationState | null = null;
  let stateModified = false;
  let rollbackResult: CacheRootMigrationResult | null = null;
  try {
    assertHostIdle(layout, identity);
    const activeServices =
      state.status === "rollback_failed" && state.activeServices !== undefined
        ? [...state.activeServices]
        : await activeServicesInOrder(runner, serviceOrderValue.stop);
    const activeSet = new Set(activeServices);
    rollingBackState = {
      ...state,
      status: "migrating",
      phase: "rolling_back",
      updatedAt: now().toISOString(),
      activeServices,
    };
    saveMigrationState(layout, rollingBackState);
    stateModified = true;
    await stopServices(
      runner,
      serviceOrderValue.stop.filter((service) => activeSet.has(service)),
    );
    restoreBackup(backup);
    assertActiveRoot(layout, rollingBackState.sourceRoot);
    await reloadSystemd(runner);
    const started = await startServices(
      runner,
      serviceOrderValue.start.filter((service) => activeSet.has(service)),
    );
    const rolledBack: CacheRootMigrationState = {
      schemaVersion: 1,
      status: "rolled_back",
      phase: "rolled_back",
      installationId: rollingBackState.installationId,
      sourceRoot: rollingBackState.sourceRoot,
      targetRoot: rollingBackState.targetRoot,
      planDigest: rollingBackState.planDigest,
      backupDir: rollingBackState.backupDir,
      token: rollingBackState.token,
      owner: rollingBackState.owner,
      runKey: rollingBackState.runKey,
      startedAt: rollingBackState.startedAt,
      updatedAt: now().toISOString(),
      activeServices,
    };
    saveMigrationState(layout, rolledBack);
    appendJournalBestEffort(layout, rollingBackState.installationId, {
      kind: "migrate-cache-root",
      target: rollingBackState.sourceRoot,
      phase: "result",
      status: "ok",
      changed: true,
      message: "cache root dikembalikan melalui rollback",
      at: rolledBack.updatedAt,
    });
    rollbackResult = resultFromState(rolledBack, {
      changed: true,
      filesUpdated: backup.manifest.files.map((entry) => entry.target),
      servicesRestarted: started,
    });
  } catch (error) {
    const message = errorMessage(error);
    if (!stateModified) {
      if (!hadExistingLock) {
        try {
          releaseMigrationLock(layout, lock);
        } catch {
          void 0;
        }
      }
      throw new Error(`Rollback migrasi cache root gagal: ${message}`);
    }
    const baseState = rollingBackState ?? state;
    try {
      const failedState: CacheRootMigrationState = {
        ...baseState,
        status: "rollback_failed",
        phase: "rollback_failed",
        updatedAt: now().toISOString(),
        error: message.slice(0, 500),
      };
      saveMigrationState(layout, failedState);
    } catch {
      void 0;
    }
    appendJournalBestEffort(layout, state.installationId, {
      kind: "migrate-cache-root",
      target: state.sourceRoot,
      phase: "result",
      status: "failed",
      changed: false,
      message: "rollback migrasi gagal; lock pemeliharaan dipertahankan",
      error: message.slice(0, 200),
      at: now().toISOString(),
    });
    throw new Error(
      `Rollback migrasi cache root gagal: ${message}; lock pemeliharaan dipertahankan untuk pemulihan`,
    );
  }
  try {
    releaseMigrationLock(layout, lock);
  } catch (error) {
    throw new Error(
      `Rollback migrasi cache root selesai tetapi gagal melepas lock: ${errorMessage(error)}`,
    );
  }
  return rollbackResult;
}

export function cacheRootMigrationStatus(
  options: CacheRootMigrationBaseOptions,
): CacheRootMigrationStatusResult {
  const layout = baseLayout(options);
  return {
    state: readMigrationState(layout),
    maintenance: readMaintenanceState(layout.state),
    lockPresent: existsSync(runLockFile(layout.state)),
    markerPresent: existsSync(maintenanceMarkerFile(layout.state)),
  };
}

function parseCliArgs(argv: readonly string[]): {
  command: "migrate" | "apply" | "plan" | "rollback" | "status";
  values: Record<string, string>;
} {
  const command = argv[0];
  if (
    command !== "migrate" &&
    command !== "apply" &&
    command !== "plan" &&
    command !== "rollback" &&
    command !== "status"
  ) {
    throw new Error("Perintah wajib migrate, apply, plan, rollback, atau status");
  }
  const values: Record<string, string> = {};
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (!arg.startsWith("--")) throw new Error(`Argumen tidak dikenal: ${arg}`);
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`Nilai --${key} wajib diisi`);
    values[key] = value;
    index += 1;
  }
  return { command, values };
}

function optionsFromCli(values: Record<string, string>): CacheRootMigrationOptions {
  const home = values["home"] ?? process.env["HOME"] ?? process.env["USERPROFILE"];
  if (!home) throw new Error("--home atau HOME wajib diisi");
  let uid: number | undefined;
  if (values["uid"] !== undefined) {
    const parsed = Number(values["uid"]);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error("--uid tidak valid");
    uid = parsed;
  }
  return {
    home,
    ...(uid !== undefined ? { uid } : {}),
    ...(values["runtime-dir"] !== undefined ? { xdgRuntimeDir: values["runtime-dir"] } : {}),
    ...(values["config-home"] !== undefined ? { xdgConfigHome: values["config-home"] } : {}),
    ...(values["source-root"] !== undefined ? { sourceRoot: values["source-root"] } : {}),
    ...(values["target-root"] !== undefined
      ? { targetRoot: values["target-root"] }
      : values["cache-root"] !== undefined
        ? { targetRoot: values["cache-root"] }
        : {}),
  };
}

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  const options = optionsFromCli(parsed.values);
  if (parsed.command === "status") {
    process.stdout.write(
      JSON.stringify({ ok: true, ...cacheRootMigrationStatus(options) }, null, 2) + "\n",
    );
    return;
  }
  if (parsed.command === "plan") {
    process.stdout.write(
      JSON.stringify({ ok: true, plan: planCacheRootMigration(options) }, null, 2) + "\n",
    );
    return;
  }
  if (parsed.command === "rollback") {
    process.stdout.write(
      JSON.stringify({ ok: true, result: await rollbackCacheRootMigration(options) }, null, 2) +
        "\n",
    );
    return;
  }
  process.stdout.write(
    JSON.stringify({ ok: true, result: await migrateCacheRoot(options) }, null, 2) + "\n",
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `[migrate-cache-root] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

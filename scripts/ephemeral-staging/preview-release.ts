import { execFile } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { PreviewQueueStore, previewQueueDatabaseFile } from "./preview-queue.ts";
import {
  atomicWriteJson,
  isRecord,
  isUnknownArray,
  pathInside,
  readJsonFile,
  safeJoin,
  sha256File,
} from "./util.ts";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SERVICE_PATTERN = /^[A-Za-z0-9@_.-]{1,120}$/;
const VERSION_PATTERN = /^[A-Za-z0-9._+-]{1,128}$/;

export interface PreviewReleaseServices {
  supervisor: string;
  edge: readonly string[];
  ingress: readonly string[];
}

export interface PreviewReleaseConfig {
  schemaVersion: 1;
  stateRoot: string;
  workRoot: string;
  backupRoot: string;
  releaseStateFile: string;
  allowedTargetRoots: readonly string[];
  services: PreviewReleaseServices;
  cleanupCommand: readonly string[] | null;
  schedulerProcessPattern: string;
}

export interface ReleaseManifestFile {
  source: string;
  target: string;
  sha256: string;
}

export interface ReleaseManifest {
  schemaVersion: 1;
  version: string;
  files: readonly ReleaseManifestFile[];
}

export interface ReleaseCommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type ReleaseCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<ReleaseCommandResult>;

export interface PreviewReleaseCoordinatorOptions {
  config: PreviewReleaseConfig;
  runner?: ReleaseCommandRunner | undefined;
  now?: (() => Date) | undefined;
  cleanup?: ((config: PreviewReleaseConfig) => Promise<void>) | undefined;
}

export interface PreviewReleaseState {
  schemaVersion: 1;
  status: "released" | "rolled_back";
  version: string;
  backupDir: string;
  previousVersion: string | null;
  updatedAt: string;
}

interface BackupEntry {
  target: string;
  existed: boolean;
  backupFile: string | null;
  sha256: string | null;
}

interface BackupManifest {
  schemaVersion: 1;
  version: string;
  previousVersion: string | null;
  createdAt: string;
  files: readonly BackupEntry[];
  queueFiles: readonly string[];
}

function fail(message: string): never {
  throw new Error(message);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib berupa string`);
  return value;
}

function requireAbsolute(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (!path.isAbsolute(text) || /[\0\r\n]/.test(text)) fail(`${label} wajib path absolut`);
  return path.normalize(text);
}

function requireService(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (!SERVICE_PATTERN.test(text)) fail(`${label} nama service systemd tidak valid`);
  return text;
}

function requireServiceList(value: unknown, label: string): string[] {
  if (!isUnknownArray(value)) fail(`${label} wajib berupa larik`);
  return value.map((entry) => requireService(entry, label));
}

export function validatePreviewReleaseConfig(input: unknown): PreviewReleaseConfig {
  if (!isRecord(input)) fail("Konfigurasi rilis preview wajib berupa objek");
  if (input["schemaVersion"] !== 1) fail("schemaVersion rilis preview wajib 1");
  const allowed = new Set([
    "schemaVersion",
    "stateRoot",
    "workRoot",
    "backupRoot",
    "releaseStateFile",
    "allowedTargetRoots",
    "services",
    "cleanupCommand",
    "schedulerProcessPattern",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail(`Konfigurasi rilis preview memuat field tidak dikenal: ${key}`);
  }
  const stateRoot = requireAbsolute(input["stateRoot"], "stateRoot");
  const workRoot = requireAbsolute(input["workRoot"], "workRoot");
  const backupRoot = requireAbsolute(input["backupRoot"], "backupRoot");
  const releaseStateFile = requireAbsolute(input["releaseStateFile"], "releaseStateFile");
  const rawRoots = input["allowedTargetRoots"];
  if (!isUnknownArray(rawRoots) || rawRoots.length === 0) {
    fail("allowedTargetRoots wajib berupa larik");
  }
  const allowedTargetRoots = rawRoots.map((entry) => requireAbsolute(entry, "allowedTargetRoots"));
  const servicesRaw = input["services"];
  if (!isRecord(servicesRaw)) fail("services rilis preview wajib berupa objek");
  const services = {
    supervisor: requireService(servicesRaw["supervisor"], "services.supervisor"),
    edge: requireServiceList(servicesRaw["edge"], "services.edge"),
    ingress: requireServiceList(servicesRaw["ingress"], "services.ingress"),
  };
  const cleanupRaw = input["cleanupCommand"];
  let cleanupCommand: string[] | null = null;
  if (cleanupRaw !== null && cleanupRaw !== undefined) {
    if (!isUnknownArray(cleanupRaw) || cleanupRaw.length === 0) {
      fail("cleanupCommand wajib larik perintah atau null");
    }
    cleanupCommand = cleanupRaw.map((entry) => requireString(entry, "cleanupCommand"));
    if (!path.isAbsolute(cleanupCommand[0] ?? "")) {
      fail("cleanupCommand[0] wajib executable path absolut");
    }
    if (cleanupCommand.some((entry) => /[\0\r\n]/.test(entry))) {
      fail("cleanupCommand memuat karakter tidak valid");
    }
  }
  const schedulerProcessPattern = requireString(
    input["schedulerProcessPattern"],
    "schedulerProcessPattern",
  );
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(schedulerProcessPattern)) {
    fail("schedulerProcessPattern tidak valid");
  }
  for (const [left, right] of [
    [stateRoot, workRoot],
    [stateRoot, backupRoot],
    [workRoot, backupRoot],
    [releaseStateFile, backupRoot],
  ] as const) {
    if (left === right) fail("Path state, work, backup, dan releaseState wajib terpisah");
  }
  return {
    schemaVersion: 1,
    stateRoot,
    workRoot,
    backupRoot,
    releaseStateFile,
    allowedTargetRoots,
    services,
    cleanupCommand,
    schedulerProcessPattern,
  };
}

export function loadPreviewReleaseConfig(file: string): PreviewReleaseConfig {
  const parsed: unknown = JSON.parse(
    readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, ""),
  );
  return validatePreviewReleaseConfig(parsed);
}

function validateTarget(config: PreviewReleaseConfig, target: string): void {
  if (!path.isAbsolute(target) || /[\0\r\n]/.test(target)) {
    fail(`Target rilis wajib path absolut: ${target}`);
  }
  if (!config.allowedTargetRoots.some((root) => pathInside(root, target))) {
    fail(`Target rilis di luar allowedTargetRoots: ${target}`);
  }
}

export function loadReleaseManifest(
  config: PreviewReleaseConfig,
  bundleDir: string,
): ReleaseManifest {
  const resolvedBundle = path.resolve(bundleDir);
  const file = safeJoin(resolvedBundle, "release-manifest.json");
  if (!existsSync(file)) fail("release-manifest.json tidak ditemukan di bundle");
  const parsed: unknown = readJsonFile(file);
  if (!isRecord(parsed)) fail("Manifest rilis tidak valid");
  if (parsed["schemaVersion"] !== 1) fail("schemaVersion manifest rilis wajib 1");
  const version = requireString(parsed["version"], "version");
  if (!VERSION_PATTERN.test(version)) fail("version manifest rilis tidak valid");
  const rawFiles = parsed["files"];
  if (!isUnknownArray(rawFiles) || rawFiles.length === 0) {
    fail("files manifest rilis wajib berisi minimal satu berkas");
  }
  const seen = new Set<string>();
  const files: ReleaseManifestFile[] = [];
  for (const entry of rawFiles) {
    if (!isRecord(entry)) fail("Entri file manifest rilis tidak valid");
    const source = requireString(entry["source"], "source");
    const target = requireAbsolute(entry["target"], "target");
    const sha256 = requireString(entry["sha256"], "sha256");
    if (!SHA256_PATTERN.test(sha256)) fail("sha256 manifest rilis tidak valid");
    if (path.isAbsolute(source) || /[\0\r\n]/.test(source)) {
      fail("source manifest rilis wajib relatif");
    }
    const sourcePath = safeJoin(resolvedBundle, source);
    if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
      fail(`Berkas bundle tidak ditemukan: ${source}`);
    }
    if (sha256File(sourcePath) !== sha256) {
      fail(`Digest berkas bundle tidak cocok: ${source}`);
    }
    validateTarget(config, target);
    if (seen.has(target)) fail(`Target rilis duplikat: ${target}`);
    seen.add(target);
    files.push({ source, target, sha256 });
  }
  return { schemaVersion: 1, version, files };
}

function readReleaseState(file: string): PreviewReleaseState | null {
  if (!existsSync(file)) return null;
  const raw: unknown = readJsonFile(file);
  if (
    !isRecord(raw) ||
    raw["schemaVersion"] !== 1 ||
    (raw["status"] !== "released" && raw["status"] !== "rolled_back") ||
    typeof raw["version"] !== "string" ||
    typeof raw["backupDir"] !== "string" ||
    (raw["previousVersion"] !== null && typeof raw["previousVersion"] !== "string") ||
    typeof raw["updatedAt"] !== "string"
  ) {
    fail("State rilis preview rusak");
  }
  return {
    schemaVersion: 1,
    status: raw["status"],
    version: raw["version"],
    backupDir: raw["backupDir"],
    previousVersion: raw["previousVersion"],
    updatedAt: raw["updatedAt"],
  };
}

function defaultRunner(): ReleaseCommandRunner {
  return (command, args) =>
    new Promise((resolve) => {
      execFile(
        command,
        [...args],
        { windowsHide: true, timeout: 120_000, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error === null) {
            resolve({ code: 0, stdout, stderr });
            return;
          }
          const code =
            typeof error.code === "number" && Number.isInteger(error.code) ? error.code : 1;
          resolve({ code, stdout, stderr });
        },
      );
    });
}

function copyAtomic(source: string, target: string): void {
  mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${String(process.pid)}-${String(Date.now())}-${Math.random().toString(16).slice(2)}`;
  try {
    copyFileSync(source, temporary);
    const mode = statSync(source).mode & 0o777;
    chmodSync(temporary, mode);
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export class PreviewReleaseCoordinator {
  private readonly config: PreviewReleaseConfig;
  private readonly runner: ReleaseCommandRunner;
  private readonly now: () => Date;
  private readonly cleanup: ((config: PreviewReleaseConfig) => Promise<void>) | undefined;

  constructor(options: PreviewReleaseCoordinatorOptions) {
    this.config = validatePreviewReleaseConfig(options.config);
    this.runner = options.runner ?? defaultRunner();
    this.now = options.now ?? (() => new Date());
    this.cleanup = options.cleanup;
  }

  private async runOk(command: string, args: readonly string[]): Promise<string> {
    const result = await this.runner(command, args);
    if (result.code !== 0) {
      fail(
        `Perintah gagal (${String(result.code)}): ${command} ${args.join(" ")}: ${result.stderr.trim().slice(0, 300)}`,
      );
    }
    return result.stdout;
  }

  private async stopServiceOrder(): Promise<void> {
    for (const service of this.config.services.ingress) {
      await this.runOk("systemctl", ["--user", "stop", service]);
    }
    for (const service of this.config.services.edge) {
      await this.runOk("systemctl", ["--user", "stop", service]);
    }
    await this.runOk("systemctl", ["--user", "stop", this.config.services.supervisor]);
  }

  private async startServiceOrder(): Promise<void> {
    await this.runOk("systemctl", ["--user", "start", this.config.services.supervisor]);
    await this.verifySingleScheduler();
    for (const service of this.config.services.edge) {
      await this.runOk("systemctl", ["--user", "start", service]);
    }
    for (const service of this.config.services.ingress) {
      await this.runOk("systemctl", ["--user", "start", service]);
    }
  }

  private async verifySingleScheduler(): Promise<void> {
    const result = await this.runner("pgrep", ["-f", this.config.schedulerProcessPattern]);
    if (result.code !== 0) {
      fail("Tidak ada scheduler preview yang berjalan");
    }
    const pids = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^[1-9][0-9]*$/.test(line));
    if (pids.length !== 1) {
      fail(`Wajib tepat satu scheduler preview, ditemukan ${String(pids.length)}`);
    }
  }

  private assertQueueIdle(): void {
    const queueFile = previewQueueDatabaseFile(this.config.stateRoot);
    if (!existsSync(queueFile)) return;
    const queue = new PreviewQueueStore({ stateRoot: this.config.stateRoot });
    try {
      if (queue.isSlotBlocked()) {
        fail(`Slot host diblokir: ${queue.slotBlockReason() ?? "tanpa alasan"}`);
      }
      if (queue.getActiveSession() !== null) {
        fail("Masih ada sesi aktif di slot host preview");
      }
      if (queue.waitingNightlyReservations().length > 0) {
        fail("Masih ada reservasi nightly yang menunggu slot");
      }
    } finally {
      queue.close();
    }
  }

  async assertHostIdle(): Promise<void> {
    await Promise.resolve();
    if (existsSync(path.join(this.config.stateRoot, "host.lock"))) {
      fail("Host lock masih ada; host tidak kosong");
    }
    if (existsSync(path.join(this.config.stateRoot, "host-quarantine.json"))) {
      fail("Host masih dikarantina");
    }
    this.assertQueueIdle();
    if (existsSync(this.config.workRoot)) {
      const entries = readdirSync(this.config.workRoot);
      if (entries.length > 0) fail(`WorkRoot preview tidak kosong: ${entries.join(", ")}`);
    }
  }

  private createBackup(
    version: string,
    previousVersion: string | null,
    files: readonly ReleaseManifestFile[],
  ): string {
    const stamp = this.now().toISOString().replace(/[:.]/g, "-");
    const backupDir = safeJoin(this.config.backupRoot, `release-${stamp}-${version}`);
    if (existsSync(backupDir)) fail(`Direktori backup sudah ada: ${backupDir}`);
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const entries: BackupEntry[] = [];
    let index = 0;
    for (const file of files) {
      if (existsSync(file.target)) {
        const backupFile = path.join(backupDir, `file-${String(index)}`);
        copyAtomic(file.target, backupFile);
        entries.push({
          target: file.target,
          existed: true,
          backupFile: path.basename(backupFile),
          sha256: sha256File(backupFile),
        });
      } else {
        entries.push({ target: file.target, existed: false, backupFile: null, sha256: null });
      }
      index += 1;
    }
    const queueFile = previewQueueDatabaseFile(this.config.stateRoot);
    const queueFiles: string[] = [];
    for (const candidate of [queueFile, `${queueFile}-wal`, `${queueFile}-shm`]) {
      if (!existsSync(candidate)) continue;
      const name = path.basename(candidate);
      copyAtomic(candidate, path.join(backupDir, `queue-${name}`));
      queueFiles.push(name);
    }
    const manifest: BackupManifest = {
      schemaVersion: 1,
      version,
      previousVersion,
      createdAt: this.now().toISOString(),
      files: entries,
      queueFiles,
    };
    atomicWriteJson(path.join(backupDir, "backup-manifest.json"), manifest, 0o600);
    return backupDir;
  }

  private installBundle(bundleDir: string, manifest: ReleaseManifest): void {
    for (const file of manifest.files) {
      const source = safeJoin(path.resolve(bundleDir), file.source);
      copyAtomic(source, file.target);
      if (sha256File(file.target) !== file.sha256) {
        fail(`Digest target setelah pemasangan tidak cocok: ${file.target}`);
      }
    }
  }

  private restoreBackup(backupDir: string): void {
    const raw: unknown = readJsonFile(path.join(backupDir, "backup-manifest.json"));
    if (
      !isRecord(raw) ||
      raw["schemaVersion"] !== 1 ||
      !isUnknownArray(raw["files"]) ||
      !isUnknownArray(raw["queueFiles"])
    ) {
      fail("Manifest backup rilis tidak valid");
    }
    for (const entry of raw["files"]) {
      if (!isRecord(entry) || typeof entry["target"] !== "string") {
        fail("Entri backup rilis tidak valid");
      }
      const target = entry["target"];
      if (entry["existed"] === true) {
        if (typeof entry["backupFile"] !== "string") fail("Berkas backup rilis hilang");
        const source = safeJoin(backupDir, entry["backupFile"]);
        if (!existsSync(source)) fail(`Berkas backup tidak ditemukan: ${source}`);
        if (typeof entry["sha256"] !== "string" || sha256File(source) !== entry["sha256"]) {
          fail(`Digest backup tidak cocok: ${target}`);
        }
        copyAtomic(source, target);
      } else {
        rmSync(target, { force: true });
      }
    }
    const queueFile = previewQueueDatabaseFile(this.config.stateRoot);
    const queueFiles = raw["queueFiles"].filter((name): name is string => typeof name === "string");
    for (const candidate of [queueFile, `${queueFile}-wal`, `${queueFile}-shm`]) {
      const name = path.basename(candidate);
      if (queueFiles.includes(name)) {
        copyAtomic(path.join(backupDir, `queue-${name}`), candidate);
      } else {
        rmSync(candidate, { force: true });
      }
    }
  }

  private async cleanupHost(backupDir: string): Promise<void> {
    if (this.cleanup !== undefined) {
      await this.cleanup(this.config);
    } else if (this.config.cleanupCommand !== null) {
      const [command, ...args] = this.config.cleanupCommand;
      if (!command) fail("cleanupCommand kosong");
      await this.runOk("/usr/bin/env", [
        `GEMASTIK_PREVIEW_STATE_ROOT=${this.config.stateRoot}`,
        `GEMASTIK_PREVIEW_WORK_ROOT=${this.config.workRoot}`,
        command,
        ...args,
      ]);
    }
    await this.assertHostIdle();
    if (!existsSync(backupDir)) fail("Backup rilis hilang sebelum pemulihan");
  }

  async release(bundleDir: string): Promise<PreviewReleaseState> {
    const manifest = loadReleaseManifest(this.config, bundleDir);
    const previous = readReleaseState(this.config.releaseStateFile);
    await this.assertHostIdle();
    await this.stopServiceOrder();
    let backupDir: string;
    try {
      backupDir = this.createBackup(manifest.version, previous?.version ?? null, manifest.files);
    } catch (error) {
      await this.startServiceOrder().catch(() => undefined);
      throw error;
    }
    try {
      this.installBundle(bundleDir, manifest);
      await this.startServiceOrder();
      await this.assertHostIdle();
      const state: PreviewReleaseState = {
        schemaVersion: 1,
        status: "released",
        version: manifest.version,
        backupDir,
        previousVersion: previous?.version ?? null,
        updatedAt: this.now().toISOString(),
      };
      atomicWriteJson(this.config.releaseStateFile, state, 0o600);
      return state;
    } catch (error) {
      try {
        await this.rollbackFromBackup(backupDir, manifest.version);
      } catch (rollbackError) {
        throw new Error(
          `Rilis gagal: ${error instanceof Error ? error.message : String(error)}; rollback gagal: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        );
      }
      throw new Error(
        `Rilis gagal dan telah di-rollback: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async rollbackFromBackup(
    backupDir: string,
    attemptedVersion: string,
  ): Promise<PreviewReleaseState> {
    await this.stopServiceOrder();
    await this.cleanupHost(backupDir);
    const manifestRaw: unknown = readJsonFile(path.join(backupDir, "backup-manifest.json"));
    const previousVersion =
      isRecord(manifestRaw) && typeof manifestRaw["previousVersion"] === "string"
        ? manifestRaw["previousVersion"]
        : null;
    this.restoreBackup(backupDir);
    await this.startServiceOrder();
    await this.assertHostIdle();
    const state: PreviewReleaseState = {
      schemaVersion: 1,
      status: "rolled_back",
      version: previousVersion ?? attemptedVersion,
      backupDir,
      previousVersion,
      updatedAt: this.now().toISOString(),
    };
    atomicWriteJson(this.config.releaseStateFile, state, 0o600);
    return state;
  }

  async rollback(): Promise<PreviewReleaseState> {
    const current = readReleaseState(this.config.releaseStateFile);
    if (!current) fail("State rilis preview tidak ditemukan; tidak ada backup untuk rollback");
    if (!existsSync(current.backupDir))
      fail(`Backup rollback tidak ditemukan: ${current.backupDir}`);
    await this.stopServiceOrder();
    try {
      await this.cleanupHost(current.backupDir);
    } catch (error) {
      throw new Error(
        `Rollback diblokir: ingress dan scheduler tetap berhenti sampai cleanup terverifikasi: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    try {
      return await this.rollbackRestoreOnly(current.backupDir, current.version);
    } catch (error) {
      throw new Error(
        `Rollback gagal saat memulihkan layanan: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async rollbackRestoreOnly(
    backupDir: string,
    attemptedVersion: string,
  ): Promise<PreviewReleaseState> {
    const manifestRaw: unknown = readJsonFile(path.join(backupDir, "backup-manifest.json"));
    const previousVersion =
      isRecord(manifestRaw) && typeof manifestRaw["previousVersion"] === "string"
        ? manifestRaw["previousVersion"]
        : null;
    this.restoreBackup(backupDir);
    await this.startServiceOrder();
    await this.assertHostIdle();
    const state: PreviewReleaseState = {
      schemaVersion: 1,
      status: "rolled_back",
      version: previousVersion ?? attemptedVersion,
      backupDir,
      previousVersion,
      updatedAt: this.now().toISOString(),
    };
    atomicWriteJson(this.config.releaseStateFile, state, 0o600);
    return state;
  }

  status(): PreviewReleaseState | null {
    return readReleaseState(this.config.releaseStateFile);
  }
}

function parseCliArgs(argv: readonly string[]): {
  command: "release" | "rollback" | "status";
  configFile: string;
  bundleDir: string | null;
} {
  const command = argv[0];
  if (command !== "release" && command !== "rollback" && command !== "status") {
    fail("Perintah wajib release, rollback, atau status");
  }
  let configFile: string | null = null;
  let bundleDir: string | null = null;
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--config") configFile = argv[++index] ?? null;
    else if (arg === "--bundle") bundleDir = argv[++index] ?? null;
    else fail(`Argumen tidak dikenal: ${String(arg)}`);
  }
  if (configFile === null || !path.isAbsolute(configFile)) {
    fail("--config wajib berupa path absolut");
  }
  if (command === "release" && (bundleDir === null || !path.isAbsolute(bundleDir))) {
    fail("--bundle wajib berupa path absolut untuk release");
  }
  return { command, configFile, bundleDir };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const coordinator = new PreviewReleaseCoordinator({
    config: loadPreviewReleaseConfig(args.configFile),
  });
  if (args.command === "status") {
    process.stdout.write(`${JSON.stringify({ ok: true, state: coordinator.status() }, null, 2)}\n`);
    return;
  }
  if (args.command === "rollback") {
    const state = await coordinator.rollback();
    process.stdout.write(`${JSON.stringify({ ok: true, state }, null, 2)}\n`);
    return;
  }
  if (args.bundleDir === null) fail("Bundle rilis wajib diisi");
  const state = await coordinator.release(args.bundleDir);
  process.stdout.write(`${JSON.stringify({ ok: true, state }, null, 2)}\n`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[preview-release] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

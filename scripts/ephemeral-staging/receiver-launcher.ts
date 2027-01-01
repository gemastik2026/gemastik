import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { createServer, isIP } from "node:net";
import type { Socket } from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { BrokerLauncherAdapter, BrokerLauncherLaunchInput } from "./broker-adapters.ts";
import { BrokerError } from "./broker-request.ts";
import {
  buildEgressGuestfwdCommand,
  loadPreviewEgressAllowlist,
  stopRegisteredEgressProxies,
} from "./preview-egress.ts";
import type { PreviewEgressAllowlist, PreviewEgressRule } from "./preview-egress.ts";
import { validateJitReceiverVmSpec } from "./isolation.ts";
import type { JitReceiverVmSpec, ReceiverVmHandle, ValidationResult } from "./isolation.ts";
import {
  atomicWriteJson,
  isRecord,
  isUnknownArray,
  isValidHostname,
  pathInside,
  readJsonFile,
  safeJoin,
  sleepSync,
} from "./util.ts";

const RUN_KEY_PATTERN = /^[1-9][0-9]*-[1-9][0-9]*$/;
const RUNNER_LABEL_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const VM_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_JIT_CONFIG_BYTES = 1024 * 1024;
const MAX_EXECUTABLE_BYTES = 512 * 1024 * 1024;
const MAX_GUEST_IMAGE_BYTES = 512 * 1024 * 1024 * 1024;
const MAX_LAUNCHER_STDERR_BYTES = 64 * 1024;
const PROCESS_START_TIMEOUT_MS = 10_000;
const QEMU_IMAGE_CREATE_TIMEOUT_MS = 30_000;
const RUN_KEY_DIR_MODE = 0o700;
const RUN_DIR_MODE = 0o700;
const METADATA_MODE = 0o600;
const HASH_BUFFER_BYTES = 1024 * 1024;
export const RECEIVER_JIT_PORT_NAME = "gemastik-jit";
export const RECEIVER_RESULT_PORT_NAME = "gemastik-result";
export const RECEIVER_JIT_LINE_SUFFIX = "\n";
export const RECEIVER_JIT_ACK_LINE = "ACK";
const MAX_JIT_ACK_BYTES = 64;
const GITHUB_META_URL = "https://api.github.com/meta";
const GITHUB_META_TIMEOUT_MS = 10_000;
const GITHUB_META_MAX_BYTES = 512 * 1024;
const GITHUB_META_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const BLOB_HOST_SUFFIX = ".blob.core.windows.net";

export interface ReceiverMetaFetchResult {
  ok: boolean;
  status: number;
  text: string;
}

export type ReceiverMetaFetcher = (input: {
  url: string;
  signal: AbortSignal;
  maxBytes: number;
}) => Promise<ReceiverMetaFetchResult>;

export interface ReceiverLauncherConfig {
  schemaVersion: 1;
  workRoot: string;
  guestImagePath: string;
  guestImageSha256: string;
  qemuSystemPath: string;
  qemuSystemSha256: string;
  qemuImgPath: string;
  qemuImgSha256: string;
  kvmDevicePath: string;
  egressAllowlistPath: string;
  egressMetaCachePath: string;
  resultRelaySocket: string;
  jitSocketRoot: string;
  cgroupRoot: string;
  memoryMaxBytes: number;
  pidsMax: number;
  cpuQuotaMicros: number;
  cpuPeriodMicros: number;
  memoryMiB: number;
  smp: number;
  jitDeliveryTimeoutMs: number;
  terminateTimeoutMs: number;
}

interface ReceiverLauncherProcess {
  readonly pid: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  onceSpawn(listener: () => void): void;
  onceError(listener: (error: Error) => void): void;
  onceExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  onStderr(listener: (text: string) => void): void;
  kill(signal?: NodeJS.Signals | number): boolean;
  unref(): void;
}

type ReceiverStdio = "ignore" | "pipe" | number;

interface ReceiverSpawnOptions {
  shell: false;
  detached: boolean;
  windowsHide: boolean;
  stdio: [ReceiverStdio, ReceiverStdio, ReceiverStdio];
  env: NodeJS.ProcessEnv;
}

type ReceiverLauncherSpawn = (
  command: string,
  args: readonly string[],
  options: ReceiverSpawnOptions,
) => ReceiverLauncherProcess;

interface ReceiverResourceControl {
  probe(config: ReceiverLauncherConfig): void;
  create(config: ReceiverLauncherConfig, vmName: string): string;
  attach(cgroupPath: string, pid: number): void;
  release(cgroupPath: string): void;
}

interface ReceiverJitChannel {
  socketPath: string;
  deliver(secret: string): Promise<void>;
  close(): Promise<void>;
}

type ReceiverJitChannelFactory = (options: {
  socketPath: string;
  timeoutMs: number;
}) => Promise<ReceiverJitChannel>;

export interface ReceiverLauncherDependencies {
  spawn?: ReceiverLauncherSpawn | undefined;
  verifyImage?: ((options: { imagePath: string; imageSha256: string }) => void) | undefined;
  verifyExecutable?:
    ((options: { path: string; sha256: string; label: string }) => void) | undefined;
  probeKvm?: ((devicePath: string) => void) | undefined;
  probeRelays?: ((config: ReceiverLauncherConfig) => void) | undefined;
  resourceControl?: ReceiverResourceControl | undefined;
  createJitChannel?: ReceiverJitChannelFactory | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  now?: (() => Date) | undefined;
  fetchGithubMeta?: ReceiverMetaFetcher | undefined;
}

interface ReceiverVmMetadata {
  schemaVersion: 1;
  vmName: string;
  vmId: string;
  runKey: string;
  nonce: string;
  runnerLabel: string;
  pid: number;
  startedAt: string;
  overlayPath: string;
  jitSocketPath: string;
  cgroupPath: string;
  guestImageSha256: string;
  qemuSystemSha256: string;
  qemuImgSha256: string;
}

interface RunningReceiver {
  metadata: ReceiverVmMetadata;
  child: ReceiverLauncherProcess | null;
}

interface LaunchCleanupContext {
  runDir: string | null;
  runDirCreated: boolean;
  child: ReceiverLauncherProcess | null;
  jitChannel: ReceiverJitChannel | null;
  cgroupPath: string | null;
  resourceControl: ReceiverResourceControl;
}

function fail(message: string): never {
  throw new BrokerError(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${label} wajib berupa objek`);
  return value;
}

function assertExactKeys(
  record: Record<string, unknown>,
  expectedKeys: readonly string[],
  label: string,
): void {
  const expected = new Set(expectedKeys);
  for (const key of Object.keys(record)) {
    if (!expected.has(key)) fail(`${label} memuat field tidak dikenal: ${key}`);
  }
  for (const key of expectedKeys) {
    if (!Object.hasOwn(record, key)) fail(`${label} wajib memuat field: ${key}`);
  }
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib berupa string`);
  return value;
}

function requirePositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail(`${label} wajib berupa bilangan bulat positif`);
  }
  return value;
}

function requireDigest(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (!SHA256_PATTERN.test(text)) {
    fail(`${label} wajib berupa digest SHA-256 64 karakter heksadesimal`);
  }
  return text;
}

function requireAbsolutePath(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (/[\0\r\n,]/.test(text) || !path.isAbsolute(text)) {
    fail(`${label} wajib berupa path absolut yang valid tanpa koma atau baris baru`);
  }
  return path.normalize(text);
}

const CONFIG_KEYS = [
  "schemaVersion",
  "workRoot",
  "guestImagePath",
  "guestImageSha256",
  "qemuSystemPath",
  "qemuSystemSha256",
  "qemuImgPath",
  "qemuImgSha256",
  "kvmDevicePath",
  "egressAllowlistPath",
  "egressMetaCachePath",
  "resultRelaySocket",
  "jitSocketRoot",
  "cgroupRoot",
  "memoryMaxBytes",
  "pidsMax",
  "cpuQuotaMicros",
  "cpuPeriodMicros",
  "memoryMiB",
  "smp",
  "jitDeliveryTimeoutMs",
  "terminateTimeoutMs",
] as const;

export function validateReceiverLauncherConfig(input: unknown): ReceiverLauncherConfig {
  const record = requireRecord(input, "Konfigurasi launcher penerima");
  assertExactKeys(record, CONFIG_KEYS, "Konfigurasi launcher penerima");
  if (record["schemaVersion"] !== 1) {
    fail("schemaVersion konfigurasi launcher penerima wajib 1");
  }
  const workRoot = requireAbsolutePath(record["workRoot"], "workRoot");
  const guestImagePath = requireAbsolutePath(record["guestImagePath"], "guestImagePath");
  const qemuSystemPath = requireAbsolutePath(record["qemuSystemPath"], "qemuSystemPath");
  const qemuImgPath = requireAbsolutePath(record["qemuImgPath"], "qemuImgPath");
  const kvmDevicePath = requireAbsolutePath(record["kvmDevicePath"], "kvmDevicePath");
  const egressAllowlistPath = requireAbsolutePath(
    record["egressAllowlistPath"],
    "egressAllowlistPath",
  );
  const egressMetaCachePath = requireAbsolutePath(
    record["egressMetaCachePath"],
    "egressMetaCachePath",
  );
  const resultRelaySocket = requireAbsolutePath(record["resultRelaySocket"], "resultRelaySocket");
  const jitSocketRoot = requireAbsolutePath(record["jitSocketRoot"], "jitSocketRoot");
  const cgroupRoot = requireAbsolutePath(record["cgroupRoot"], "cgroupRoot");
  if (pathInside(workRoot, guestImagePath)) {
    fail("Image guest tidak boleh berada di dalam workRoot");
  }
  if (qemuSystemPath === qemuImgPath) {
    fail("Executable QEMU dan qemu-img wajib berbeda");
  }
  const memoryMaxBytes = requirePositiveInteger(record["memoryMaxBytes"], "memoryMaxBytes");
  const memoryMiB = requirePositiveInteger(record["memoryMiB"], "memoryMiB");
  if (memoryMiB > Math.floor(memoryMaxBytes / (1024 * 1024))) {
    fail("memoryMiB melebihi batas memori kontrol resource");
  }
  const smp = requirePositiveInteger(record["smp"], "smp");
  if (smp > 64) fail("smp melebihi batas 64 vCPU");
  const jitDeliveryTimeoutMs = requirePositiveInteger(
    record["jitDeliveryTimeoutMs"],
    "jitDeliveryTimeoutMs",
  );
  if (jitDeliveryTimeoutMs > 300_000) fail("jitDeliveryTimeoutMs melebihi batas 5 menit");
  const terminateTimeoutMs = requirePositiveInteger(
    record["terminateTimeoutMs"],
    "terminateTimeoutMs",
  );
  if (terminateTimeoutMs > 60_000) fail("terminateTimeoutMs melebihi batas 60 detik");
  return {
    schemaVersion: 1,
    workRoot,
    guestImagePath,
    guestImageSha256: requireDigest(record["guestImageSha256"], "guestImageSha256"),
    qemuSystemPath,
    qemuSystemSha256: requireDigest(record["qemuSystemSha256"], "qemuSystemSha256"),
    qemuImgPath,
    qemuImgSha256: requireDigest(record["qemuImgSha256"], "qemuImgSha256"),
    kvmDevicePath,
    egressAllowlistPath,
    egressMetaCachePath,
    resultRelaySocket,
    jitSocketRoot,
    cgroupRoot,
    memoryMaxBytes,
    pidsMax: requirePositiveInteger(record["pidsMax"], "pidsMax"),
    cpuQuotaMicros: requirePositiveInteger(record["cpuQuotaMicros"], "cpuQuotaMicros"),
    cpuPeriodMicros: requirePositiveInteger(record["cpuPeriodMicros"], "cpuPeriodMicros"),
    memoryMiB,
    smp,
    jitDeliveryTimeoutMs,
    terminateTimeoutMs,
  };
}

function verifyPinnedFile(input: {
  path: string;
  sha256: string;
  label: string;
  kind: "executable" | "image";
  maxBytes: number;
}): { path: string; sha256: string; size: number } {
  const resolvedPath = requireAbsolutePath(input.path, input.label);
  const expected = requireDigest(input.sha256, `Digest ${input.label}`);
  let fd: number | undefined;
  try {
    const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
    try {
      fd = openSync(resolvedPath, constants.O_RDONLY | noFollow);
    } catch (error) {
      if (errorCode(error) === "ENOENT") fail(`${input.label} tidak tersedia`);
      if (errorCode(error) === "ELOOP") fail(`${input.label} tidak boleh berupa symlink`);
      fail(`${input.label} tidak dapat dibaca`);
    }
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail(`${input.label} harus berupa berkas reguler`);
    if (process.platform === "win32") {
      const linkStat = lstatSync(resolvedPath);
      if (linkStat.isSymbolicLink()) fail(`${input.label} tidak boleh berupa symlink`);
      if (!linkStat.isFile()) fail(`${input.label} harus berupa berkas reguler`);
    }
    if (process.platform !== "win32") {
      if (input.kind === "executable") {
        if ((stat.mode & 0o111) === 0) fail(`${input.label} tidak dapat dieksekusi`);
        if ((stat.mode & 0o022) !== 0) {
          fail(`${input.label} tidak boleh dapat ditulis grup atau pengguna lain`);
        }
      } else if ((stat.mode & 0o222) !== 0) {
        fail(`${input.label} wajib read-only`);
      }
    }
    if (stat.size <= 0 || stat.size > input.maxBytes) {
      fail(`Ukuran ${input.label} tidak valid`);
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(HASH_BUFFER_BYTES);
    for (;;) {
      const bytes = readSync(fd, buffer, 0, buffer.length, null);
      if (bytes <= 0) break;
      hash.update(buffer.subarray(0, bytes));
    }
    const actual = hash.digest("hex");
    const actualBuffer = Buffer.from(actual, "utf8");
    const expectedBuffer = Buffer.from(expected, "utf8");
    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      fail(`Digest ${input.label} tidak cocok dengan pin`);
    }
    return { path: resolvedPath, sha256: actual, size: stat.size };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function defaultVerifyImage(options: { imagePath: string; imageSha256: string }): void {
  verifyPinnedFile({
    path: options.imagePath,
    sha256: options.imageSha256,
    label: "Image guest",
    kind: "image",
    maxBytes: MAX_GUEST_IMAGE_BYTES,
  });
}

function defaultVerifyExecutable(options: { path: string; sha256: string; label: string }): void {
  verifyPinnedFile({
    path: options.path,
    sha256: options.sha256,
    label: options.label,
    kind: "executable",
    maxBytes: MAX_EXECUTABLE_BYTES,
  });
}

function defaultProbeKvm(devicePath: string): void {
  if (process.platform !== "linux") {
    fail("Probe KVM belum tersedia di platform ini");
  }
  const resolved = requireAbsolutePath(devicePath, "kvmDevicePath");
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let fd: number | undefined;
  try {
    try {
      fd = openSync(resolved, constants.O_RDWR | noFollow);
    } catch (error) {
      if (errorCode(error) === "ENOENT") fail("Perangkat KVM tidak tersedia");
      if (errorCode(error) === "ELOOP") fail("Perangkat KVM tidak boleh berupa symlink");
      fail("Probe KVM gagal: perangkat KVM tidak dapat dibuka");
    }
    const stat = fstatSync(fd);
    if (!stat.isCharacterDevice()) fail("Perangkat KVM bukan character device");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function verifyRelaySocket(socketPath: string, label: string): void {
  const resolved = requireAbsolutePath(socketPath, label);
  let stat: Stats;
  try {
    stat = lstatSync(resolved);
  } catch {
    fail(`${label} terisolasi belum tersedia`);
  }
  if (stat.isSymbolicLink()) fail(`${label} tidak boleh berupa symlink`);
  if (!stat.isSocket()) fail(`${label} harus berupa Unix socket`);
  if ((stat.mode & 0o002) !== 0) fail(`${label} tidak boleh dapat ditulis pengguna lain`);
  if (typeof process.getuid === "function") {
    const uid = process.getuid();
    if (stat.uid !== uid && stat.uid !== 0) {
      fail(`Pemilik ${label} tidak diizinkan`);
    }
  }
}

function defaultProbeRelays(config: ReceiverLauncherConfig): void {
  if (process.platform !== "linux") {
    fail("Relay egress/result terisolasi memerlukan Linux");
  }
  const allowlistPath = requireAbsolutePath(config.egressAllowlistPath, "egressAllowlistPath");
  let allowlistStat: Stats;
  try {
    allowlistStat = lstatSync(allowlistPath);
  } catch {
    fail("Relay egress allowlist tidak tersedia");
  }
  if (allowlistStat.isSymbolicLink() || !allowlistStat.isFile()) {
    fail("Relay egress allowlist harus berupa berkas reguler");
  }
  if ((allowlistStat.mode & 0o022) !== 0) {
    fail("Relay egress allowlist tidak boleh dapat ditulis grup atau pengguna lain");
  }
  try {
    loadPreviewEgressAllowlist(allowlistPath, { allowActionsWildcard: true });
  } catch (error) {
    fail(`Relay egress allowlist tidak valid: ${errorMessage(error)}`);
  }
  verifyRelaySocket(config.resultRelaySocket, "Relay hasil");
}

function defaultFetchGithubMeta(input: {
  url: string;
  signal: AbortSignal;
  maxBytes: number;
}): Promise<ReceiverMetaFetchResult> {
  return globalThis
    .fetch(input.url, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "gemastik-receiver-egress-meta",
      },
      signal: input.signal,
    })
    .then(async (response) => {
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > input.maxBytes) {
        throw new Error("Respons Meta GitHub melebihi batas ukuran");
      }
      return { ok: response.ok, status: response.status, text };
    });
}

export function extractGithubActionsBlobHosts(metaText: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(metaText);
  } catch {
    fail("Respons Meta GitHub bukan JSON valid");
  }
  if (!isRecord(parsed) || !isRecord(parsed["domains"])) {
    fail("Respons Meta GitHub tidak memuat domains");
  }
  const actions = parsed["domains"]["actions"];
  if (!isUnknownArray(actions)) fail("Respons Meta GitHub tidak memuat domains.actions");
  const hosts = new Set<string>();
  for (const raw of actions) {
    if (typeof raw !== "string") continue;
    const host = raw.toLowerCase();
    if (
      isIP(host) !== 0 ||
      !isValidHostname(host) ||
      host.includes("*") ||
      !host.endsWith(BLOB_HOST_SUFFIX) ||
      host.length <= BLOB_HOST_SUFFIX.length
    ) {
      continue;
    }
    hosts.add(host);
  }
  if (hosts.size === 0) fail("Daftar host Blob Actions GitHub kosong");
  if (hosts.size > 1024) fail("Daftar host Blob Actions GitHub terlalu banyak");
  return [...hosts].sort();
}

interface GithubMetaCache {
  schemaVersion: 1;
  fetchedAt: string;
  expiresAt: string;
  blobHosts: string[];
}

function readGithubMetaCache(file: string, now: Date): string[] | null {
  let raw: unknown;
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    if (stat.size <= 0 || stat.size > GITHUB_META_MAX_BYTES) return null;
    raw = readJsonFile(file);
  } catch {
    return null;
  }
  if (
    !isRecord(raw) ||
    raw["schemaVersion"] !== 1 ||
    typeof raw["fetchedAt"] !== "string" ||
    typeof raw["expiresAt"] !== "string" ||
    !isUnknownArray(raw["blobHosts"])
  ) {
    return null;
  }
  const fetchedMs = Date.parse(raw["fetchedAt"]);
  const expiresMs = Date.parse(raw["expiresAt"]);
  if (!Number.isFinite(fetchedMs) || !Number.isFinite(expiresMs)) return null;
  if (expiresMs <= now.getTime() || fetchedMs > now.getTime() + 5 * 60 * 1000) return null;
  const hosts: string[] = [];
  for (const entry of raw["blobHosts"]) {
    if (typeof entry !== "string") return null;
    const host = entry.toLowerCase();
    if (
      entry !== host ||
      isIP(host) !== 0 ||
      !isValidHostname(host) ||
      !host.endsWith(BLOB_HOST_SUFFIX) ||
      host.length <= BLOB_HOST_SUFFIX.length
    ) {
      return null;
    }
    hosts.push(host);
  }
  if (hosts.length === 0 || new Set(hosts).size !== hosts.length) return null;
  return hosts;
}

async function loadReceiverBlobHosts(options: {
  cachePath: string;
  now: Date;
  fetchGithubMeta: ReceiverMetaFetcher;
}): Promise<string[]> {
  const cached = readGithubMetaCache(options.cachePath, options.now);
  if (cached !== null) return cached;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, GITHUB_META_TIMEOUT_MS);
  let fetched: ReceiverMetaFetchResult;
  try {
    fetched = await options.fetchGithubMeta({
      url: GITHUB_META_URL,
      signal: controller.signal,
      maxBytes: GITHUB_META_MAX_BYTES,
    });
  } catch (error) {
    fail(`Pengambilan Meta GitHub gagal: ${errorMessage(error)}`);
  } finally {
    clearTimeout(timer);
  }
  if (!fetched.ok) fail(`Pengambilan Meta GitHub gagal: HTTP ${String(fetched.status)}`);
  if (Buffer.byteLength(fetched.text, "utf8") > GITHUB_META_MAX_BYTES) {
    fail("Respons Meta GitHub melebihi batas ukuran");
  }
  const blobHosts = extractGithubActionsBlobHosts(fetched.text);
  const cachePath = requireAbsolutePath(options.cachePath, "egressMetaCachePath");
  try {
    mkdirSync(path.dirname(cachePath), { recursive: true, mode: 0o700 });
    const cache: GithubMetaCache = {
      schemaVersion: 1,
      fetchedAt: options.now.toISOString(),
      expiresAt: new Date(options.now.getTime() + GITHUB_META_CACHE_TTL_MS).toISOString(),
      blobHosts,
    };
    atomicWriteJson(cachePath, cache, 0o600);
  } catch (error) {
    fail(`Cache Meta GitHub gagal ditulis: ${errorMessage(error)}`);
  }
  return blobHosts;
}

function receiverEgressAllowlistSnapshot(options: {
  base: PreviewEgressAllowlist;
  blobHosts: string[];
}): PreviewEgressAllowlist {
  const seen = new Set<string>();
  const allow: PreviewEgressRule[] = [];
  for (const rule of options.base.allow) {
    const key = `${rule.host}:${String(rule.port)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    allow.push({ host: rule.host, port: rule.port });
  }
  for (const host of options.blobHosts) {
    const key = `${host}:443`;
    if (seen.has(key)) continue;
    seen.add(key);
    allow.push({ host, port: 443 });
  }
  return { schemaVersion: 1, allow };
}

function createCgroupV2ResourceControl(): ReceiverResourceControl {
  const requiredControllers = ["cpu", "memory", "pids"] as const;
  const readControllers = (file: string): string[] => {
    const text = readFileSync(file, "utf8");
    return text
      .trim()
      .split(/\s+/)
      .filter((entry) => entry.length > 0);
  };
  return {
    probe(config) {
      if (process.platform !== "linux") {
        fail("Kontrol resource cgroup v2 belum tersedia di platform ini");
      }
      let stat: Stats;
      try {
        stat = lstatSync(config.cgroupRoot);
      } catch {
        fail("Kontrol resource cgroup v2 belum tersedia");
      }
      if (stat.isSymbolicLink()) fail("Root cgroup tidak boleh berupa symlink");
      if (!stat.isDirectory()) fail("Root cgroup harus berupa direktori");
      let controllers: string[];
      try {
        controllers = readControllers(path.join(config.cgroupRoot, "cgroup.controllers"));
      } catch {
        fail("Kontrol resource cgroup v2 belum tersedia");
      }
      for (const controller of requiredControllers) {
        if (!controllers.includes(controller)) {
          fail(`Kontrol resource cgroup v2 tidak menyediakan controller ${controller}`);
        }
      }
      try {
        accessSync(config.cgroupRoot, constants.W_OK | constants.X_OK);
      } catch {
        fail("Kontrol resource cgroup v2 tidak dapat ditulis");
      }
    },
    create(config, vmName) {
      let cgroupPath: string;
      try {
        cgroupPath = safeJoin(config.cgroupRoot, vmName);
      } catch (error) {
        fail(`Path grup kontrol tidak valid: ${errorMessage(error)}`);
      }
      const subtreeControlPath = path.join(config.cgroupRoot, "cgroup.subtree_control");
      try {
        let enabled: string[] = [];
        try {
          enabled = readControllers(subtreeControlPath);
        } catch {
          enabled = [];
        }
        const missing = requiredControllers.filter((entry) => !enabled.includes(entry));
        if (missing.length > 0) {
          writeFileSync(
            subtreeControlPath,
            `${missing.map((entry) => `+${entry}`).join(" ")}\n`,
            "utf8",
          );
        }
      } catch (error) {
        fail(`Gagal mengaktifkan controller cgroup v2: ${errorMessage(error)}`);
      }
      if (existsSync(cgroupPath)) fail("Grup kontrol resource VM sudah ada");
      try {
        mkdirSync(cgroupPath, { mode: 0o755 });
      } catch (error) {
        fail(`Gagal membuat grup kontrol resource VM: ${errorMessage(error)}`);
      }
      try {
        writeFileSync(path.join(cgroupPath, "memory.max"), `${String(config.memoryMaxBytes)}\n`);
        writeFileSync(path.join(cgroupPath, "pids.max"), `${String(config.pidsMax)}\n`);
        writeFileSync(
          path.join(cgroupPath, "cpu.max"),
          `${String(config.cpuQuotaMicros)} ${String(config.cpuPeriodMicros)}\n`,
        );
      } catch (error) {
        try {
          rmdirSync(cgroupPath);
        } catch {
          void 0;
        }
        fail(`Gagal menetapkan batas resource VM: ${errorMessage(error)}`);
      }
      return cgroupPath;
    },
    attach(cgroupPath, pid) {
      try {
        writeFileSync(path.join(cgroupPath, "cgroup.procs"), `${String(pid)}\n`);
      } catch (error) {
        fail(`Gagal melampirkan QEMU ke grup kontrol resource: ${errorMessage(error)}`);
      }
    },
    release(cgroupPath) {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          rmdirSync(cgroupPath);
          return;
        } catch (error) {
          if (errorCode(error) === "ENOENT") return;
          if (attempt === 9) {
            fail(`Gagal melepas grup kontrol resource: ${errorMessage(error)}`);
          }
          sleepSync(20);
        }
      }
    },
  };
}

export function createUnixJitChannel(options: {
  socketPath: string;
  timeoutMs: number;
}): Promise<ReceiverJitChannel> {
  if (process.platform === "win32") {
    return Promise.reject(new BrokerError("Kanal JIT Unix tidak tersedia di platform ini"));
  }
  if (Buffer.byteLength(options.socketPath, "utf8") > 100) {
    return Promise.reject(new BrokerError("Path kanal JIT terlalu panjang untuk Unix socket"));
  }
  return new Promise<ReceiverJitChannel>((resolveChannel, rejectChannel) => {
    let server: ReturnType<typeof createServer> | null = null;
    let connection: Socket | null = null;
    let waiting: {
      resolve: (socket: Socket) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    } | null = null;
    let closed = false;
    const unlinkSocket = (): void => {
      try {
        const stat = lstatSync(options.socketPath);
        if (stat.isSocket()) rmSync(options.socketPath, { force: true });
      } catch {
        void 0;
      }
    };
    const rejectWaiting = (message: string): void => {
      if (!waiting) return;
      const current = waiting;
      waiting = null;
      clearTimeout(current.timer);
      current.reject(new BrokerError(message));
    };
    const instance = createServer();
    instance.on("connection", (socket) => {
      if (closed || connection) {
        socket.destroy();
        return;
      }
      connection = socket;
      socket.on("error", () => {
        if (waiting) rejectWaiting("Kanal JIT gagal");
      });
      if (waiting) {
        const current = waiting;
        waiting = null;
        clearTimeout(current.timer);
        current.resolve(socket);
      }
    });
    instance.once("error", (error) => {
      if (server === null) {
        rejectChannel(new BrokerError(`Kanal JIT gagal disiapkan: ${error.message}`));
        unlinkSocket();
        return;
      }
      rejectWaiting("Kanal JIT gagal");
    });
    const channel: ReceiverJitChannel = {
      socketPath: options.socketPath,
      deliver(secret: string): Promise<void> {
        return new Promise<void>((resolveDelivery, rejectDelivery) => {
          if (closed) {
            rejectDelivery(new BrokerError("Kanal JIT sudah ditutup"));
            return;
          }
          if (!secret || /[\r\n]/.test(secret)) {
            rejectDelivery(new BrokerError("Konfigurasi JIT tidak valid untuk kanal"));
            return;
          }
          let settled = false;
          let ackTimer: ReturnType<typeof setTimeout> | null = null;
          let activeSocket: Socket | null = null;
          let ackBytes = Buffer.alloc(0);
          function cleanup(): void {
            if (ackTimer !== null) {
              clearTimeout(ackTimer);
              ackTimer = null;
            }
            if (activeSocket === null) return;
            activeSocket.off("data", onData);
            activeSocket.off("error", onError);
            activeSocket.off("close", onClose);
          }
          function settleError(message: string): void {
            if (settled) return;
            settled = true;
            cleanup();
            rejectDelivery(new BrokerError(message));
          }
          function onError(): void {
            settleError("Pengiriman konfigurasi JIT gagal");
          }
          function onClose(): void {
            settleError("Kanal JIT tertutup sebelum ACK diterima");
          }
          function onData(chunk: Buffer): void {
            if (settled) return;
            if (!activeSocket || activeSocket !== connection) {
              settleError("Kanal JIT berubah saat menunggu ACK");
              return;
            }
            ackBytes = Buffer.concat([ackBytes, chunk]);
            if (ackBytes.length > MAX_JIT_ACK_BYTES) {
              settleError("Balasan ACK kanal JIT tidak valid");
              return;
            }
            const newline = ackBytes.indexOf(0x0a);
            if (newline < 0) return;
            if (newline !== ackBytes.length - 1) {
              settleError("Balasan ACK kanal JIT tidak valid");
              return;
            }
            const line = ackBytes.subarray(0, newline).toString("utf8").replace(/\r$/, "");
            if (line !== RECEIVER_JIT_ACK_LINE) {
              settleError("Balasan ACK kanal JIT tidak valid");
              return;
            }
            settled = true;
            cleanup();
            resolveDelivery();
          }
          const send = (socket: Socket): void => {
            if (settled) return;
            activeSocket = socket;
            socket.on("data", onData);
            socket.once("error", onError);
            socket.once("close", onClose);
            ackTimer = setTimeout(() => {
              settleError("Waktu tunggu ACK kanal JIT habis");
            }, options.timeoutMs);
            const payload = Buffer.from(`${secret}${RECEIVER_JIT_LINE_SUFFIX}`, "utf8");
            socket.write(payload, (writeError?: Error | null) => {
              if (writeError) settleError("Pengiriman konfigurasi JIT gagal");
            });
          };
          if (connection) {
            send(connection);
            return;
          }
          const timer = setTimeout(() => {
            if (!waiting) return;
            waiting = null;
            rejectDelivery(new BrokerError("Waktu tunggu koneksi kanal JIT habis"));
          }, options.timeoutMs);
          waiting = { resolve: send, reject: rejectDelivery, timer };
        });
      },
      close(): Promise<void> {
        closed = true;
        rejectWaiting("Kanal JIT ditutup");
        if (connection) {
          connection.destroy();
          connection = null;
        }
        if (server === null) {
          unlinkSocket();
          return Promise.resolve();
        }
        const current = server;
        server = null;
        return new Promise<void>((resolveClose) => {
          current.close(() => {
            unlinkSocket();
            resolveClose();
          });
        });
      },
    };
    instance.listen({ path: options.socketPath, exclusive: true }, () => {
      try {
        chmodSync(options.socketPath, 0o600);
      } catch {
        instance.close();
        unlinkSocket();
        rejectChannel(new BrokerError("Izin kanal JIT gagal ditetapkan"));
        return;
      }
      server = instance;
      resolveChannel(channel);
    });
  });
}

function wrapChildProcess(child: ChildProcess): ReceiverLauncherProcess {
  return {
    get pid() {
      return child.pid;
    },
    get exitCode() {
      return child.exitCode;
    },
    get signalCode() {
      return child.signalCode;
    },
    onceSpawn(listener) {
      child.once("spawn", listener);
    },
    onceError(listener) {
      child.once("error", listener);
    },
    onceExit(listener) {
      child.once("exit", (code, signal) => {
        listener(code, signal);
      });
    },
    onStderr(listener) {
      if (!child.stderr) return;
      child.stderr.on("data", (chunk: Buffer | string) => {
        listener(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk);
      });
    },
    kill(signal) {
      return child.kill(signal);
    },
    unref() {
      child.unref();
    },
  };
}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: ReceiverSpawnOptions,
): ReceiverLauncherProcess {
  const child = spawn(command, [...args], {
    shell: false,
    detached: options.detached,
    windowsHide: options.windowsHide,
    stdio: [options.stdio[0], options.stdio[1], options.stdio[2]],
    env: options.env,
  });
  return wrapChildProcess(child);
}

function buildPinnedEnvironment(sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const pathValue = sourceEnv["PATH"];
  if (typeof pathValue === "string" && pathValue.length > 0) env["PATH"] = pathValue;
  const systemRoot = sourceEnv["SystemRoot"];
  if (typeof systemRoot === "string" && systemRoot.length > 0) env["SystemRoot"] = systemRoot;
  return env;
}

function receiverEgressProxyCommand(logPath: string): string {
  const script = fileURLToPath(new URL("./preview-egress.ts", import.meta.url));
  return buildEgressGuestfwdCommand({
    nodePath: process.execPath,
    scriptPath: script,
    logPath,
  });
}

function redactSecret(text: string, secret: string): string {
  if (!text || !secret) return text;
  return text.split(secret).join("[REDACTED]");
}

function validateLauncherInput(input: BrokerLauncherLaunchInput): string {
  if (typeof input.runKey !== "string" || !RUN_KEY_PATTERN.test(input.runKey)) {
    fail("runKey launcher tidak valid");
  }
  if (
    typeof input.runnerId !== "number" ||
    !Number.isSafeInteger(input.runnerId) ||
    input.runnerId <= 0
  ) {
    fail("runnerId launcher tidak valid");
  }
  if (typeof input.runnerLabel !== "string" || !RUNNER_LABEL_PATTERN.test(input.runnerLabel)) {
    fail("runnerLabel launcher tidak valid");
  }
  const specResult = validateJitReceiverVmSpec(input.spec);
  if (!specResult.ok) fail(specResult.errors.join("; "));
  if (input.spec.runKey !== input.runKey || input.spec.runnerLabel !== input.runnerLabel) {
    fail("Spesifikasi VM penerima tidak cocok dengan identitas launcher");
  }
  if (typeof input.jitConfig !== "string" || input.jitConfig.length === 0) {
    fail("Konfigurasi JIT tidak valid");
  }
  if (Buffer.byteLength(input.jitConfig, "utf8") > MAX_JIT_CONFIG_BYTES) {
    fail("Konfigurasi JIT melebihi batas ukuran");
  }
  if (!/^[\x21-\x7e]+$/.test(input.jitConfig)) {
    fail("Konfigurasi JIT tidak valid");
  }
  return input.jitConfig;
}

function deterministicMac(runKey: string, nonce: string): string {
  const digest = createHash("sha256").update(`gemastik-receiver-${runKey}-${nonce}`).digest();
  const bytes = digest.subarray(0, 6);
  const first = ((bytes[0] ?? 0) & 0xfc) | 0x02;
  const parts = [first, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0, bytes[4] ?? 0, bytes[5] ?? 0];
  return parts.map((byte) => byte.toString(16).padStart(2, "0")).join(":");
}

export function buildReceiverQemuArgs(options: {
  config: ReceiverLauncherConfig;
  spec: JitReceiverVmSpec;
  overlayPath: string;
  jitSocketPath: string;
}): string[] {
  const overlayPath = requireAbsolutePath(options.overlayPath, "overlayPath");
  const jitSocketPath = requireAbsolutePath(options.jitSocketPath, "jitSocketPath");
  const consoleLogPath = requireAbsolutePath(
    path.join(path.dirname(overlayPath), "console.log"),
    "consoleLogPath",
  );
  const egressLogPath = requireAbsolutePath(
    path.join(path.dirname(overlayPath), "egress-proxy.log"),
    "egressLogPath",
  );
  if (!VM_NAME_PATTERN.test(options.spec.vmName)) fail("vmName VM penerima tidak valid");
  return [
    "-machine",
    "q35",
    "-accel",
    "kvm",
    "-cpu",
    "host",
    "-smp",
    String(options.config.smp),
    "-m",
    String(options.config.memoryMiB),
    "-no-reboot",
    "-nodefaults",
    "-display",
    "none",
    "-monitor",
    "none",
    "-serial",
    `file:${consoleLogPath}`,
    "-name",
    `guest=${options.spec.vmName}`,
    "-drive",
    `file=${overlayPath},format=qcow2,if=virtio,media=disk,readonly=off`,
    "-netdev",
    `user,id=egress,net=10.77.0.0/24,host=10.77.0.1,restrict=on,ipv4=on,ipv6=off,guestfwd=tcp:10.77.0.100:3128-cmd:${receiverEgressProxyCommand(egressLogPath)}`,
    "-device",
    `virtio-net-pci,netdev=egress,mac=${deterministicMac(options.spec.runKey, options.spec.nonce)}`,
    "-device",
    "virtio-serial-pci,id=virtio-serial0",
    "-chardev",
    `socket,id=jit,path=${jitSocketPath},server=off`,
    "-device",
    `virtserialport,bus=virtio-serial0.0,chardev=jit,name=${RECEIVER_JIT_PORT_NAME}`,
    "-chardev",
    `socket,id=result,path=${options.config.resultRelaySocket},server=off`,
    "-device",
    `virtserialport,bus=virtio-serial0.0,chardev=result,name=${RECEIVER_RESULT_PORT_NAME}`,
  ];
}

function buildObservedReceiver(
  spec: JitReceiverVmSpec,
  config: ReceiverLauncherConfig,
): Record<string, unknown> {
  return {
    schemaVersion: spec.schemaVersion,
    kind: spec.kind,
    runId: spec.runId,
    runAttempt: spec.runAttempt,
    runKey: spec.runKey,
    vmName: spec.vmName,
    runnerLabel: spec.runnerLabel,
    nonce: spec.nonce,
    disposable: spec.disposable,
    gpuDevices: [...spec.gpuDevices],
    gpuPassthrough: spec.gpuPassthrough,
    hostMounts: [...spec.hostMounts],
    cacheMounts: [...spec.cacheMounts],
    appCredentials: [...spec.appCredentials],
    dockerSocket: spec.dockerSocket,
    privileged: spec.privileged,
    network: {
      ...spec.network,
      allowedEgress: [...spec.network.allowedEgress],
    },
    controlChannel: { ...spec.controlChannel },
    runtime: {
      backend: "qemu-kvm",
      accelerator: "kvm",
      imageSha256: config.guestImageSha256,
      qemuSystemSha256: config.qemuSystemSha256,
      qemuImgSha256: config.qemuImgSha256,
      overlay: "ephemeral-qcow2",
      egress: "unix-stream-isolated-relay",
      result: "unix-virtio-serial-relay",
      resourceControl: "cgroup-v2",
    },
  };
}

function ensureWorkRoot(workRoot: string): void {
  let stat: Stats;
  try {
    stat = lstatSync(workRoot);
  } catch {
    fail("workRoot launcher penerima belum tersedia");
  }
  if (stat.isSymbolicLink()) fail("workRoot launcher penerima tidak boleh berupa symlink");
  if (!stat.isDirectory()) fail("workRoot launcher penerima harus berupa direktori");
  try {
    accessSync(workRoot, constants.W_OK | constants.X_OK);
  } catch {
    fail("workRoot launcher penerima tidak dapat ditulis");
  }
}

function waitForProcessSpawn(
  child: ReceiverLauncherProcess,
  timeoutMs: number,
  label: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new BrokerError(`${label} tidak merespons saat dijalankan`));
    }, timeoutMs);
    child.onceSpawn(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    });
    child.onceError((error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new BrokerError(`${label} gagal dijalankan: ${error.message}`));
    });
  });
}

function waitForProcessExit(
  child: ReceiverLauncherProcess,
  timeoutMs: number,
  label: string,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {
        void 0;
      }
      reject(new BrokerError(`${label} melebihi batas waktu`));
    }, timeoutMs);
    child.onceError((error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new BrokerError(`${label} gagal dijalankan: ${error.message}`));
    });
    child.onceExit((code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function createEphemeralOverlay(options: {
  config: ReceiverLauncherConfig;
  overlayPath: string;
  spawn: ReceiverLauncherSpawn;
  env: NodeJS.ProcessEnv;
}): Promise<void> {
  const args = [
    "create",
    "-f",
    "qcow2",
    "-b",
    options.config.guestImagePath,
    "-F",
    "qcow2",
    options.overlayPath,
  ];
  let child: ReceiverLauncherProcess;
  try {
    child = options.spawn(options.config.qemuImgPath, args, {
      shell: false,
      detached: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      env: options.env,
    });
  } catch (error) {
    fail(`qemu-img gagal dijalankan: ${errorMessage(error)}`);
  }
  let stderr = "";
  child.onStderr((text) => {
    if (Buffer.byteLength(stderr, "utf8") >= MAX_LAUNCHER_STDERR_BYTES) return;
    stderr += text;
    if (Buffer.byteLength(stderr, "utf8") > MAX_LAUNCHER_STDERR_BYTES) {
      stderr = Buffer.from(stderr, "utf8").subarray(0, MAX_LAUNCHER_STDERR_BYTES).toString("utf8");
    }
  });
  const exit = await waitForProcessExit(child, QEMU_IMAGE_CREATE_TIMEOUT_MS, "qemu-img");
  if (exit.signal) fail(`qemu-img dihentikan oleh sinyal ${exit.signal}`);
  if (exit.code !== 0) {
    const detail = stderr.trim().slice(0, 2048);
    fail(
      detail
        ? `qemu-img gagal (kode ${String(exit.code)}): ${detail}`
        : `qemu-img gagal (kode ${String(exit.code)})`,
    );
  }
  let stat: Stats;
  try {
    stat = lstatSync(options.overlayPath);
  } catch {
    fail("Overlay ephemeral gagal dibuat oleh qemu-img");
  }
  if (stat.isSymbolicLink()) fail("Overlay ephemeral tidak boleh berupa symlink");
  if (!stat.isFile()) fail("Overlay ephemeral harus berupa berkas reguler");
  if (stat.size <= 0) fail("Overlay ephemeral kosong");
}

function isExited(child: ReceiverLauncherProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForExitEvent(child: ReceiverLauncherProcess, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (isExited(child)) {
      resolve(true);
      return;
    }
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish(false);
    }, timeoutMs);
    child.onceExit(() => {
      finish(true);
    });
    if (isExited(child)) finish(true);
  });
}

async function terminateChildProcess(
  child: ReceiverLauncherProcess,
  timeoutMs: number,
): Promise<{ ok: boolean; error: string | null }> {
  if (isExited(child)) return { ok: true, error: null };
  let waitPromise = waitForExitEvent(child, timeoutMs);
  try {
    child.kill("SIGTERM");
  } catch {
    void 0;
  }
  if (await waitPromise) return { ok: true, error: null };
  waitPromise = waitForExitEvent(child, timeoutMs);
  try {
    child.kill("SIGKILL");
  } catch {
    void 0;
  }
  if (await waitPromise) return { ok: true, error: null };
  if (isExited(child)) return { ok: true, error: null };
  return {
    ok: false,
    error: `QEMU PID ${String(child.pid ?? "tidak diketahui")} tidak berhenti`,
  };
}

async function deliverJitWithProcessGuard(options: {
  child: ReceiverLauncherProcess;
  channel: ReceiverJitChannel;
  secret: string;
  timeoutMs: number;
}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error === null) resolve();
      else reject(new BrokerError(error));
    };
    const timer = setTimeout(() => {
      finish("Waktu tunggu pengiriman konfigurasi JIT habis");
    }, options.timeoutMs);
    options.child.onceExit((code, signal) => {
      finish(
        `QEMU berhenti sebelum konfigurasi JIT terkirim (kode ${String(code)}, sinyal ${String(signal)})`,
      );
    });
    options.child.onceError((error) => {
      finish(`QEMU gagal setelah dijalankan: ${error.message}`);
    });
    options.channel.deliver(options.secret).then(
      () => {
        finish(null);
      },
      (error: unknown) => {
        finish(errorMessage(error));
      },
    );
  });
}

function parseMetadata(input: unknown): ReceiverVmMetadata {
  if (!isRecord(input)) fail("Metadata VM penerima tidak valid");
  assertExactKeys(
    input,
    [
      "schemaVersion",
      "vmName",
      "vmId",
      "runKey",
      "nonce",
      "runnerLabel",
      "pid",
      "startedAt",
      "overlayPath",
      "jitSocketPath",
      "cgroupPath",
      "guestImageSha256",
      "qemuSystemSha256",
      "qemuImgSha256",
    ],
    "Metadata VM penerima",
  );
  if (input["schemaVersion"] !== 1) fail("schemaVersion metadata VM penerima wajib 1");
  const startedAt = requireString(input["startedAt"], "startedAt");
  if (Number.isNaN(Date.parse(startedAt))) fail("startedAt metadata VM penerima tidak valid");
  return {
    schemaVersion: 1,
    vmName: requireString(input["vmName"], "vmName"),
    vmId: requireString(input["vmId"], "vmId"),
    runKey: requireString(input["runKey"], "runKey"),
    nonce: requireString(input["nonce"], "nonce"),
    runnerLabel: requireString(input["runnerLabel"], "runnerLabel"),
    pid: requirePositiveInteger(input["pid"], "pid"),
    startedAt,
    overlayPath: requireAbsolutePath(input["overlayPath"], "overlayPath"),
    jitSocketPath: requireAbsolutePath(input["jitSocketPath"], "jitSocketPath"),
    cgroupPath: requireAbsolutePath(input["cgroupPath"], "cgroupPath"),
    guestImageSha256: requireDigest(input["guestImageSha256"], "guestImageSha256"),
    qemuSystemSha256: requireDigest(input["qemuSystemSha256"], "qemuSystemSha256"),
    qemuImgSha256: requireDigest(input["qemuImgSha256"], "qemuImgSha256"),
  };
}

function validateHandle(handle: ReceiverVmHandle, runKey: string): ValidationResult {
  const errors: string[] = [];
  if (typeof runKey !== "string" || !RUN_KEY_PATTERN.test(runKey)) {
    errors.push("runKey pemusnahan VM tidak valid");
  }
  if (!isRecord(handle))
    return { ok: false, errors: [...errors, "Handle VM penerima tidak valid"] };
  const vmName = handle.vmName;
  const vmId = handle.vmId;
  const runnerLabel = handle.runnerLabel;
  const nonce = handle.nonce;
  if (typeof vmName !== "string" || !VM_NAME_PATTERN.test(vmName)) {
    errors.push("vmName handle VM penerima tidak valid");
  } else if (!vmName.includes(`-${runKey}-`)) {
    errors.push("VM penerima bukan milik runKey ini");
  }
  if (typeof vmId !== "string" || vmId.length === 0 || /[\0\r\n]/.test(vmId) || vmId.length > 256) {
    errors.push("vmId handle VM penerima tidak valid");
  }
  if (typeof runnerLabel !== "string" || !RUNNER_LABEL_PATTERN.test(runnerLabel)) {
    errors.push("runnerLabel handle VM penerima tidak valid");
  }
  if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) {
    errors.push("nonce handle VM penerima tidak valid");
  }
  return { ok: errors.length === 0, errors };
}

function expectedRunDir(config: ReceiverLauncherConfig, runKey: string, vmName: string): string {
  try {
    return safeJoin(config.workRoot, runKey, vmName);
  } catch (error) {
    fail(`Path direktori VM penerima tidak valid: ${errorMessage(error)}`);
  }
}

function expectedJitSocketPath(config: ReceiverLauncherConfig, vmName: string): string {
  try {
    return safeJoin(config.jitSocketRoot, `${vmName}.sock`);
  } catch (error) {
    fail(`Path kanal JIT penerima tidak valid: ${errorMessage(error)}`);
  }
}

function cleanupJitSocket(config: ReceiverLauncherConfig, vmName: string): string[] {
  const socketPath = expectedJitSocketPath(config, vmName);
  const errors: string[] = [];
  if (!existsSync(socketPath)) return errors;
  try {
    const stat = lstatSync(socketPath);
    if (!stat.isSocket()) {
      errors.push("Path kanal JIT penerima bukan socket");
      return errors;
    }
    rmSync(socketPath, { force: true });
    if (existsSync(socketPath)) errors.push("Kanal JIT penerima masih tersisa");
  } catch (error) {
    errors.push(errorMessage(error));
  }
  return errors;
}

function validateMetadataBinding(options: {
  metadata: ReceiverVmMetadata;
  handle: ReceiverVmHandle;
  runKey: string;
  config: ReceiverLauncherConfig;
  runDir: string;
}): ValidationResult {
  const errors: string[] = [];
  const metadata = options.metadata;
  if (metadata.vmName !== options.handle.vmName) errors.push("vmName metadata tidak cocok");
  if (metadata.vmId !== options.handle.vmId) errors.push("vmId metadata tidak cocok");
  if (metadata.runKey !== options.runKey) errors.push("runKey metadata tidak cocok");
  if (metadata.nonce !== options.handle.nonce) errors.push("nonce metadata tidak cocok");
  if (metadata.runnerLabel !== options.handle.runnerLabel) {
    errors.push("runnerLabel metadata tidak cocok");
  }
  const expectedOverlay = path.join(options.runDir, "overlay.qcow2");
  const expectedJitSocket = expectedJitSocketPath(options.config, options.handle.vmName);
  let expectedCgroup: string;
  try {
    expectedCgroup = safeJoin(options.config.cgroupRoot, options.handle.vmName);
  } catch {
    return { ok: false, errors: [...errors, "Path cgroup metadata tidak valid"] };
  }
  if (metadata.overlayPath !== expectedOverlay) errors.push("Path overlay metadata tidak cocok");
  if (metadata.jitSocketPath !== expectedJitSocket) {
    errors.push("Path kanal JIT metadata tidak cocok");
  }
  if (metadata.cgroupPath !== expectedCgroup) errors.push("Path cgroup metadata tidak cocok");
  return { ok: errors.length === 0, errors };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function signalProcessTree(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    void 0;
  }
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

async function waitForMetadataProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!isProcessAlive(pid)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
  }
}

async function terminateMetadataProcess(
  metadata: ReceiverVmMetadata,
  timeoutMs: number,
): Promise<{ ok: boolean; error: string | null }> {
  if (metadata.pid === process.pid) {
    return { ok: false, error: "PID metadata menunjuk proses broker sendiri" };
  }
  if (!isProcessAlive(metadata.pid)) return { ok: true, error: null };
  if (process.platform !== "linux") {
    return {
      ok: false,
      error: "Pemilik proses QEMU tidak dapat diverifikasi di platform ini",
    };
  }
  let cmdline = "";
  try {
    cmdline = readFileSync(`/proc/${String(metadata.pid)}/cmdline`, "utf8");
  } catch {
    return { ok: false, error: "Proses QEMU tidak dapat diverifikasi melalui /proc" };
  }
  if (!cmdline.includes(metadata.overlayPath)) {
    return { ok: false, error: "PID QEMU tidak cocok dengan overlay run ini" };
  }
  signalProcessTree(metadata.pid, "SIGTERM");
  if (await waitForMetadataProcessExit(metadata.pid, timeoutMs)) return { ok: true, error: null };
  signalProcessTree(metadata.pid, "SIGKILL");
  if (await waitForMetadataProcessExit(metadata.pid, timeoutMs)) return { ok: true, error: null };
  return { ok: false, error: `QEMU PID ${String(metadata.pid)} tidak berhenti` };
}

async function cleanupFailedLaunch(
  context: LaunchCleanupContext,
  terminateTimeoutMs: number,
): Promise<string[]> {
  const errors: string[] = [];
  if (context.child) {
    const terminated = await terminateChildProcess(context.child, terminateTimeoutMs);
    if (!terminated.ok && terminated.error) errors.push(terminated.error);
  }
  if (context.jitChannel) {
    try {
      await context.jitChannel.close();
    } catch (error) {
      errors.push(errorMessage(error));
    }
  }
  if (context.cgroupPath) {
    try {
      context.resourceControl.release(context.cgroupPath);
    } catch (error) {
      errors.push(errorMessage(error));
    }
  }
  if (context.runDir && context.runDirCreated) {
    try {
      rmSync(context.runDir, { recursive: true, force: true });
      if (existsSync(context.runDir)) errors.push("Direktori VM penerima masih tersisa");
    } catch (error) {
      errors.push(errorMessage(error));
    }
  }
  return errors;
}

export function createReceiverLauncherAdapter(
  configInput: unknown,
  dependencies: ReceiverLauncherDependencies = {},
): BrokerLauncherAdapter {
  const config = validateReceiverLauncherConfig(configInput);
  const spawnImpl = dependencies.spawn ?? defaultSpawn;
  const verifyImage = dependencies.verifyImage ?? defaultVerifyImage;
  const verifyExecutable = dependencies.verifyExecutable ?? defaultVerifyExecutable;
  const probeKvm = dependencies.probeKvm ?? defaultProbeKvm;
  const probeRelays = dependencies.probeRelays ?? defaultProbeRelays;
  const resourceControl = dependencies.resourceControl ?? createCgroupV2ResourceControl();
  const createJitChannel = dependencies.createJitChannel ?? createUnixJitChannel;
  const fetchGithubMeta = dependencies.fetchGithubMeta ?? defaultFetchGithubMeta;
  const env = buildPinnedEnvironment(dependencies.env ?? process.env);
  const now = dependencies.now ?? (() => new Date());
  const running = new Map<string, RunningReceiver>();

  return {
    async launch(input: BrokerLauncherLaunchInput) {
      const rawSecret = typeof input.jitConfig === "string" ? input.jitConfig : "";
      const cleanupContext: LaunchCleanupContext = {
        runDir: null,
        runDirCreated: false,
        child: null,
        jitChannel: null,
        cgroupPath: null,
        resourceControl,
      };
      try {
        const jitConfig = validateLauncherInput(input);
        verifyImage({
          imagePath: config.guestImagePath,
          imageSha256: config.guestImageSha256,
        });
        verifyExecutable({
          path: config.qemuSystemPath,
          sha256: config.qemuSystemSha256,
          label: "QEMU sistem",
        });
        verifyExecutable({
          path: config.qemuImgPath,
          sha256: config.qemuImgSha256,
          label: "qemu-img",
        });
        probeKvm(config.kvmDevicePath);
        probeRelays(config);
        resourceControl.probe(config);
        let baseAllowlist: PreviewEgressAllowlist;
        try {
          baseAllowlist = loadPreviewEgressAllowlist(config.egressAllowlistPath, {
            allowActionsWildcard: true,
          });
        } catch (error) {
          fail(`Allowlist egress penerima tidak valid: ${errorMessage(error)}`);
        }
        const blobHosts = await loadReceiverBlobHosts({
          cachePath: config.egressMetaCachePath,
          now: now(),
          fetchGithubMeta,
        });
        const egressAllowlist = receiverEgressAllowlistSnapshot({
          base: baseAllowlist,
          blobHosts,
        });

        ensureWorkRoot(config.workRoot);
        const runKeyDir = path.join(config.workRoot, input.runKey);
        try {
          mkdirSync(runKeyDir, { recursive: true, mode: RUN_KEY_DIR_MODE });
        } catch (error) {
          fail(`Direktori run launcher penerima gagal dibuat: ${errorMessage(error)}`);
        }
        const runDir = expectedRunDir(config, input.runKey, input.spec.vmName);
        cleanupContext.runDir = runDir;
        try {
          mkdirSync(runDir, { mode: RUN_DIR_MODE });
          cleanupContext.runDirCreated = true;
        } catch (error) {
          fail(`Direktori VM penerima gagal dibuat: ${errorMessage(error)}`);
        }
        const overlayPath = path.join(runDir, "overlay.qcow2");
        await createEphemeralOverlay({
          config,
          overlayPath,
          spawn: spawnImpl,
          env,
        });
        const cgroupPath = resourceControl.create(config, input.spec.vmName);
        cleanupContext.cgroupPath = cgroupPath;
        mkdirSync(config.jitSocketRoot, { recursive: true, mode: 0o700 });
        const jitSocketPath = expectedJitSocketPath(config, input.spec.vmName);
        const jitChannel = await createJitChannel({
          socketPath: jitSocketPath,
          timeoutMs: config.jitDeliveryTimeoutMs,
        });
        cleanupContext.jitChannel = jitChannel;
        if (jitChannel.socketPath !== jitSocketPath) {
          fail("Kanal JIT tidak memakai endpoint tetap yang ditetapkan");
        }
        const egressPidDir = path.join(runDir, "egress-pids");
        mkdirSync(egressPidDir, { mode: 0o700 });
        writeFileSync(path.join(runDir, "console.log"), "", { mode: 0o600 });
        const egressLogPath = path.join(runDir, "egress-proxy.log");
        writeFileSync(egressLogPath, "", { mode: 0o600 });
        const egressAllowlistSnapshotPath = path.join(runDir, "egress-allowlist.json");
        atomicWriteJson(egressAllowlistSnapshotPath, egressAllowlist, 0o600);
        const qemuEnv: NodeJS.ProcessEnv = {
          ...env,
          GEMASTIK_EGRESS_ALLOWLIST: egressAllowlistSnapshotPath,
          GEMASTIK_EGRESS_SEAL: path.join(runDir, "egress.sealed"),
          GEMASTIK_EGRESS_PIDS: egressPidDir,
          GEMASTIK_EGRESS_DEBUG: "1",
          GEMASTIK_EGRESS_PROFILE: "receiver",
          GEMASTIK_EGRESS_LOG: egressLogPath,
        };
        const args = buildReceiverQemuArgs({
          config,
          spec: input.spec,
          overlayPath,
          jitSocketPath,
        });
        const qemuLogPath = path.join(runDir, "qemu.log");
        const qemuLogFd = openSync(qemuLogPath, "w", 0o600);
        let child: ReceiverLauncherProcess;
        try {
          child = spawnImpl(config.qemuSystemPath, args, {
            shell: false,
            detached: true,
            windowsHide: true,
            stdio: ["ignore", "ignore", qemuLogFd],
            env: qemuEnv,
          });
        } catch (error) {
          closeSync(qemuLogFd);
          fail(`QEMU gagal dijalankan: ${errorMessage(error)}`);
        }
        closeSync(qemuLogFd);
        cleanupContext.child = child;
        await waitForProcessSpawn(child, PROCESS_START_TIMEOUT_MS, "QEMU");
        const pid = child.pid;
        if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) {
          fail("PID QEMU tidak tersedia setelah proses dijalankan");
        }
        resourceControl.attach(cgroupPath, pid);
        await deliverJitWithProcessGuard({
          child,
          channel: jitChannel,
          secret: jitConfig,
          timeoutMs: config.jitDeliveryTimeoutMs,
        });
        if (isExited(child)) fail("QEMU berhenti setelah konfigurasi JIT dikirim");
        await jitChannel.close();
        cleanupContext.jitChannel = null;
        const vmId = `qemu:${input.spec.vmName}`;
        const metadata: ReceiverVmMetadata = {
          schemaVersion: 1,
          vmName: input.spec.vmName,
          vmId,
          runKey: input.runKey,
          nonce: input.spec.nonce,
          runnerLabel: input.spec.runnerLabel,
          pid,
          startedAt: now().toISOString(),
          overlayPath,
          jitSocketPath,
          cgroupPath,
          guestImageSha256: config.guestImageSha256,
          qemuSystemSha256: config.qemuSystemSha256,
          qemuImgSha256: config.qemuImgSha256,
        };
        const metadataPath = path.join(runDir, "metadata.json");
        atomicWriteJson(metadataPath, metadata, METADATA_MODE);
        child.unref();
        running.set(input.spec.vmName, { metadata, child });
        cleanupContext.runDir = null;
        cleanupContext.runDirCreated = false;
        cleanupContext.child = null;
        cleanupContext.cgroupPath = null;
        return {
          handle: {
            vmName: input.spec.vmName,
            vmId,
            runnerLabel: input.spec.runnerLabel,
            nonce: input.spec.nonce,
          },
          observed: buildObservedReceiver(input.spec, config),
        };
      } catch (error) {
        const cleanupErrors = await cleanupFailedLaunch(cleanupContext, config.terminateTimeoutMs);
        const base = redactSecret(errorMessage(error), rawSecret);
        const suffix =
          cleanupErrors.length > 0 ? `; pembersihan gagal: ${cleanupErrors.join("; ")}` : "";
        throw new BrokerError(redactSecret(`${base}${suffix}`, rawSecret));
      }
    },
    async destroy(handle: ReceiverVmHandle, runKey: string): Promise<ValidationResult> {
      try {
        const handleCheck = validateHandle(handle, runKey);
        if (!handleCheck.ok) return { ok: false, errors: handleCheck.errors };
        const runDir = expectedRunDir(config, runKey, handle.vmName);
        const metadataPath = path.join(runDir, "metadata.json");
        const entry = running.get(handle.vmName);
        let metadata: ReceiverVmMetadata;
        if (entry) {
          metadata = entry.metadata;
        } else {
          let runDirStat: Stats;
          try {
            runDirStat = lstatSync(runDir);
          } catch {
            const socketErrors = cleanupJitSocket(config, handle.vmName);
            return { ok: socketErrors.length === 0, errors: socketErrors };
          }
          if (runDirStat.isSymbolicLink() || !runDirStat.isDirectory()) {
            return { ok: false, errors: ["Direktori VM penerima tidak valid"] };
          }
          if (!existsSync(metadataPath)) {
            return { ok: false, errors: ["Metadata VM penerima tidak tersedia"] };
          }
          let raw: unknown;
          try {
            raw = JSON.parse(readFileSync(metadataPath, "utf8"));
          } catch {
            return { ok: false, errors: ["Metadata VM penerima tidak dapat dibaca"] };
          }
          try {
            metadata = parseMetadata(raw);
          } catch (error) {
            return { ok: false, errors: [errorMessage(error)] };
          }
        }
        const binding = validateMetadataBinding({
          metadata,
          handle,
          runKey,
          config,
          runDir,
        });
        if (!binding.ok) return { ok: false, errors: binding.errors };
        if (entry?.child) {
          const terminated = await terminateChildProcess(entry.child, config.terminateTimeoutMs);
          if (!terminated.ok) {
            return {
              ok: false,
              errors: [terminated.error ?? "QEMU penerima tidak berhenti"],
            };
          }
        } else {
          const terminated = await terminateMetadataProcess(metadata, config.terminateTimeoutMs);
          if (!terminated.ok) {
            return {
              ok: false,
              errors: [terminated.error ?? "QEMU penerima tidak berhenti"],
            };
          }
        }
        try {
          await stopRegisteredEgressProxies(path.join(runDir, "egress-pids"));
        } catch (error) {
          return {
            ok: false,
            errors: [`Gagal menghentikan proxy egress penerima: ${errorMessage(error)}`],
          };
        }
        try {
          resourceControl.release(metadata.cgroupPath);
        } catch (error) {
          return { ok: false, errors: [errorMessage(error)] };
        }
        const socketErrors = cleanupJitSocket(config, handle.vmName);
        if (socketErrors.length > 0) {
          return { ok: false, errors: socketErrors };
        }
        try {
          rmSync(runDir, { recursive: true, force: true });
          if (existsSync(runDir)) {
            return { ok: false, errors: ["Direktori VM penerima masih tersisa"] };
          }
        } catch (error) {
          return { ok: false, errors: [errorMessage(error)] };
        }
        running.delete(handle.vmName);
        return { ok: true, errors: [] };
      } catch (error) {
        return { ok: false, errors: [errorMessage(error)] };
      }
    },
  };
}

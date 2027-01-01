import { constants, fstatSync, lstatSync, openSync, closeSync, readFileSync } from "node:fs";
import path from "node:path";
import { BrokerError } from "./broker-request.ts";
import type { BrokerRequest } from "./broker-request.ts";
import { isRecord, isUnknownArray, pathInside, validateCacheRootPolicy } from "./util.ts";

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
const WORKFLOW_PATH_PATTERN = /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;
const JOB_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const DEFAULT_ASSIGNMENT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_LEASE_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_HOST_LOCK_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_MAX_REQUEST_BYTES = 2 * 1024 * 1024;

export interface BrokerConfig {
  schemaVersion: 1;
  target: {
    repository: string;
    repositoryId: number;
  };
  stateRoot: string;
  workRoot: string;
  controllerRoot: string;
  cacheRoot: string | null;
  modelStorageRoot: string | null;
  adapterModule: string;
  workflowPath: string;
  stagingJobName: string;
  gpuDevices: string[];
  signingKeyEnv: string | null;
  signingKeyFile: string | null;
  assignmentTimeoutMs: number;
  leaseTtlMs: number;
  hostLockTtlMs: number;
  maxRequestBytes: number;
  protectedPaths: string[];
  previewQueueRoot: string | null;
}

function fail(message: string): never {
  throw new BrokerError(message);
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

function requirePositiveMilliseconds(value: unknown, label: string, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = requirePositiveInteger(value, label);
  if (parsed > 24 * 60 * 60 * 1000) fail(`${label} melebihi batas 24 jam`);
  return parsed;
}

function requireAbsolutePath(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (/[\0\r\n]/.test(text) || !path.isAbsolute(text)) {
    fail(`${label} wajib berupa path absolut yang valid`);
  }
  return path.normalize(text);
}

function requireOptionalAbsolutePath(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  return requireAbsolutePath(value, label);
}

function parseGpuDevices(value: unknown): string[] {
  if (!isUnknownArray(value) || value.length === 0) {
    fail("gpuDevices wajib berupa daftar perangkat eksplisit");
  }
  const devices: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") fail("gpuDevices wajib berisi string");
    const device = entry.trim();
    if (
      !device ||
      /^(?:all|any|\*)$/i.test(device) ||
      device.includes(",") ||
      /\s/.test(device) ||
      !/^[A-Za-z0-9_.:-]+$/.test(device)
    ) {
      fail(`Pemetaan GPU tidak eksplisit: ${device}`);
    }
    if (devices.includes(device)) fail(`Pemetaan GPU duplikat: ${device}`);
    devices.push(device);
  }
  return devices;
}

function parseProtectedPaths(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isUnknownArray(value)) fail("protectedPaths wajib berupa larik");
  const paths: string[] = [];
  for (const entry of value) {
    const resolved = requireAbsolutePath(entry, "protectedPaths");
    if (!paths.includes(resolved)) paths.push(resolved);
  }
  return paths;
}

const REQUIRED_CONFIG_KEYS = [
  "schemaVersion",
  "target",
  "stateRoot",
  "workRoot",
  "controllerRoot",
  "adapterModule",
  "workflowPath",
  "gpuDevices",
] as const;

const OPTIONAL_CONFIG_KEYS = [
  "cacheRoot",
  "modelStorageRoot",
  "stagingJobName",
  "signingKeyEnv",
  "signingKeyFile",
  "assignmentTimeoutMs",
  "leaseTtlMs",
  "hostLockTtlMs",
  "maxRequestBytes",
  "protectedPaths",
  "previewQueueRoot",
] as const;

export function validateBrokerConfig(input: unknown): BrokerConfig {
  const record = requireRecord(input, "Konfigurasi broker");
  const allowed = new Set<string>([...REQUIRED_CONFIG_KEYS, ...OPTIONAL_CONFIG_KEYS]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) fail(`Konfigurasi broker memuat field tidak dikenal: ${key}`);
  }
  for (const key of REQUIRED_CONFIG_KEYS) {
    if (!Object.hasOwn(record, key)) fail(`Konfigurasi broker wajib memuat field: ${key}`);
  }
  if (record["schemaVersion"] !== 1) fail("schemaVersion konfigurasi broker wajib 1");
  const targetRaw = requireRecord(record["target"], "target");
  assertExactKeys(targetRaw, ["repository", "repositoryId"], "target");
  const repository = requireString(targetRaw["repository"], "target.repository");
  if (!REPOSITORY_PATTERN.test(repository)) fail("target.repository tidak valid");
  const repositoryId = requirePositiveInteger(targetRaw["repositoryId"], "target.repositoryId");

  const stateRoot = requireAbsolutePath(record["stateRoot"], "stateRoot");
  const workRoot = requireAbsolutePath(record["workRoot"], "workRoot");
  const controllerRoot = requireAbsolutePath(record["controllerRoot"], "controllerRoot");
  if (stateRoot === workRoot || stateRoot === controllerRoot || workRoot === controllerRoot) {
    fail("stateRoot, workRoot, dan controllerRoot wajib terpisah");
  }
  const adapterModule = requireAbsolutePath(record["adapterModule"], "adapterModule");
  const workflowPath = requireString(record["workflowPath"], "workflowPath");
  if (!WORKFLOW_PATH_PATTERN.test(workflowPath)) fail("workflowPath tidak valid");
  const stagingJobNameRaw = record["stagingJobName"] ?? "staging";
  const stagingJobName = requireString(stagingJobNameRaw, "stagingJobName");
  if (!JOB_NAME_PATTERN.test(stagingJobName)) fail("stagingJobName tidak valid");

  const signingKeyEnvRaw = record["signingKeyEnv"];
  const signingKeyFileRaw = record["signingKeyFile"];
  const signingKeyEnv =
    signingKeyEnvRaw === undefined || signingKeyEnvRaw === null || signingKeyEnvRaw === ""
      ? null
      : requireString(signingKeyEnvRaw, "signingKeyEnv");
  const signingKeyFile =
    signingKeyFileRaw === undefined || signingKeyFileRaw === null || signingKeyFileRaw === ""
      ? null
      : requireAbsolutePath(signingKeyFileRaw, "signingKeyFile");
  if (signingKeyEnv === null && signingKeyFile === null) {
    fail("Konfigurasi broker wajib menetapkan signingKeyEnv atau signingKeyFile");
  }
  if (signingKeyEnv !== null && signingKeyFile !== null) {
    fail("Konfigurasi broker hanya boleh memakai satu sumber signing key");
  }
  if (signingKeyEnv !== null && !ENV_NAME_PATTERN.test(signingKeyEnv)) {
    fail("signingKeyEnv tidak valid");
  }

  const maxRequestBytes = requirePositiveMilliseconds(
    record["maxRequestBytes"],
    "maxRequestBytes",
    DEFAULT_MAX_REQUEST_BYTES,
  );
  if (maxRequestBytes > 4 * 1024 * 1024) fail("maxRequestBytes melebihi batas 4 MiB");

  const rawCacheRoot = requireOptionalAbsolutePath(record["cacheRoot"], "cacheRoot");
  const cacheRoot =
    rawCacheRoot === null
      ? null
      : validateCacheRootPolicy(rawCacheRoot, {
          forbiddenPaths: [
            "/mnt/model-storage/production",
            "/mnt/model-storage/research",
            "/mnt/model-storage/ci-cache",
            "/srv/production",
          ],
        });
  const modelStorageRoot = requireOptionalAbsolutePath(
    record["modelStorageRoot"],
    "modelStorageRoot",
  );
  const previewQueueRoot = requireOptionalAbsolutePath(
    record["previewQueueRoot"],
    "previewQueueRoot",
  );
  if (cacheRoot !== null) {
    for (const [label, root] of [
      ["stateRoot", stateRoot],
      ["workRoot", workRoot],
      ["controllerRoot", controllerRoot],
      ...(previewQueueRoot === null ? [] : [["previewQueueRoot", previewQueueRoot] as const]),
    ] as const) {
      if (root === cacheRoot || pathInside(root, cacheRoot) || pathInside(cacheRoot, root)) {
        fail(`cacheRoot broker tidak boleh bertumpang tindih dengan ${label}`);
      }
    }
  }

  return {
    schemaVersion: 1,
    target: { repository, repositoryId },
    stateRoot,
    workRoot,
    controllerRoot,
    cacheRoot,
    modelStorageRoot,
    adapterModule,
    workflowPath,
    stagingJobName,
    gpuDevices: parseGpuDevices(record["gpuDevices"]),
    signingKeyEnv,
    signingKeyFile,
    assignmentTimeoutMs: requirePositiveMilliseconds(
      record["assignmentTimeoutMs"],
      "assignmentTimeoutMs",
      DEFAULT_ASSIGNMENT_TIMEOUT_MS,
    ),
    leaseTtlMs: requirePositiveMilliseconds(
      record["leaseTtlMs"],
      "leaseTtlMs",
      DEFAULT_LEASE_TTL_MS,
    ),
    hostLockTtlMs: requirePositiveMilliseconds(
      record["hostLockTtlMs"],
      "hostLockTtlMs",
      DEFAULT_HOST_LOCK_TTL_MS,
    ),
    maxRequestBytes,
    protectedPaths: parseProtectedPaths(record["protectedPaths"]),
    previewQueueRoot,
  };
}

function readRegularFileNoFollow(file: string, label: string, maxBytes: number): string {
  let fd: number | undefined;
  try {
    const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
    try {
      fd = openSync(file, constants.O_RDONLY | noFollow);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        fail(`${label} tidak ditemukan`);
      }
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ELOOP"
      ) {
        fail(`${label} tidak boleh berupa symlink`);
      }
      fail(`${label} tidak dapat dibaca`);
    }
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail(`${label} harus berupa berkas reguler`);
    if (process.platform === "win32") {
      const linkStat = lstatSync(file);
      if (linkStat.isSymbolicLink()) fail(`${label} tidak boleh berupa symlink`);
      if (!linkStat.isFile()) fail(`${label} harus berupa berkas reguler`);
    }
    if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
      fail(`${label} tidak boleh dapat ditulis grup atau pengguna lain`);
    }
    if (stat.size > maxBytes) fail(`${label} melebihi batas ukuran`);
    return readFileSync(fd, "utf8");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function loadBrokerConfig(file: string): BrokerConfig {
  const resolved = requireAbsolutePath(file, "GEMASTIK_BROKER_CONFIG");
  const text = readRegularFileNoFollow(resolved, "Konfigurasi broker", 256 * 1024);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("Konfigurasi broker bukan JSON yang valid");
  }
  return validateBrokerConfig(parsed);
}

export function resolveBrokerSigningKey(
  config: BrokerConfig,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (config.signingKeyEnv !== null) {
    const value = env[config.signingKeyEnv];
    if (typeof value !== "string" || value.length === 0) {
      fail(`Variabel lingkungan ${config.signingKeyEnv} wajib berisi kunci penandatangan`);
    }
    return value;
  }
  if (config.signingKeyFile !== null) {
    const value = readRegularFileNoFollow(
      config.signingKeyFile,
      "Berkas kunci penandatangan",
      64 * 1024,
    ).trim();
    if (!value) fail("Berkas kunci penandatangan kosong");
    return value;
  }
  return fail("Kunci penandatangan broker tidak tersedia");
}

export function assertRequestMatchesConfig(request: BrokerRequest, config: BrokerConfig): void {
  if (
    request.repository !== config.target.repository ||
    request.repositoryId !== config.target.repositoryId
  ) {
    fail("Identitas repository permintaan tidak cocok dengan target broker");
  }
}

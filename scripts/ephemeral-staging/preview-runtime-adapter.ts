import { spawn as spawnProcess, execFile } from "node:child_process";
import { request as httpRequest } from "node:http";
import { promisify } from "node:util";
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MODEL_STORAGE_ROOT,
  MIN_MODEL_STORAGE_FREE_BYTES,
  defaultDiskSpaceProbe,
  ensureCacheCapacity,
} from "./cache.ts";
import {
  previewEnvironmentName,
  previewPlatformHostname,
  previewPpidHostname,
} from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import type { PreviewSession } from "./preview-queue.ts";
import { previewLockMatchesSession, readPreviewHostLock } from "./preview-runtime.ts";
import type {
  PreviewRuntimeAdapter,
  PreviewStartInput,
  PreviewStartResult,
  PreviewStopInput,
  PreviewStopResult,
} from "./preview-runtime.ts";
import { startPreviewAiGateway } from "./preview-ai-gateway.ts";
import type { PreviewAiGateway, PreviewAiGatewayConfig } from "./preview-ai-gateway.ts";
import { resolvePreviewHostAiFromArchive } from "./preview-ai-host.ts";
import type { PreviewHostAiReuseDecision } from "./preview-ai-host.ts";
import {
  discardPreviewCandidateAiRuntimeHandle,
  validatePreviewCandidateAiRuntimeHandle,
} from "./preview-ai-candidate.ts";
import type {
  PreviewCandidateAiRuntimeHandle,
  PreviewCandidateAiRuntimeProvider,
} from "./preview-ai-candidate.ts";
import { startPreviewChannelBridge } from "./preview-channel-bridge.ts";
import { createPreviewSeedDisk } from "./preview-seed.ts";
import type { PreviewSeedDiskResult } from "./preview-seed.ts";
import { defaultPreviewSourceProvider } from "./preview-source.ts";
import type { PreviewSourceProvider } from "./preview-source.ts";
import type { PreviewChannelBridge } from "./preview-channel-bridge.ts";
import {
  buildEgressGuestfwdCommand,
  loadPreviewEgressAllowlist,
  startPreviewEgressControl,
} from "./preview-egress.ts";
import type { PreviewEgressControl } from "./preview-egress.ts";
import {
  preparePreviewBuildCache,
  preparePreviewBuildCacheWithTrustedDependencies,
  previewBuildCacheRunId,
  releasePreviewBuildCacheLeases,
  resumePreviewBuildCache,
} from "./preview-build-cache.ts";
import type { PreviewBuildCacheHandle } from "./preview-build-cache.ts";
import {
  atomicWriteJson,
  isRecord,
  isUnknownArray,
  isValidHostname,
  normalizeCacheRootPath,
  pathInside,
  readJsonFile,
  safeJoin,
  sha256File,
  validateCacheRootPolicy,
} from "./util.ts";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const CHANNEL_NAME_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;
const VM_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MARKER_FILE = ".preview-run.json";
const GIB = 1024 ** 3;

export interface PreviewHostLauncherConfig {
  schemaVersion: 1;
  stateRoot: string;
  workRoot: string;
  qemuBinary: string;
  qemuBinarySha256: string;
  guestImage: string;
  guestImageSha256: string;
  qemuImgBinary: string;
  privateChannelSocketDir: string;
  platformChannelName: string;
  ppidChannelName: string;
  aiChannelName: string;
  platformTarget: string;
  ppidTarget: string;
  platformHealthUrl: string;
  ppidHealthUrl: string;
  aiOllamaBaseUrl: string;
  aiRerankBaseUrl: string;
  aiMineruBaseUrl: string;
  aiAllowedModels: readonly string[];
  aiHostManifest?: string | undefined;
  aiRequestTimeoutMs: number;
  readinessTimeoutMs: number;
  probeIntervalMs: number;
  processStopGraceMs: number;
  buildCacheRoot?: string | undefined;
  buildCacheExportBytes?: number | undefined;
  trustedDependencyBuild?: boolean | undefined;
}

export const DEFAULT_PREVIEW_CACHE_EXPORT_BYTES = 24 * 1024 ** 3;

function assertPreviewCacheCapacity(
  cacheRoot: string,
  runtimeDir: string,
  diskGiB: number,
  exportBytes: number,
  evict: boolean,
): void {
  const cacheDevice = statSync(cacheRoot).dev;
  const runtimeDevice = statSync(runtimeDir).dev;
  const modelDevice = existsSync(DEFAULT_MODEL_STORAGE_ROOT)
    ? statSync(DEFAULT_MODEL_STORAGE_ROOT).dev
    : null;
  const cacheMinimum = cacheDevice === modelDevice ? MIN_MODEL_STORAGE_FREE_BYTES : 20 * GIB;
  const runtimeMinimum = runtimeDevice === modelDevice ? MIN_MODEL_STORAGE_FREE_BYTES : 20 * GIB;
  const runtimeReserve = diskGiB * GIB + 2 * exportBytes;
  const cacheReserve = exportBytes + (cacheDevice === runtimeDevice ? runtimeReserve : 0);
  if (evict) {
    const capacity = ensureCacheCapacity({
      cacheRoot,
      modelStorageRoot: cacheRoot,
      minFreeBytes: cacheMinimum,
      reservedTempBytes: cacheReserve,
    });
    if (!capacity.ok) throw new Error(capacity.reason ?? "Kapasitas cache preview kurang");
  } else if (defaultDiskSpaceProbe(cacheRoot).freeBytes < cacheMinimum + cacheReserve) {
    throw new Error(`Ruang cache preview kurang setelah pembuatan seed: ${cacheRoot}`);
  }
  if (
    cacheDevice !== runtimeDevice &&
    defaultDiskSpaceProbe(runtimeDir).freeBytes < runtimeMinimum + runtimeReserve
  ) {
    throw new Error(`Ruang kerja preview kurang untuk overlay dan ekspor: ${runtimeDir}`);
  }
}

export interface PreviewVmPrivateHttpChannel {
  platformChannelName: string;
  ppidChannelName: string;
  aiChannelName: string;
  platformSocketPath: string;
  ppidSocketPath: string;
  aiSocketPath: string;
}

export interface PreviewVmSpec {
  schemaVersion: 1;
  kind: "preview-vm";
  runKey: string;
  vmName: string;
  sessionId: number;
  generation: number;
  repositoryId: number;
  prNumber: number;
  candidateSha: string;
  baseSha: string | null;
  environment: string;
  platformHostname: string;
  ppidHostname: string;
  cpus: number;
  memoryMiB: number;
  diskGiB: number;
  guestImage: string;
  guestImageSha256: string;
  overlayPath: string;
  runtimeDir: string;
  logPath: string;
  disposable: true;
  privileged: false;
  hostMounts: readonly string[];
  cacheMounts: readonly string[];
  dockerSocket: false;
  jitChannel: false;
  buildCacheExportPath: string | null;
  network: {
    mode: "isolated-preview";
    hostNetwork: false;
    productionLan: false;
    egress: "restricted";
    privateHttpChannel: PreviewVmPrivateHttpChannel;
  };
}

export interface PreviewReadinessProbeResult {
  platformHealthy: boolean;
  ppidHealthy: boolean;
  ingressIdentityVerified: boolean;
}

export interface PreviewRuntimeProbes {
  check(input: {
    session: PreviewSession;
    spec: PreviewVmSpec;
    config: PreviewHostLauncherConfig;
    contract: PreviewContract;
  }): Promise<PreviewReadinessProbeResult>;
}

export interface PreviewProcessController {
  spawn(input: {
    command: string;
    args: readonly string[];
    logPath: string;
    env?: NodeJS.ProcessEnv | undefined;
  }): Promise<{ pid: number }>;
  stop(pid: number, graceMs: number): Promise<boolean>;
  isAlive(pid: number): boolean;
}

export interface IsolatedPreviewRuntimeOptions {
  config: PreviewHostLauncherConfig;
  now?: (() => Date) | undefined;
  processController?: PreviewProcessController | undefined;
  probes?: PreviewRuntimeProbes | undefined;
  startChannelBridge?:
    | ((input: {
        channelSocketPath: string;
        listenUrl: string;
        readyTimeoutMs: number;
      }) => Promise<PreviewChannelBridge>)
    | undefined;
  startAiGateway?: ((config: PreviewAiGatewayConfig) => Promise<PreviewAiGateway>) | undefined;
  resolveHostAi?:
    | ((input: {
        manifestPath: string;
        archivePath: string;
        workspaceDir: string;
      }) => Promise<PreviewHostAiReuseDecision> | PreviewHostAiReuseDecision)
    | undefined;
  candidateAiRuntime?: PreviewCandidateAiRuntimeProvider | undefined;
  startEgressControl?:
    | ((input: {
        socketPath: string;
        sealFile: string;
        pidDir: string;
        readyTimeoutMs: number;
      }) => Promise<PreviewEgressControl>)
    | undefined;
  sourceProvider?: PreviewSourceProvider | undefined;
  createSeedDisk?:
    | ((input: {
        contract: PreviewContract;
        repository: string;
        prNumber: number;
        sessionId: number;
        generation: number;
        candidateSha: string;
        baseSha: string | null;
        archivePath: string;
        workspaceDir: string;
        buildCacheTarPath?: string | undefined;
      }) => Promise<PreviewSeedDiskResult>)
    | undefined;
  createOverlay?:
    | ((input: {
        baseImage: string;
        overlayPath: string;
        qemuImgBinary: string;
        diskGiB: number;
      }) => Promise<void>)
    | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

interface PreviewRunMarker {
  schemaVersion: 1;
  vmName: string;
  runKey: string;
  sessionId: number;
  generation: number;
  repositoryId: number;
  prNumber: number;
  candidateSha: string;
  pid: number;
  overlayPath: string;
  createdAt: string;
}

function fail(message: string): never {
  throw new Error(message);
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

function requireAbsolute(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (!path.isAbsolute(text) || /[\0\r\n]/.test(text)) fail(`${label} wajib path absolut`);
  return path.normalize(text);
}

function requireSha256(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (!SHA256_PATTERN.test(text)) fail(`${label} wajib SHA-256 64 heksadesimal`);
  return text;
}

function requireHttpUrl(value: unknown, label: string, privateOnly: boolean): string {
  const text = requireString(value, label);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    fail(`${label} tidak valid`);
  }
  if (parsed.username || parsed.password) fail(`${label} tidak boleh memuat kredensial`);
  if (privateOnly) {
    if (parsed.protocol !== "http:") fail(`${label} wajib HTTP kanal privat`);
    const host = parsed.hostname;
    if (!(host === "127.0.0.1" || host.startsWith("10.") || host === "[::1]" || host === "::1")) {
      fail(`${label} wajib menunjuk kanal privat`);
    }
  } else if (parsed.protocol !== "https:") {
    fail(`${label} wajib HTTPS`);
  }
  return text;
}

export function validatePreviewHostLauncherConfig(input: unknown): PreviewHostLauncherConfig {
  if (!isRecord(input)) fail("Konfigurasi launcher preview wajib berupa objek");
  if (input["schemaVersion"] !== 1) fail("schemaVersion launcher preview wajib 1");
  const allowed = new Set([
    "schemaVersion",
    "stateRoot",
    "workRoot",
    "qemuBinary",
    "qemuBinarySha256",
    "guestImage",
    "guestImageSha256",
    "qemuImgBinary",
    "privateChannelSocketDir",
    "platformChannelName",
    "ppidChannelName",
    "aiChannelName",
    "platformTarget",
    "ppidTarget",
    "platformHealthUrl",
    "ppidHealthUrl",
    "aiOllamaBaseUrl",
    "aiRerankBaseUrl",
    "aiMineruBaseUrl",
    "aiAllowedModels",
    "aiHostManifest",
    "aiRequestTimeoutMs",
    "readinessTimeoutMs",
    "probeIntervalMs",
    "processStopGraceMs",
    "buildCacheRoot",
    "cacheRoot",
    "buildCacheExportBytes",
    "trustedDependencyBuild",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail(`Launcher preview memuat field tidak dikenal: ${key}`);
  }
  const platformChannelName = requireString(input["platformChannelName"], "platformChannelName");
  const ppidChannelName = requireString(input["ppidChannelName"], "ppidChannelName");
  const aiChannelName = requireString(input["aiChannelName"], "aiChannelName");
  const channelNames = [platformChannelName, ppidChannelName, aiChannelName];
  if (
    channelNames.some((name) => !CHANNEL_NAME_PATTERN.test(name) || /jit|result/.test(name)) ||
    new Set(channelNames).size !== channelNames.length
  ) {
    fail("Nama kanal HTTP preview tidak valid");
  }
  const rawModels = input["aiAllowedModels"];
  if (!isUnknownArray(rawModels) || rawModels.length === 0) {
    fail("aiAllowedModels wajib berupa larik");
  }
  const aiAllowedModels: string[] = [];
  for (const model of rawModels) {
    if (
      typeof model !== "string" ||
      model.length === 0 ||
      model.length > 120 ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)
    ) {
      fail("Model AI yang diizinkan tidak valid");
    }
    aiAllowedModels.push(model);
  }
  const requireLoopbackHttp = (value: unknown, label: string): string => {
    const text = requireString(value, label);
    let parsed: URL;
    try {
      parsed = new URL(text);
    } catch {
      fail(`${label} tidak valid`);
    }
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port) {
      fail(`${label} wajib loopback HTTP`);
    }
    if (parsed.username || parsed.password || parsed.pathname !== "/") {
      fail(`${label} tidak valid`);
    }
    return parsed.origin;
  };
  const stateRoot = requireAbsolute(input["stateRoot"], "stateRoot");
  const workRoot = requireAbsolute(input["workRoot"], "workRoot");
  const rawBuildCacheRoot = input["buildCacheRoot"] ?? input["cacheRoot"];
  const buildCacheRoot =
    rawBuildCacheRoot === undefined || rawBuildCacheRoot === null
      ? undefined
      : validateCacheRootPolicy(rawBuildCacheRoot, {
          forbiddenPaths: [
            "/mnt/model-storage/production",
            "/mnt/model-storage/research",
            "/mnt/model-storage/ci-cache",
            "/srv/production",
          ],
        });
  if (
    input["buildCacheRoot"] !== undefined &&
    input["cacheRoot"] !== undefined &&
    normalizeCacheRootPath(input["buildCacheRoot"], "buildCacheRoot") !==
      normalizeCacheRootPath(input["cacheRoot"], "cacheRoot")
  ) {
    fail("buildCacheRoot dan cacheRoot launcher preview bertentangan");
  }
  if (
    buildCacheRoot !== undefined &&
    (pathInside(workRoot, buildCacheRoot) || pathInside(buildCacheRoot, workRoot))
  ) {
    fail("cacheRoot launcher preview tidak boleh bertumpang tindih dengan workRoot");
  }
  if (
    buildCacheRoot !== undefined &&
    (buildCacheRoot === stateRoot ||
      pathInside(stateRoot, buildCacheRoot) ||
      pathInside(buildCacheRoot, stateRoot))
  ) {
    fail("cacheRoot launcher preview tidak boleh bertumpang tindih dengan stateRoot");
  }
  const trustedDependencyBuild = input["trustedDependencyBuild"];
  if (
    (trustedDependencyBuild !== undefined && typeof trustedDependencyBuild !== "boolean") ||
    (trustedDependencyBuild === true && buildCacheRoot === undefined)
  ) {
    fail("trustedDependencyBuild membutuhkan nilai boolean dan root cache yang valid");
  }
  return {
    schemaVersion: 1,
    stateRoot,
    workRoot,
    qemuBinary: requireAbsolute(input["qemuBinary"], "qemuBinary"),
    qemuBinarySha256: requireSha256(input["qemuBinarySha256"], "qemuBinarySha256"),
    guestImage: requireAbsolute(input["guestImage"], "guestImage"),
    guestImageSha256: requireSha256(input["guestImageSha256"], "guestImageSha256"),
    qemuImgBinary: requireAbsolute(input["qemuImgBinary"], "qemuImgBinary"),
    privateChannelSocketDir: requireAbsolute(
      input["privateChannelSocketDir"],
      "privateChannelSocketDir",
    ),
    platformChannelName,
    ppidChannelName,
    aiChannelName,
    platformTarget: requireHttpUrl(input["platformTarget"], "platformTarget", true),
    ppidTarget: requireHttpUrl(input["ppidTarget"], "ppidTarget", true),
    platformHealthUrl: requireHttpUrl(input["platformHealthUrl"], "platformHealthUrl", true),
    ppidHealthUrl: requireHttpUrl(input["ppidHealthUrl"], "ppidHealthUrl", true),
    aiOllamaBaseUrl: requireLoopbackHttp(input["aiOllamaBaseUrl"], "aiOllamaBaseUrl"),
    aiRerankBaseUrl: requireLoopbackHttp(input["aiRerankBaseUrl"], "aiRerankBaseUrl"),
    aiMineruBaseUrl: requireLoopbackHttp(input["aiMineruBaseUrl"], "aiMineruBaseUrl"),
    aiAllowedModels,
    ...(input["aiHostManifest"] !== undefined
      ? { aiHostManifest: requireAbsolute(input["aiHostManifest"], "aiHostManifest") }
      : {}),
    aiRequestTimeoutMs: requirePositiveInteger(input["aiRequestTimeoutMs"], "aiRequestTimeoutMs"),
    readinessTimeoutMs: requirePositiveInteger(input["readinessTimeoutMs"], "readinessTimeoutMs"),
    probeIntervalMs: requirePositiveInteger(input["probeIntervalMs"], "probeIntervalMs"),
    processStopGraceMs: requirePositiveInteger(input["processStopGraceMs"], "processStopGraceMs"),
    ...(buildCacheRoot !== undefined ? { buildCacheRoot } : {}),
    ...(trustedDependencyBuild !== undefined ? { trustedDependencyBuild } : {}),
    ...(input["buildCacheExportBytes"] !== undefined
      ? {
          buildCacheExportBytes: requirePositiveInteger(
            input["buildCacheExportBytes"],
            "buildCacheExportBytes",
          ),
        }
      : {}),
  };
}

export function loadPreviewHostLauncherConfig(file: string): PreviewHostLauncherConfig {
  const parsed: unknown = JSON.parse(
    readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, ""),
  );
  return validatePreviewHostLauncherConfig(parsed);
}

export function buildPreviewVmSpec(input: {
  config: PreviewHostLauncherConfig;
  contract: PreviewContract;
  session: PreviewSession;
}): PreviewVmSpec {
  const { config, contract, session } = input;
  if (session.kind !== "preview" || session.prNumber === null) {
    fail("Runtime preview hanya menerima sesi preview PR");
  }
  if (!/^[0-9a-f]{40}$/.test(session.candidateSha)) fail("SHA kandidat preview tidak valid");
  if (!Number.isSafeInteger(session.generation) || session.generation <= 0) {
    fail("Generasi sesi preview tidak valid");
  }
  if (config.qemuBinary === config.guestImage) fail("Konfigurasi image preview tidak valid");
  const platformHostname = previewPlatformHostname(contract, session.prNumber);
  const ppidHostname = previewPpidHostname(contract, session.prNumber);
  if (
    !isValidHostname(platformHostname, { requireAlphaTld: true }) ||
    !isValidHostname(ppidHostname, { requireAlphaTld: true })
  ) {
    fail("Hostname preview tidak valid");
  }
  const environment = previewEnvironmentName(contract, session.prNumber);
  const vmName = `gemastik-preview-${String(session.prNumber)}-${String(session.generation)}-${session.candidateSha.slice(0, 8)}`;
  if (!VM_NAME_PATTERN.test(vmName)) fail("Nama VM preview tidak valid");
  const runtimeDir = safeJoin(config.workRoot, vmName);
  const overlayPath = safeJoin(runtimeDir, "overlay.qcow2");
  const logPath = safeJoin(runtimeDir, "qemu.log");
  const buildCacheExportPath =
    config.buildCacheRoot === undefined ? null : safeJoin(runtimeDir, "cache-export.raw");
  const platformSocketPath = safeJoin(
    config.privateChannelSocketDir,
    `${vmName}-${config.platformChannelName}.sock`,
  );
  const ppidSocketPath = safeJoin(
    config.privateChannelSocketDir,
    `${vmName}-${config.ppidChannelName}.sock`,
  );
  const aiSocketPath = safeJoin(
    config.privateChannelSocketDir,
    `${vmName}-${config.aiChannelName}.sock`,
  );
  if (
    !pathInside(config.workRoot, runtimeDir) ||
    !pathInside(config.privateChannelSocketDir, platformSocketPath) ||
    !pathInside(config.privateChannelSocketDir, ppidSocketPath) ||
    !pathInside(config.privateChannelSocketDir, aiSocketPath)
  ) {
    fail("Path runtime preview keluar dari ruang yang diizinkan");
  }
  return {
    schemaVersion: 1,
    kind: "preview-vm",
    runKey: `preview-${String(session.repositoryId)}-${String(session.prNumber)}-${session.candidateSha.slice(0, 12)}-${String(session.generation)}`,
    vmName,
    sessionId: session.id,
    generation: session.generation,
    repositoryId: session.repositoryId,
    prNumber: session.prNumber,
    candidateSha: session.candidateSha,
    baseSha: session.baseSha,
    environment,
    platformHostname,
    ppidHostname,
    cpus: contract.vmProfile.cpus,
    memoryMiB: contract.vmProfile.memoryMiB,
    diskGiB: contract.vmProfile.diskGiB,
    guestImage: config.guestImage,
    guestImageSha256: config.guestImageSha256,
    overlayPath,
    runtimeDir,
    logPath,
    disposable: true,
    privileged: false,
    hostMounts: [],
    cacheMounts: [],
    dockerSocket: false,
    jitChannel: false,
    buildCacheExportPath,
    network: {
      mode: "isolated-preview",
      hostNetwork: false,
      productionLan: false,
      egress: "restricted",
      privateHttpChannel: {
        platformChannelName: config.platformChannelName,
        ppidChannelName: config.ppidChannelName,
        aiChannelName: config.aiChannelName,
        platformSocketPath,
        ppidSocketPath,
        aiSocketPath,
      },
    },
  };
}

export function validatePreviewVmSpec(input: unknown): { ok: boolean; errors: string[] } {
  if (!isRecord(input)) return { ok: false, errors: ["Spesifikasi VM preview wajib objek"] };
  const errors: string[] = [];
  if (input["schemaVersion"] !== 1) errors.push("schemaVersion VM preview wajib 1");
  if (input["kind"] !== "preview-vm") errors.push("kind VM preview tidak dikenal");
  if (input["disposable"] !== true) errors.push("VM preview wajib disposable");
  if (input["privileged"] !== false) errors.push("VM preview tidak boleh privileged");
  if (input["dockerSocket"] !== false)
    errors.push("VM preview tidak boleh memakai socket Docker host");
  if (input["jitChannel"] !== false) errors.push("VM preview tidak boleh memiliki kanal JIT");
  if (!Array.isArray(input["hostMounts"]) || input["hostMounts"].length > 0) {
    errors.push("VM preview tidak boleh memiliki host mount");
  }
  if (!Array.isArray(input["cacheMounts"]) || input["cacheMounts"].length > 0) {
    errors.push("VM preview tidak boleh memiliki cache mount yang dapat ditulis");
  }
  const exportPath = input["buildCacheExportPath"];
  if (exportPath !== undefined && exportPath !== null) {
    if (typeof exportPath !== "string" || !path.isAbsolute(exportPath)) {
      errors.push("Path ekspor cache preview tidak valid");
    } else if (
      typeof input["runtimeDir"] === "string" &&
      (!pathInside(input["runtimeDir"], exportPath) || exportPath === input["runtimeDir"])
    ) {
      errors.push("Path ekspor cache preview keluar dari runtimeDir");
    }
  }
  const network = input["network"];
  if (!isRecord(network)) {
    errors.push("network VM preview wajib ada");
  } else {
    if (network["mode"] !== "isolated-preview") errors.push("network.mode tidak valid");
    if (network["hostNetwork"] !== false) errors.push("network.hostNetwork wajib false");
    if (network["productionLan"] !== false) errors.push("network.productionLan wajib false");
    if (network["egress"] !== "restricted") errors.push("network.egress wajib restricted");
    const channel = network["privateHttpChannel"];
    if (!isRecord(channel)) {
      errors.push("privateHttpChannel wajib ada");
    } else {
      const names = [
        channel["platformChannelName"],
        channel["ppidChannelName"],
        channel["aiChannelName"],
      ];
      for (const name of names) {
        if (
          typeof name !== "string" ||
          !CHANNEL_NAME_PATTERN.test(name) ||
          /jit|result/.test(name)
        ) {
          errors.push("Nama kanal HTTP privat preview tidak valid");
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export function buildPreviewQemuArgs(input: {
  config: PreviewHostLauncherConfig;
  spec: PreviewVmSpec;
  seedManifestSha256?: string | undefined;
}): string[] {
  const { config, spec } = input;
  const validation = validatePreviewVmSpec(spec);
  if (!validation.ok) fail(`Spesifikasi VM preview tidak valid: ${validation.errors.join("; ")}`);
  const egressLogPath = safeJoin(spec.runtimeDir, "egress-proxy.log");
  const args: string[] = [
    "-name",
    spec.vmName,
    "-machine",
    "q35,accel=kvm",
    "-cpu",
    "host",
    "-smp",
    String(spec.cpus),
    "-m",
    String(spec.memoryMiB),
    "-no-reboot",
    "-boot",
    "order=c",
    "-display",
    "none",
    "-serial",
    `file:${spec.logPath}.serial`,
    "-monitor",
    "none",
    "-sandbox",
    "on",
    "-drive",
    `file=${spec.overlayPath},format=qcow2,if=none,id=gemastik-root`,
    "-device",
    "virtio-blk-pci,drive=gemastik-root,bootindex=0,serial=gemastik-root",
    "-netdev",
    `user,id=preview-net,restrict=on,ipv4=on,ipv6=off,guestfwd=tcp:10.0.2.100:3128-cmd:${egressProxyCommand(egressLogPath)}`,
    "-device",
    "virtio-net-pci,netdev=preview-net",
    "-device",
    "virtio-rng-pci",
    "-device",
    "virtio-serial-pci",
    "-chardev",
    `socket,id=preview-platform,path=${spec.network.privateHttpChannel.platformSocketPath},server=on,wait=off`,
    "-device",
    `virtserialport,chardev=preview-platform,name=${config.platformChannelName}`,
    "-chardev",
    `socket,id=preview-ppid,path=${spec.network.privateHttpChannel.ppidSocketPath},server=on,wait=off`,
    "-device",
    `virtserialport,chardev=preview-ppid,name=${config.ppidChannelName}`,
    "-chardev",
    `socket,id=preview-ai,path=${spec.network.privateHttpChannel.aiSocketPath},server=on,wait=off`,
    "-device",
    `virtserialport,chardev=preview-ai,name=${config.aiChannelName}`,
    "-chardev",
    `socket,id=preview-build-control,path=${buildControlSocketPath(spec)},server=on,wait=off`,
    "-device",
    "virtserialport,chardev=preview-build-control,name=preview-build-control",
  ];
  if (input.seedManifestSha256 !== undefined) {
    if (!/^[0-9a-f]{64}$/.test(input.seedManifestSha256)) {
      fail("Digest manifest seed preview tidak valid");
    }
    const seedPath = safeJoin(spec.runtimeDir, "seed.raw");
    args.push(
      "-drive",
      `file=${seedPath},format=raw,if=none,id=gemastik-seed,readonly=on`,
      "-device",
      "virtio-blk-pci,drive=gemastik-seed,serial=gemastik-seed",
      "-fw_cfg",
      `name=opt/gemastik/preview-manifest-sha256,string=${input.seedManifestSha256}`,
    );
  }
  if (spec.buildCacheExportPath !== null) {
    args.push(
      "-drive",
      `file=${spec.buildCacheExportPath},format=raw,if=none,id=gemastik-cache-export`,
      "-device",
      "virtio-blk-pci,drive=gemastik-cache-export,serial=gemastik-export",
    );
  }
  return args;
}

function markerPath(runtimeDir: string): string {
  return safeJoin(runtimeDir, MARKER_FILE);
}

function buildControlSocketPath(spec: PreviewVmSpec): string {
  return safeJoin(spec.runtimeDir, "build-control.sock");
}

function egressSealFile(spec: PreviewVmSpec): string {
  return safeJoin(spec.runtimeDir, "egress.sealed");
}

function egressPidsDir(spec: PreviewVmSpec): string {
  return safeJoin(spec.runtimeDir, "egress-pids");
}

function egressAllowlistFile(config: PreviewHostLauncherConfig): string {
  return path.join(path.dirname(config.stateRoot), "config", "preview-egress-allowlist.json");
}

function egressProxyCommand(logPath: string): string {
  const script = realpathSync(fileURLToPath(new URL("./preview-egress.ts", import.meta.url)));
  return buildEgressGuestfwdCommand({
    nodePath: process.execPath,
    scriptPath: script,
    logPath,
  });
}

function readMarker(runtimeDir: string): PreviewRunMarker | null {
  const file = markerPath(runtimeDir);
  if (!existsSync(file)) return null;
  const raw: unknown = readJsonFile(file);
  if (
    !isRecord(raw) ||
    raw["schemaVersion"] !== 1 ||
    typeof raw["vmName"] !== "string" ||
    typeof raw["runKey"] !== "string" ||
    typeof raw["sessionId"] !== "number" ||
    typeof raw["generation"] !== "number" ||
    typeof raw["repositoryId"] !== "number" ||
    typeof raw["prNumber"] !== "number" ||
    typeof raw["candidateSha"] !== "string" ||
    typeof raw["pid"] !== "number" ||
    typeof raw["overlayPath"] !== "string" ||
    typeof raw["createdAt"] !== "string"
  ) {
    fail("Marker runtime preview rusak");
  }
  return {
    schemaVersion: 1,
    vmName: raw["vmName"],
    runKey: raw["runKey"],
    sessionId: raw["sessionId"],
    generation: raw["generation"],
    repositoryId: raw["repositoryId"],
    prNumber: raw["prNumber"],
    candidateSha: raw["candidateSha"],
    pid: raw["pid"],
    overlayPath: raw["overlayPath"],
    createdAt: raw["createdAt"],
  };
}

function writeMarker(runtimeDir: string, marker: PreviewRunMarker): void {
  atomicWriteJson(markerPath(runtimeDir), marker, 0o600);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

function createDefaultProcessController(): PreviewProcessController {
  return {
    spawn(input) {
      return new Promise((resolve, reject) => {
        let logFd: number | undefined;
        try {
          logFd = openSync(input.logPath, "a", 0o600);
          const child = spawnProcess(input.command, [...input.args], {
            detached: false,
            shell: false,
            windowsHide: true,
            stdio: ["ignore", logFd, logFd],
            env: input.env ?? process.env,
          });
          if (typeof child.pid !== "number") {
            reject(new Error("QEMU preview tidak memperoleh PID"));
            return;
          }
          child.once("error", (error) => {
            reject(error);
          });
          resolve({ pid: child.pid });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        } finally {
          if (logFd !== undefined) closeSync(logFd);
        }
      });
    },
    async stop(pid, graceMs) {
      if (!isPidAlive(pid)) return true;
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        return !isPidAlive(pid);
      }
      const deadline = Date.now() + graceMs;
      while (Date.now() < deadline) {
        if (!isPidAlive(pid)) return true;
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 100);
        });
      }
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        return !isPidAlive(pid);
      }
      return !isPidAlive(pid);
    },
    isAlive: isPidAlive,
  };
}

async function createOverlayWithQemuImg(input: {
  baseImage: string;
  overlayPath: string;
  qemuImgBinary: string;
  diskGiB: number;
}): Promise<void> {
  const execFileAsync = promisify(execFile);
  await execFileAsync(
    input.qemuImgBinary,
    ["create", "-f", "qcow2", "-F", "qcow2", "-b", input.baseImage, input.overlayPath],
    { windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 },
  );
  await execFileAsync(
    input.qemuImgBinary,
    ["resize", input.overlayPath, `${String(input.diskGiB)}G`],
    { windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 },
  );
}

export async function probeProxyIdentity(input: {
  hostname: string;
  target: string;
}): Promise<unknown> {
  try {
    const target = new URL(input.target);
    const port = Number.parseInt(target.port, 10);
    if (
      target.protocol !== "http:" ||
      target.hostname !== "127.0.0.1" ||
      target.username !== "" ||
      target.password !== "" ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      return null;
    }
    return await new Promise<unknown>((resolve) => {
      let settled = false;
      const finish = (value: unknown): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const request = httpRequest(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api/preview/identity",
          method: "GET",
          headers: {
            host: input.hostname,
            "x-forwarded-host": input.hostname,
          },
          timeout: 5_000,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
          });
          response.on("end", () => {
            if (response.statusCode !== 200) {
              finish(null);
              return;
            }
            try {
              finish(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown);
            } catch {
              finish(null);
            }
          });
          response.on("error", () => {
            finish(null);
          });
        },
      );
      request.on("timeout", () => {
        request.destroy();
        finish(null);
      });
      request.on("error", () => {
        finish(null);
      });
      request.end();
    });
  } catch {
    return null;
  }
}

function createDefaultProbes(): PreviewRuntimeProbes {
  async function probeUrl(url: string): Promise<unknown> {
    try {
      const parsedUrl = new URL(url);
      if (
        parsedUrl.protocol !== "http:" ||
        parsedUrl.hostname !== "127.0.0.1" ||
        parsedUrl.username !== "" ||
        parsedUrl.password !== "" ||
        parsedUrl.pathname !== "/api/health" ||
        parsedUrl.search !== "" ||
        parsedUrl.hash !== ""
      ) {
        return null;
      }
      const port = parsedUrl.port;
      if (port !== "19190" && port !== "19191") return null;
      const fixedUrl =
        port === "19190"
          ? "http://127.0.0.1:19190/api/health"
          : "http://127.0.0.1:19191/api/health";
      const response = await fetch(fixedUrl, {
        method: "GET",
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return null;
      const text = await response.text();
      try {
        const parsed: unknown = JSON.parse(text);
        return parsed;
      } catch {
        return null;
      }
    } catch {
      return null;
    }
  }
  return {
    async check({ session, spec, config }) {
      const platformBody = await probeUrl(config.platformHealthUrl);
      const ppidBody = await probeUrl(config.ppidHealthUrl);
      const identity = await probeProxyIdentity({
        hostname: spec.platformHostname,
        target: config.platformTarget,
      });
      const ingressIdentityVerified =
        isRecord(identity) &&
        identity["sessionId"] === session.id &&
        identity["generation"] === session.generation &&
        identity["repositoryId"] === session.repositoryId &&
        identity["prNumber"] === session.prNumber &&
        identity["hostname"] === spec.platformHostname;
      return {
        platformHealthy: isRecord(platformBody),
        ppidHealthy: isRecord(ppidBody),
        ingressIdentityVerified,
      };
    },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function sleepAbortable(
  ms: number,
  signal: AbortSignal | undefined,
  fallback: (ms: number) => Promise<void>,
): Promise<void> {
  if (signal === undefined) return fallback(ms);
  if (signal.aborted) return Promise.reject(new Error("Provisioning preview dibatalkan"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("Provisioning preview dibatalkan"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createIsolatedPreviewRuntimeAdapter(
  options: IsolatedPreviewRuntimeOptions,
): PreviewRuntimeAdapter {
  const config = options.config;
  const now = options.now ?? (() => new Date());
  const processController = options.processController ?? createDefaultProcessController();
  const probes = options.probes ?? createDefaultProbes();
  const startChannelBridge = options.startChannelBridge ?? startPreviewChannelBridge;
  const startAiGateway = options.startAiGateway ?? startPreviewAiGateway;
  const resolveHostAi = options.resolveHostAi ?? resolvePreviewHostAiFromArchive;
  const aiGateways = new Map<string, PreviewAiGateway>();
  const candidateAiRuntimes = new Map<string, PreviewCandidateAiRuntimeHandle>();
  const egressControls = new Map<string, PreviewEgressControl>();
  const startEgressControl = options.startEgressControl ?? startPreviewEgressControl;
  const sourceProvider = options.sourceProvider ?? defaultPreviewSourceProvider;
  const createSeedDisk = options.createSeedDisk ?? createPreviewSeedDisk;
  const bridges = new Map<string, { platform: PreviewChannelBridge; ppid: PreviewChannelBridge }>();
  const createOverlay = options.createOverlay ?? createOverlayWithQemuImg;
  const sleep = options.sleep ?? sleepDefault;
  const cacheHandles = new Map<string, PreviewBuildCacheHandle>();

  function cacheKeyForSpec(spec: PreviewVmSpec): string {
    return `${String(spec.sessionId)}:${String(spec.generation)}`;
  }

  function finalizeCacheForSpec(spec: PreviewVmSpec): void {
    if (config.buildCacheRoot === undefined) return;
    const key = cacheKeyForSpec(spec);
    let handle = cacheHandles.get(key);
    if (handle === undefined) {
      try {
        handle =
          resumePreviewBuildCache({
            cacheRoot: config.buildCacheRoot,
            workspaceDir: safeJoin(spec.runtimeDir, "build-cache"),
            repositoryId: spec.repositoryId,
            pullNumber: spec.prNumber,
            sessionId: spec.sessionId,
            generation: spec.generation,
            candidateSha: spec.candidateSha,
          }) ?? undefined;
      } catch {
        handle = undefined;
      }
    }
    if (handle !== undefined) {
      try {
        if (spec.buildCacheExportPath !== null && existsSync(spec.buildCacheExportPath)) {
          handle.importExport(spec.buildCacheExportPath);
        }
      } catch {
        void 0;
      } finally {
        handle.cleanup();
        cacheHandles.delete(key);
      }
      return;
    }
    try {
      releasePreviewBuildCacheLeases(
        config.buildCacheRoot,
        previewBuildCacheRunId({
          repositoryId: spec.repositoryId,
          pullNumber: spec.prNumber,
          sessionId: spec.sessionId,
          generation: spec.generation,
        }),
      );
    } catch {
      void 0;
    }
  }

  function verifyFileDigest(file: string, expectedSha256: string, label: string): void {
    if (!existsSync(file)) throw new Error(`${label} tidak ditemukan`);
    const stat = statSync(file);
    if (!stat.isFile()) throw new Error(`${label} harus berupa berkas reguler`);
    const actual = sha256File(file);
    if (actual !== expectedSha256) throw new Error(`Digest ${label} tidak cocok dengan pin`);
  }

  function channelSocketPaths(spec: PreviewVmSpec): string[] {
    return [
      spec.network.privateHttpChannel.platformSocketPath,
      spec.network.privateHttpChannel.ppidSocketPath,
      spec.network.privateHttpChannel.aiSocketPath,
    ];
  }

  function removeChannelSockets(spec: PreviewVmSpec): string[] {
    const residue: string[] = [];
    for (const socketPath of channelSocketPaths(spec)) {
      try {
        if (existsSync(socketPath)) rmSync(socketPath, { force: true });
        if (existsSync(socketPath)) residue.push(`socket:${socketPath}`);
      } catch {
        residue.push(`socket:${socketPath}`);
      }
    }
    return residue;
  }

  async function stopProcessAndCleanup(input: {
    runtimeDir: string;
    overlayPath: string;
    pid: number;
    spec: PreviewVmSpec;
  }): Promise<PreviewStopResult> {
    const stopped = await processController.stop(input.pid, config.processStopGraceMs);
    if (!stopped || processController.isAlive(input.pid)) {
      return {
        ok: false,
        verifiedEmpty: false,
        residue: [`process:${String(input.pid)}`],
        protectedIntact: true,
      };
    }
    finalizeCacheForSpec(input.spec);
    rmSync(input.runtimeDir, { recursive: true, force: true });
    if (existsSync(input.overlayPath) && !pathInside(input.runtimeDir, input.overlayPath)) {
      rmSync(input.overlayPath, { force: true });
    }
    const residue: string[] = removeChannelSockets(input.spec);
    if (existsSync(input.runtimeDir)) residue.push(`directory:${input.runtimeDir}`);
    if (residue.length > 0) {
      return { ok: false, verifiedEmpty: false, residue, protectedIntact: true };
    }
    return { ok: true, verifiedEmpty: true, residue: [], protectedIntact: true };
  }

  async function closeBridges(key: string): Promise<string[]> {
    const errors: string[] = [];
    const active = bridges.get(key);
    if (active) {
      bridges.delete(key);
      await active.platform.close().catch((error: unknown) => {
        errors.push(`bridge-platform:${errorText(error)}`);
      });
      await active.ppid.close().catch((error: unknown) => {
        errors.push(`bridge-ppid:${errorText(error)}`);
      });
    }
    const gateway = aiGateways.get(key);
    if (gateway) {
      aiGateways.delete(key);
      await gateway.close().catch((error: unknown) => {
        errors.push(`gateway-ai:${errorText(error)}`);
      });
    }
    const candidateAi = candidateAiRuntimes.get(key);
    if (candidateAi) {
      candidateAiRuntimes.delete(key);
      await candidateAi.close().catch((error: unknown) => {
        errors.push(`candidate-ai:${errorText(error)}`);
      });
    }
    const egress = egressControls.get(key);
    if (egress) {
      egressControls.delete(key);
      await egress.close().catch((error: unknown) => {
        errors.push(`egress-control:${errorText(error)}`);
      });
    }
    return errors;
  }

  async function cleanupFailedStart(
    spec: PreviewVmSpec,
    pid: number | null,
    bridgeKey: string,
  ): Promise<string[]> {
    const residue: string[] = [...(await closeBridges(bridgeKey))];
    if (pid !== null) {
      const stopped = await processController.stop(pid, config.processStopGraceMs);
      if (!stopped || processController.isAlive(pid)) {
        residue.push(`process:${String(pid)}`);
        return residue;
      }
    }
    finalizeCacheForSpec(spec);
    rmSync(spec.runtimeDir, { recursive: true, force: true });
    if (existsSync(spec.overlayPath) && !pathInside(spec.runtimeDir, spec.overlayPath)) {
      rmSync(spec.overlayPath, { force: true });
    }
    residue.push(...removeChannelSockets(spec));
    if (existsSync(spec.runtimeDir)) residue.push(`directory:${spec.runtimeDir}`);
    return residue;
  }

  return {
    async start(input: PreviewStartInput): Promise<PreviewStartResult> {
      if (input.session.kind !== "preview") {
        return {
          ok: false,
          platformHealthy: false,
          ppidHealthy: false,
          ingressIdentityVerified: false,
          failureReason: "Runtime preview hanya untuk sesi preview",
        };
      }
      const signal = input.signal;
      const throwIfAborted = (): void => {
        if (signal?.aborted === true) {
          throw new Error("Provisioning preview dibatalkan");
        }
      };
      if (signal?.aborted === true) {
        return {
          ok: false,
          platformHealthy: false,
          ppidHealthy: false,
          ingressIdentityVerified: false,
          failureReason: "Provisioning preview dibatalkan",
          residue: [],
        };
      }
      const snapshot = readPreviewHostLock(config.stateRoot);
      if (
        !existsSync(input.hostLock.lockFile) ||
        !previewLockMatchesSession(snapshot, input.session) ||
        snapshot === null ||
        snapshot.runKey !== input.hostLock.runKey ||
        snapshot.owner !== input.hostLock.owner
      ) {
        return {
          ok: false,
          platformHealthy: false,
          ppidHealthy: false,
          ingressIdentityVerified: false,
          failureReason: "Kepemilikan kunci host preview tidak cocok",
        };
      }
      let spec: PreviewVmSpec;
      try {
        spec = buildPreviewVmSpec({
          config,
          contract: input.contract,
          session: input.session,
        });
        verifyFileDigest(config.qemuBinary, config.qemuBinarySha256, "binary QEMU");
        verifyFileDigest(config.guestImage, config.guestImageSha256, "image guest preview");
      } catch (error) {
        return {
          ok: false,
          platformHealthy: false,
          ppidHealthy: false,
          ingressIdentityVerified: false,
          failureReason: errorText(error),
        };
      }
      const sessionRuntimeKey = `${String(input.session.id)}:${String(input.session.generation)}`;
      let spawnPid: number | null = null;
      let candidateAiHandle: PreviewCandidateAiRuntimeHandle | undefined;
      let platformTarget: string;
      let ppidTarget: string;
      try {
        if (existsSync(spec.runtimeDir)) {
          throw new Error("Direktori runtime preview sudah ada");
        }
        mkdirSync(spec.runtimeDir, { recursive: true, mode: 0o700 });
        mkdirSync(egressPidsDir(spec), { recursive: true, mode: 0o700 });
        mkdirSync(config.privateChannelSocketDir, { recursive: true, mode: 0o700 });
        const exportBytes = config.buildCacheExportBytes ?? DEFAULT_PREVIEW_CACHE_EXPORT_BYTES;
        if (config.buildCacheRoot !== undefined) {
          assertPreviewCacheCapacity(
            config.buildCacheRoot,
            spec.runtimeDir,
            spec.diskGiB,
            exportBytes,
            true,
          );
        }
        if (spec.buildCacheExportPath !== null) {
          const exportFd = openSync(spec.buildCacheExportPath, "w", 0o600);
          try {
            ftruncateSync(exportFd, exportBytes);
          } finally {
            closeSync(exportFd);
          }
        }
        const marker: PreviewRunMarker = {
          schemaVersion: 1,
          vmName: spec.vmName,
          runKey: spec.runKey,
          sessionId: input.session.id,
          generation: input.session.generation,
          repositoryId: input.session.repositoryId,
          prNumber: spec.prNumber,
          candidateSha: spec.candidateSha,
          pid: 0,
          overlayPath: spec.overlayPath,
          createdAt: now().toISOString(),
        };
        writeMarker(spec.runtimeDir, marker);
        throwIfAborted();
        await createOverlay({
          baseImage: config.guestImage,
          overlayPath: spec.overlayPath,
          qemuImgBinary: config.qemuImgBinary,
          diskGiB: input.contract.vmProfile.diskGiB,
        });
        throwIfAborted();
        if (!existsSync(spec.overlayPath)) throw new Error("Overlay disk preview gagal dibuat");
        const source = await sourceProvider({
          repository: input.session.repository,
          prNumber: spec.prNumber,
          candidateSha: spec.candidateSha,
          workspaceDir: spec.runtimeDir,
        });
        let seed: PreviewSeedDiskResult;
        let cacheHandle: PreviewBuildCacheHandle | undefined;
        try {
          throwIfAborted();
          const hostAiManifestPath =
            config.aiHostManifest ??
            path.join(path.dirname(config.stateRoot), "config", "ai-host-manifest.json");
          const hostAiDecision = await resolveHostAi({
            manifestPath: hostAiManifestPath,
            archivePath: source.archivePath,
            workspaceDir: safeJoin(spec.runtimeDir, "ai-source-profile"),
          });
          if (hostAiDecision.ok && hostAiDecision.mode === "isolated-candidate") {
            throw new Error("Keputusan runtime AI kandidat tidak konsisten");
          }
          if (
            config.buildCacheRoot !== undefined &&
            spec.buildCacheExportPath !== null &&
            (hostAiDecision.ok || hostAiDecision.mode === "isolated-candidate")
          ) {
            const cacheOptions = {
              cacheRoot: config.buildCacheRoot,
              workspaceDir: safeJoin(spec.runtimeDir, "build-cache"),
              repositoryId: input.session.repositoryId,
              pullNumber: spec.prNumber,
              sessionId: input.session.id,
              generation: input.session.generation,
              candidateSha: spec.candidateSha,
              sourceArchivePath: source.archivePath,
              exportRawPath: spec.buildCacheExportPath,
            };
            cacheHandle =
              config.trustedDependencyBuild === true
                ? await preparePreviewBuildCacheWithTrustedDependencies({
                    ...cacheOptions,
                    trustedDependencyBuilder: {
                      qemuBinary: config.qemuBinary,
                      qemuBinarySha256: config.qemuBinarySha256,
                      builderImage: config.guestImage,
                      builderImageSha256: config.guestImageSha256,
                      qemuImgBinary: config.qemuImgBinary,
                      egressAllowlistFile: egressAllowlistFile(config),
                    },
                    lifecycleFile: safeJoin(spec.runtimeDir, "dependency-build-lifecycle.json"),
                    signal,
                  })
                : preparePreviewBuildCache(cacheOptions);
            cacheHandles.set(cacheKeyForSpec(spec), cacheHandle);
          }
          if (!hostAiDecision.ok) {
            if (
              hostAiDecision.mode === "isolated-candidate" &&
              options.candidateAiRuntime !== undefined &&
              hostAiDecision.profileKey !== undefined &&
              hostAiDecision.hostProfileKey !== undefined
            ) {
              if (
                !SHA256_PATTERN.test(hostAiDecision.profileKey) ||
                !SHA256_PATTERN.test(hostAiDecision.hostProfileKey) ||
                hostAiDecision.profileKey === hostAiDecision.hostProfileKey
              ) {
                throw new Error("Kunci profil runtime AI kandidat tidak valid");
              }
              throwIfAborted();
              const candidateWorkspaceDir = safeJoin(spec.runtimeDir, "candidate-ai");
              mkdirSync(candidateWorkspaceDir, { recursive: true, mode: 0o700 });
              const rawCandidateAiHandle = await options.candidateAiRuntime.start({
                sessionId: input.session.id,
                generation: input.session.generation,
                repositoryId: input.session.repositoryId,
                prNumber: spec.prNumber,
                candidateSha: spec.candidateSha,
                candidateProfileKey: hostAiDecision.profileKey,
                hostProfileKey: hostAiDecision.hostProfileKey,
                sourceArchivePath: source.archivePath,
                workspaceDir: candidateWorkspaceDir,
              });
              let validatedCandidateAiHandle: PreviewCandidateAiRuntimeHandle;
              try {
                validatedCandidateAiHandle = validatePreviewCandidateAiRuntimeHandle(
                  rawCandidateAiHandle,
                  {
                    forbiddenOrigins: [
                      config.aiOllamaBaseUrl,
                      config.aiRerankBaseUrl,
                      config.aiMineruBaseUrl,
                    ],
                  },
                );
              } catch (error) {
                await discardPreviewCandidateAiRuntimeHandle(rawCandidateAiHandle);
                throw error;
              }
              candidateAiHandle = validatedCandidateAiHandle;
              candidateAiRuntimes.set(sessionRuntimeKey, validatedCandidateAiHandle);
            } else {
              throw new Error(
                hostAiDecision.reason ??
                  "Layanan AI host tidak dapat dipakai karena manifest atau identitasnya tidak cocok",
              );
            }
          }
          throwIfAborted();
          seed = await createSeedDisk({
            contract: input.contract,
            repository: input.session.repository,
            prNumber: spec.prNumber,
            sessionId: input.session.id,
            generation: input.session.generation,
            candidateSha: spec.candidateSha,
            baseSha: input.session.baseSha,
            archivePath: source.archivePath,
            workspaceDir: spec.runtimeDir,
            ...(cacheHandle ? { buildCacheTarPath: cacheHandle.archivePath } : {}),
          });
        } finally {
          await source.cleanup().catch(() => undefined);
        }
        throwIfAborted();
        if (config.buildCacheRoot !== undefined) {
          assertPreviewCacheCapacity(
            config.buildCacheRoot,
            spec.runtimeDir,
            spec.diskGiB,
            exportBytes,
            false,
          );
        }
        const allowlistFile = egressAllowlistFile(config);
        try {
          loadPreviewEgressAllowlist(allowlistFile);
        } catch (error) {
          throw new Error(
            `Allowlist egress preview tidak valid: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        const args = buildPreviewQemuArgs({
          config,
          spec,
          seedManifestSha256: seed.manifestSha256,
        });
        const egressLogPath = safeJoin(spec.runtimeDir, "egress-proxy.log");
        writeFileSync(egressLogPath, "", { mode: 0o600 });
        const spawned = await processController.spawn({
          command: config.qemuBinary,
          args,
          logPath: spec.logPath,
          env: {
            ...process.env,
            GEMASTIK_EGRESS_ALLOWLIST: allowlistFile,
            GEMASTIK_EGRESS_SEAL: egressSealFile(spec),
            GEMASTIK_EGRESS_PIDS: egressPidsDir(spec),
            GEMASTIK_EGRESS_LOG: egressLogPath,
          },
        });
        if (!Number.isSafeInteger(spawned.pid) || spawned.pid <= 1) {
          throw new Error("PID QEMU preview tidak valid");
        }
        spawnPid = spawned.pid;
        writeMarker(spec.runtimeDir, { ...marker, pid: spawned.pid });
        throwIfAborted();
        const bridgeKey = sessionRuntimeKey;
        const egressControl = await startEgressControl({
          socketPath: buildControlSocketPath(spec),
          sealFile: egressSealFile(spec),
          pidDir: egressPidsDir(spec),
          readyTimeoutMs: config.readinessTimeoutMs,
        });
        egressControls.set(bridgeKey, egressControl);
        throwIfAborted();
        const platformBridge = await startChannelBridge({
          channelSocketPath: spec.network.privateHttpChannel.platformSocketPath,
          listenUrl: config.platformTarget,
          readyTimeoutMs: config.readinessTimeoutMs,
        });
        const ppidBridge = await startChannelBridge({
          channelSocketPath: spec.network.privateHttpChannel.ppidSocketPath,
          listenUrl: config.ppidTarget,
          readyTimeoutMs: config.readinessTimeoutMs,
        }).catch(async (error: unknown) => {
          await platformBridge.close().catch(() => undefined);
          throw error;
        });
        bridges.set(bridgeKey, { platform: platformBridge, ppid: ppidBridge });
        platformTarget = platformBridge.target;
        ppidTarget = ppidBridge.target;
        throwIfAborted();
        const aiGateway = await startAiGateway({
          channelSocketPath: spec.network.privateHttpChannel.aiSocketPath,
          sessionId: input.session.id,
          generation: input.session.generation,
          ollamaBaseUrl: config.aiOllamaBaseUrl,
          rerankBaseUrl: candidateAiHandle?.rerankBaseUrl ?? config.aiRerankBaseUrl,
          mineruBaseUrl: candidateAiHandle?.mineruBaseUrl ?? config.aiMineruBaseUrl,
          allowedModels: config.aiAllowedModels,
          maxBodyBytes: 100 * 1024 * 1024,
          requestTimeoutMs: config.aiRequestTimeoutMs,
        });
        aiGateways.set(bridgeKey, aiGateway);
        throwIfAborted();
        const deadline = now().getTime() + config.readinessTimeoutMs;
        for (;;) {
          throwIfAborted();
          if (!processController.isAlive(spawned.pid)) {
            throw new Error("QEMU preview berhenti sebelum siap");
          }
          let probe: PreviewReadinessProbeResult;
          try {
            probe = await probes.check({
              session: input.session,
              spec,
              config,
              contract: input.contract,
            });
          } catch {
            probe = {
              platformHealthy: false,
              ppidHealthy: false,
              ingressIdentityVerified: false,
            };
          }
          if (probe.platformHealthy && probe.ppidHealthy && probe.ingressIdentityVerified) {
            throwIfAborted();
            if (!existsSync(egressSealFile(spec))) {
              throw new Error("Egress build preview belum dicabut sebelum runtime dimulai");
            }
            return {
              ok: true,
              platformHealthy: true,
              ppidHealthy: true,
              ingressIdentityVerified: true,
              platformTarget,
              ppidTarget,
            };
          }
          if (now().getTime() >= deadline) {
            const reason = `Readiness preview gagal: platform=${String(probe.platformHealthy)} ppid=${String(probe.ppidHealthy)} ingress=${String(probe.ingressIdentityVerified)}`;
            const residue = await cleanupFailedStart(spec, spawned.pid, bridgeKey);
            return {
              ok: false,
              platformHealthy: probe.platformHealthy,
              ppidHealthy: probe.ppidHealthy,
              ingressIdentityVerified: probe.ingressIdentityVerified,
              failureReason: reason,
              residue,
            };
          }
          await sleepAbortable(config.probeIntervalMs, signal, sleep);
        }
      } catch (error) {
        const residue = await cleanupFailedStart(spec, spawnPid, sessionRuntimeKey);
        return {
          ok: false,
          platformHealthy: false,
          ppidHealthy: false,
          ingressIdentityVerified: false,
          failureReason: errorText(error),
          residue,
        };
      }
    },

    async stop(input: PreviewStopInput): Promise<PreviewStopResult> {
      if (input.session.kind !== "preview" || input.session.prNumber === null) {
        return {
          ok: false,
          verifiedEmpty: false,
          residue: ["session:bukan-preview"],
          protectedIntact: true,
        };
      }
      let spec: PreviewVmSpec;
      try {
        spec = buildPreviewVmSpec({
          config,
          contract: input.contract,
          session: input.session,
        });
      } catch (error) {
        return {
          ok: false,
          verifiedEmpty: false,
          residue: [errorText(error)],
          protectedIntact: true,
        };
      }
      const sessionRuntimeKey = `${String(input.session.id)}:${String(input.session.generation)}`;
      if (!existsSync(spec.runtimeDir)) {
        const bridgeResidue = await closeBridges(sessionRuntimeKey);
        const residue = [...bridgeResidue, ...removeChannelSockets(spec)];
        return {
          ok: residue.length === 0,
          verifiedEmpty: residue.length === 0,
          residue,
          protectedIntact: true,
        };
      }
      let marker: PreviewRunMarker | null;
      try {
        marker = readMarker(spec.runtimeDir);
      } catch (error) {
        return {
          ok: false,
          verifiedEmpty: false,
          residue: [errorText(error)],
          protectedIntact: true,
        };
      }
      if (marker === null) {
        return {
          ok: false,
          verifiedEmpty: false,
          residue: [`marker:${spec.runtimeDir}`],
          protectedIntact: true,
        };
      }
      if (
        marker.sessionId !== input.session.id ||
        marker.generation !== input.session.generation ||
        marker.candidateSha !== input.session.candidateSha
      ) {
        return {
          ok: false,
          verifiedEmpty: false,
          residue: [`marker-mismatch:${marker.vmName}`],
          protectedIntact: true,
        };
      }
      const bridgeResidue = await closeBridges(sessionRuntimeKey);
      const socketResidueBefore = removeChannelSockets(spec);
      if (marker.pid <= 1) {
        finalizeCacheForSpec(spec);
        rmSync(spec.runtimeDir, { recursive: true, force: true });
        const residue = [
          ...bridgeResidue,
          ...socketResidueBefore,
          ...(existsSync(spec.runtimeDir) ? [`directory:${spec.runtimeDir}`] : []),
        ];
        return {
          ok: residue.length === 0,
          verifiedEmpty: residue.length === 0,
          residue,
          protectedIntact: true,
        };
      }
      const stopped = await stopProcessAndCleanup({
        runtimeDir: spec.runtimeDir,
        overlayPath: marker.overlayPath,
        pid: marker.pid,
        spec,
      });
      if (bridgeResidue.length === 0) return stopped;
      return {
        ...stopped,
        ok: false,
        verifiedEmpty: false,
        residue: [...bridgeResidue, ...stopped.residue],
      };
    },

    async inspect({ contract }): Promise<{
      empty: boolean;
      residualResources: readonly string[];
      liveProcesses: readonly string[];
      errors: readonly string[];
    }> {
      await Promise.resolve();
      const residualResources: string[] = [];
      const liveProcesses: string[] = [];
      const errors: string[] = [];
      if (existsSync(config.privateChannelSocketDir)) {
        try {
          for (const socketEntry of readdirSync(config.privateChannelSocketDir)) {
            if (socketEntry.endsWith(".sock")) {
              residualResources.push(
                `socket:${path.join(config.privateChannelSocketDir, socketEntry)}`,
              );
            }
          }
        } catch (error) {
          errors.push(`socketDir tidak dapat dibaca: ${errorText(error)}`);
        }
      }
      if (!existsSync(config.workRoot)) {
        return {
          empty: residualResources.length === 0 && errors.length === 0,
          residualResources,
          liveProcesses,
          errors,
        };
      }
      let entries: string[];
      try {
        entries = readdirSync(config.workRoot);
      } catch (error) {
        return {
          empty: false,
          residualResources: [],
          liveProcesses: [],
          errors: [`workRoot tidak dapat dibaca: ${errorText(error)}`],
        };
      }
      for (const entry of entries) {
        const runtimeDir = safeJoin(config.workRoot, entry);
        if (!VM_NAME_PATTERN.test(entry)) {
          residualResources.push(`unexpected:${entry}`);
          continue;
        }
        if (!existsSync(runtimeDir)) continue;
        residualResources.push(`directory:${runtimeDir}`);
        try {
          const marker = readMarker(runtimeDir);
          if (marker !== null && processController.isAlive(marker.pid)) {
            liveProcesses.push(`qemu:${String(marker.pid)}:${marker.vmName}`);
          }
        } catch (error) {
          errors.push(errorText(error));
        }
      }
      void contract;
      return {
        empty: residualResources.length === 0 && liveProcesses.length === 0 && errors.length === 0,
        residualResources,
        liveProcesses,
        errors,
      };
    },
  };
}

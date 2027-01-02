import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  ftruncateSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { deriveBuildPlan, slug as buildTargetSlug, toMatrix } from "../ci/build-plan.ts";
import type { BuildMatrixEntry, BuildTarget } from "../ci/build-plan.ts";
import {
  DEFAULT_BUILD_CACHE_BUILDER_VERSION,
  REVIEWED_MINERU_CONTEXT,
  REVIEWED_MINERU_DEPENDENCY_RECIPE_SHA256,
  REVIEWED_MINERU_DOCKERFILE,
  REVIEWED_MINERU_PLATFORM,
  assertReviewedMineruDependencyInputs,
  dependencyStageRecipeSha256,
  resolveBuildCacheInputs,
} from "../ci/build-cache-inputs.ts";
import type { ResolvedBuildCacheInputs } from "../ci/build-cache-inputs.ts";
import {
  importGuestPreviewCacheExport,
  verifyImportedTargetRegular,
} from "../../infra/ephemeral-staging/guest/preview-cache-format.ts";
import type { ImportedPreviewCacheTarget } from "../../infra/ephemeral-staging/guest/preview-cache-format.ts";
import { openOciBuildCache, validateOciCacheExport } from "./oci-build-cache.ts";
import { sanitizeDiagnosticText } from "./supervisor.ts";
import {
  buildEgressGuestfwdCommand,
  loadPreviewEgressAllowlist,
  stopRegisteredEgressProxies,
} from "./preview-egress.ts";
import {
  atomicWriteJson,
  ensureDir,
  pathInside,
  safeJoin,
  sha256File,
  stableDigest,
  validateCacheRootPolicy,
} from "./util.ts";

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const MIN_SEED_BYTES = 128 * 1024 * 1024;
const DEFAULT_OUTPUT_BYTES = 16 * 1024 ** 3;
const DEFAULT_BUILDER_MEMORY_MIB = 6144;
const DEFAULT_BUILDER_CPUS = 6;
const DEFAULT_BUILDER_TIMEOUT_MS = 60 * 60 * 1000;
const BUILD_PROXY_HOST = "10.0.2.100";
const BUILD_PROXY_PORT = 3128;
const MAX_SERIAL_DIAGNOSTIC_READ_BYTES = 64 * 1024;
const MAX_SERIAL_DIAGNOSTIC_CHARS = 4000;

export interface DependencyBuildCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string | undefined;
}

export interface DependencyBuildCommandOptions {
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  onSpawn?: ((pid: number) => void) | undefined;
}

export type DependencyBuildCommandRunner = (
  command: string,
  args: readonly string[],
  options: DependencyBuildCommandOptions,
) => Promise<DependencyBuildCommandResult> | DependencyBuildCommandResult;

export type TrustedDependencyLifecyclePhase =
  | "preparing"
  | "builder-command"
  | "qemu-started"
  | "qemu-exited"
  | "publishing"
  | "completed"
  | "cleanup"
  | "failed"
  | "cancelled";

export interface TrustedDependencyLifecycleEvent {
  schemaVersion: 1;
  at: string;
  phase: TrustedDependencyLifecyclePhase;
  detail?: string | undefined;
  targetSlug?: string | undefined;
  pid?: number | undefined;
  status?: number | null | undefined;
  error?: string | undefined;
}

export interface TrustedDependencyBuilderConfig {
  qemuBinary: string;
  qemuBinarySha256: string;
  builderImage: string;
  builderImageSha256: string;
  qemuImgBinary?: string | undefined;
  mke2fsBinary?: string | undefined;
  egressAllowlistFile: string;
  memoryMiB?: number | undefined;
  cpus?: number | undefined;
  timeoutMs?: number | undefined;
  outputBytes?: number | undefined;
  runner?: DependencyBuildCommandRunner | undefined;
}

export interface TrustedDependencyBuildIdentity {
  repositoryId: number;
  pullNumber: number;
  sessionId: number;
  generation: number;
  candidateSha: string;
}

export interface TrustedDependencyBuildOptions {
  cacheRoot: string;
  sourceDir: string;
  sourceArchivePath: string;
  workspaceDir: string;
  identity: TrustedDependencyBuildIdentity;
  platform?: string | undefined;
  config: TrustedDependencyBuilderConfig;
  signal?: AbortSignal | undefined;
  lifecycleFile?: string | undefined;
  onLifecycle?: ((event: TrustedDependencyLifecycleEvent) => void | Promise<void>) | undefined;
  now?: (() => Date) | undefined;
}

export interface TrustedDependencyBuildTargetResult {
  slug: string;
  targetId: string;
  dependencyKey: string;
  dependencyRecipeSha256: string;
  reused: boolean;
  entryId?: string | undefined;
  created?: boolean | undefined;
  manifestDigest?: string | undefined;
  newBlobBytes?: number | undefined;
  reusedBlobBytes?: number | undefined;
}

export interface TrustedDependencyBuildResult {
  builderRequestDigest: string;
  builderImageSha256: string;
  targets: TrustedDependencyBuildTargetResult[];
}

interface DependencyBuildRequestTarget {
  slug: string;
  dependencyKey: string;
  dependencyRecipeSha256: string;
  targetId: string;
  platform: string;
  matrix: BuildMatrixEntry;
}

interface DependencyBuildRequest {
  schemaVersion: 1;
  candidateSha: string;
  runId: string;
  repositoryId: number;
  pullNumber: number;
  sessionId: number;
  generation: number;
  builderVersion: string;
  targets: DependencyBuildRequestTarget[];
}

interface PlannedDependencyTarget {
  slug: string;
  target: BuildTarget;
  targetId: string;
  platform: string;
  dependencyKey: string;
  dependencyRecipeSha256: string;
  matrix: BuildMatrixEntry;
  inputs: ResolvedBuildCacheInputs;
}

class DependencyBuildCancelledError extends Error {
  constructor() {
    super("Build dependensi builder terisolasi dibatalkan");
    this.name = "DependencyBuildCancelledError";
  }
}

function defaultRunner(
  command: string,
  args: readonly string[],
  options: DependencyBuildCommandOptions,
): Promise<DependencyBuildCommandResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ status: null, stdout: "", stderr: "", error: "dibatalkan" });
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, [...args], {
        cwd: options.cwd,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      resolve({
        status: null,
        stdout: "",
        stderr: "",
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    let settled = false;
    let stdout = "";
    let stderr = "";
    let aborted = false;
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let killHandle: ReturnType<typeof setTimeout> | undefined;
    const maxOutputBytes = 4 * 1024 * 1024;
    const finish = (status: number | null, error?: string): void => {
      if (settled) return;
      settled = true;
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (killHandle !== undefined) clearTimeout(killHandle);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        status,
        stdout,
        stderr,
        ...(error !== undefined ? { error } : {}),
      });
    };
    const signalTree = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        if (process.platform !== "win32") process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          void 0;
        }
      }
    };
    const requestStop = (): void => {
      if (settled) return;
      signalTree("SIGTERM");
      if (killHandle === undefined) {
        killHandle = setTimeout(() => {
          if (!settled) signalTree("SIGKILL");
        }, 5000);
      }
    };
    const onAbort = (): void => {
      aborted = true;
      requestStop();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdout.length < maxOutputBytes) stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderr.length < maxOutputBytes) stderr += String(chunk);
    });
    if (options.timeoutMs !== undefined) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        requestStop();
      }, options.timeoutMs);
    }
    child.once("error", (error) => {
      finish(null, error.message);
    });
    child.once("close", (code, signal) => {
      let error: string | undefined;
      if (aborted) error = "dibatalkan";
      else if (timedOut) error = "timeout";
      else if (signal !== null) error = `sinyal ${signal}`;
      finish(code, error);
    });
    if (child.pid !== undefined) options.onSpawn?.(child.pid);
  });
}

function fail(message: string): never {
  throw new Error(message);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new DependencyBuildCancelledError();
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

function requireRegularFile(file: string, label: string): void {
  if (!existsSync(file)) fail(`${label} tidak ditemukan: ${file}`);
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail(`${label} harus berkas reguler tanpa symlink: ${file}`);
  }
}

function verifyDigest(file: string, expected: string, label: string): void {
  if (!SHA256_PATTERN.test(expected)) fail(`SHA-256 ${label} tidak valid`);
  requireRegularFile(file, label);
  if (sha256File(file) !== expected) fail(`Digest ${label} tidak cocok dengan pin`);
}

function ensureSizedFile(file: string, sizeBytes: number): void {
  const fd = openSync(file, "w", 0o600);
  try {
    ftruncateSync(fd, sizeBytes);
  } finally {
    closeSync(fd);
  }
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== sizeBytes) {
    fail(`Berkas sementara builder tidak valid: ${file}`);
  }
}

function readSerialRange(fd: number, start: number, length: number): string {
  if (length <= 0) return "";
  const buffer = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const bytes = readSync(fd, buffer, total, length - total, start + total);
    if (bytes <= 0) break;
    total += bytes;
  }
  return buffer.subarray(0, total).toString("utf8");
}

function serialDiagnostic(serialPath: string | undefined): string {
  if (serialPath === undefined) return "";
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const nonBlock = typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0;
  let fd: number | undefined;
  try {
    fd = openSync(serialPath, constants.O_RDONLY | noFollow | nonBlock);
    const stat = fstatSync(fd);
    const named = noFollow === 0 ? lstatSync(serialPath) : stat;
    if (
      !stat.isFile() ||
      !named.isFile() ||
      stat.dev !== named.dev ||
      stat.ino !== named.ino ||
      stat.size <= 0
    )
      return "";
    let content: string;
    if (stat.size <= MAX_SERIAL_DIAGNOSTIC_READ_BYTES) {
      content = readSerialRange(fd, 0, stat.size);
    } else {
      const half = Math.floor(MAX_SERIAL_DIAGNOSTIC_READ_BYTES / 2);
      const head = readSerialRange(fd, 0, half);
      const tail = readSerialRange(fd, stat.size - half, half);
      content = `${head}\n...[dipotong]...\n${tail}`;
    }
    return sanitizeDiagnosticText(content, {
      maxLength: MAX_SERIAL_DIAGNOSTIC_CHARS,
    }).trim();
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function commandErrorMessage(
  label: string,
  result: DependencyBuildCommandResult,
  serialPath?: string,
): string {
  const detail = [result.stderr.trim(), result.stdout.trim()]
    .filter(Boolean)
    .join(" ")
    .slice(-1500);
  const failure =
    result.error ?? (result.status === null ? "tidak selesai" : `kode ${String(result.status)}`);
  const serialTail = serialDiagnostic(serialPath);
  return `${label} gagal (${failure})${detail ? `: ${detail}` : ""}${
    serialTail ? `\nlog serial builder:\n${serialTail}` : ""
  }`;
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

function assertTrustedReleaseRecipeMatchesPinned(): void {
  const trustedDockerfile = fileURLToPath(
    new URL("../../systems/ai-plane/mineru/Dockerfile", import.meta.url),
  );
  requireRegularFile(trustedDockerfile, "Dockerfile MinerU rilis tepercaya");
  const source = readFileSync(trustedDockerfile, "utf8");
  const recipe = dependencyStageRecipeSha256(source, "final");
  if (recipe === null) {
    fail("Dockerfile MinerU rilis tepercaya tidak memiliki tahap dependensi");
  }
  if (recipe !== REVIEWED_MINERU_DEPENDENCY_RECIPE_SHA256) {
    fail("Dockerfile MinerU rilis tepercaya tidak cocok dengan resep yang dipatok pengendali");
  }
}

function planDependencyTargets(options: {
  sourceDir: string;
  candidateSha: string;
  platform: string;
}): PlannedDependencyTarget[] {
  const plan = deriveBuildPlan({ root: options.sourceDir, platform: options.platform });
  if (!plan.ok) {
    fail(`Rencana build dependensi preview tidak valid: ${plan.failures.join("; ")}`);
  }
  const heavyTargets = plan.targets.filter((entry) => entry.heavy);
  if (heavyTargets.length !== 1) {
    fail(
      "Publikasi cache bersama preview hanya mendukung satu target dependensi MinerU yang ditinjau",
    );
  }
  const target = heavyTargets[0];
  if (target === undefined) fail("Target dependensi MinerU tidak ditemukan");
  const slug = buildTargetSlug(target);
  const matrix = toMatrix({ ...plan, targets: [target] })[0];
  if (!matrix) fail(`Matriks target dependensi tidak tersedia: ${target.id}`);
  const resolvedArgs = resolveMatrixArgs(target.args, options.candidateSha);
  const inputs = resolveBuildCacheInputs({
    root: options.sourceDir,
    context: target.context,
    dockerfile: target.dockerfile,
    target: target.target || "final",
    platform: target.platform,
    args: resolvedArgs,
    builderVersion: DEFAULT_BUILD_CACHE_BUILDER_VERSION,
  });
  const dependencyKey =
    inputs.cacheStage === "runtime"
      ? inputs.dependencyKey
      : inputs.cacheStage === "dependencies"
        ? inputs.key
        : undefined;
  if (dependencyKey === undefined || inputs.dependencyRecipeSha256 === undefined) {
    fail("Target dependensi MinerU tidak memiliki tahap dependensi yang dapat dibangun");
  }
  assertReviewedMineruDependencyInputs({
    root: options.sourceDir,
    input: inputs,
    dockerfile: target.dockerfile,
    context: target.context,
    targetName: target.target || "final",
    platform: target.platform,
    targetId: target.id,
    services: target.services,
  });
  return [
    {
      slug,
      target,
      targetId: `${target.dockerfile}#dependencies`,
      platform: target.platform,
      dependencyKey,
      dependencyRecipeSha256: inputs.dependencyRecipeSha256,
      matrix: {
        ...matrix,
        id: `${target.dockerfile}|dependencies|${target.platform}`,
        target: "dependencies",
        args: JSON.stringify(resolvedArgs),
      },
      inputs,
    },
  ];
}

function serializeRequest(input: {
  identity: TrustedDependencyBuildIdentity;
  targets: readonly PlannedDependencyTarget[];
  builderVersion: string;
}): DependencyBuildRequest {
  return {
    schemaVersion: 1,
    candidateSha: input.identity.candidateSha,
    runId: `preview-${String(input.identity.repositoryId)}-${String(input.identity.pullNumber)}-${String(input.identity.sessionId)}-${String(input.identity.generation)}`,
    repositoryId: input.identity.repositoryId,
    pullNumber: input.identity.pullNumber,
    sessionId: input.identity.sessionId,
    generation: input.identity.generation,
    builderVersion: input.builderVersion,
    targets: input.targets.map((entry) => ({
      slug: entry.slug,
      dependencyKey: entry.dependencyKey,
      dependencyRecipeSha256: entry.dependencyRecipeSha256,
      targetId: entry.targetId,
      platform: entry.platform,
      matrix: entry.matrix,
    })),
  };
}

function validateImportedMetadata(input: {
  imported: ImportedPreviewCacheTarget;
  expected: DependencyBuildRequestTarget;
  identity: TrustedDependencyBuildIdentity;
}): string {
  const metadata = input.imported.metadata;
  if (metadata["dependencyKey"] !== input.expected.dependencyKey) {
    fail(`Metadata dependencyKey ${input.expected.slug} tidak cocok dengan permintaan`);
  }
  if (metadata["dependencyRecipeSha256"] !== input.expected.dependencyRecipeSha256) {
    fail(`Metadata dependencyRecipeSha256 ${input.expected.slug} tidak cocok`);
  }
  if (metadata["stage"] !== "dependencies") {
    fail(`Metadata tahap cache ${input.expected.slug} harus dependencies`);
  }
  if (metadata["candidateSha"] !== input.identity.candidateSha) {
    fail(`Metadata candidateSha ${input.expected.slug} tidak cocok`);
  }
  if (metadata["targetId"] !== input.expected.targetId) {
    fail(`Metadata targetId ${input.expected.slug} tidak cocok`);
  }
  if (metadata["platform"] !== input.expected.platform) {
    fail(`Metadata platform ${input.expected.slug} tidak cocok`);
  }
  const imageDigest = metadata["imageDigest"];
  if (typeof imageDigest !== "string" || !IMAGE_DIGEST_PATTERN.test(imageDigest)) {
    fail(`Digest image dependency ${input.expected.slug} tidak valid`);
  }
  return imageDigest;
}

export async function buildPreviewDependenciesInTrustedController(
  options: TrustedDependencyBuildOptions,
): Promise<TrustedDependencyBuildResult> {
  const now = options.now ?? (() => new Date());
  const lifecycleFile =
    options.lifecycleFile === undefined
      ? undefined
      : requireAbsolutePath(options.lifecycleFile, "lifecycleFile");
  if (
    lifecycleFile !== undefined &&
    pathInside(path.resolve(options.workspaceDir), lifecycleFile)
  ) {
    fail("lifecycleFile harus berada di luar direktori kerja sementara builder");
  }
  const emit = (event: Omit<TrustedDependencyLifecycleEvent, "schemaVersion" | "at">): void => {
    const full: TrustedDependencyLifecycleEvent = {
      schemaVersion: 1,
      at: now().toISOString(),
      ...event,
    };
    if (lifecycleFile !== undefined) {
      try {
        atomicWriteJson(lifecycleFile, { schemaVersion: 1, last: full }, 0o600);
      } catch {
        void 0;
      }
    }
    if (options.onLifecycle !== undefined) {
      try {
        const result = options.onLifecycle(full);
        if (result !== undefined) void Promise.resolve(result).catch(() => undefined);
      } catch {
        void 0;
      }
    }
  };
  const signal = options.signal;
  try {
    throwIfAborted(signal);
    emit({ phase: "preparing" });
    const cacheRoot = validateCacheRootPolicy(options.cacheRoot);
    const workspaceDir = requireAbsolutePath(options.workspaceDir, "workspaceDir");
    if (pathInside(cacheRoot, workspaceDir) || pathInside(workspaceDir, cacheRoot)) {
      fail("Direktori kerja builder dependensi wajib terpisah dari cacheRoot");
    }
    const sourceDir = requireAbsolutePath(options.sourceDir, "sourceDir");
    if (!existsSync(sourceDir) || !lstatSync(sourceDir).isDirectory()) {
      fail("Snapshot sumber builder dependensi tidak ditemukan");
    }
    const sourceArchivePath = requireAbsolutePath(options.sourceArchivePath, "sourceArchivePath");
    requireRegularFile(sourceArchivePath, "sourceArchivePath");
    const archiveStat = lstatSync(sourceArchivePath);
    if (archiveStat.size <= 0) fail("Arsip sumber builder dependensi kosong");
    const identity: TrustedDependencyBuildIdentity = {
      repositoryId: requirePositiveInteger(options.identity.repositoryId, "repositoryId"),
      pullNumber: requirePositiveInteger(options.identity.pullNumber, "pullNumber"),
      sessionId: requirePositiveInteger(options.identity.sessionId, "sessionId"),
      generation: requirePositiveInteger(options.identity.generation, "generation"),
      candidateSha: options.identity.candidateSha,
    };
    if (!SHA_PATTERN.test(identity.candidateSha)) {
      fail("SHA kandidat builder dependensi tidak valid");
    }
    const platform = options.platform ?? REVIEWED_MINERU_PLATFORM;
    if (platform !== REVIEWED_MINERU_PLATFORM) {
      fail("Publikasi cache bersama preview hanya mendukung platform linux/amd64");
    }
    const config = options.config;
    const runner = config.runner ?? defaultRunner;
    const qemuBinary = requireAbsolutePath(config.qemuBinary, "qemuBinary");
    const builderImage = requireAbsolutePath(config.builderImage, "builderImage");
    const qemuImgBinary =
      config.qemuImgBinary === undefined
        ? "qemu-img"
        : requireAbsolutePath(config.qemuImgBinary, "qemuImgBinary");
    const mke2fsBinary =
      config.mke2fsBinary === undefined
        ? "mke2fs"
        : requireAbsolutePath(config.mke2fsBinary, "mke2fsBinary");
    const egressAllowlistFile = requireAbsolutePath(
      config.egressAllowlistFile,
      "egressAllowlistFile",
    );
    verifyDigest(qemuBinary, config.qemuBinarySha256, "binary QEMU builder");
    verifyDigest(builderImage, config.builderImageSha256, "image builder terisolasi");
    loadPreviewEgressAllowlist(egressAllowlistFile);

    assertTrustedReleaseRecipeMatchesPinned();
    const reviewedRecipeSha256 = REVIEWED_MINERU_DEPENDENCY_RECIPE_SHA256;
    const planned = planDependencyTargets({
      sourceDir,
      candidateSha: identity.candidateSha,
      platform,
    });
    const cache = openOciBuildCache({
      cacheRoot,
      ...(options.now ? { now: options.now } : {}),
    });
    const requestTargets: DependencyBuildRequestTarget[] = [];
    const targetResults: TrustedDependencyBuildTargetResult[] = [];
    for (const entry of planned) {
      if (
        cache.has({
          scope: { kind: "shared" },
          compatibilityKey: entry.dependencyKey,
          stage: "dependencies",
        })
      ) {
        targetResults.push({
          slug: entry.slug,
          targetId: entry.targetId,
          dependencyKey: entry.dependencyKey,
          dependencyRecipeSha256: entry.dependencyRecipeSha256,
          reused: true,
        });
        continue;
      }
      requestTargets.push({
        slug: entry.slug,
        dependencyKey: entry.dependencyKey,
        dependencyRecipeSha256: entry.dependencyRecipeSha256,
        targetId: entry.targetId,
        platform: entry.platform,
        matrix: entry.matrix,
      });
    }
    if (requestTargets.length === 0) {
      const result: TrustedDependencyBuildResult = {
        builderRequestDigest: stableDigest({
          schemaVersion: 1,
          candidateSha: identity.candidateSha,
          targets: planned.map((entry) => entry.dependencyKey).sort(),
          reused: true,
        }),
        builderImageSha256: config.builderImageSha256,
        targets: targetResults,
      };
      emit({ phase: "completed", detail: `reused=${String(targetResults.length)}` });
      return result;
    }
    const request = serializeRequest({
      identity,
      targets: planned.filter((entry) =>
        requestTargets.some((target) => target.slug === entry.slug),
      ),
      builderVersion: DEFAULT_BUILD_CACHE_BUILDER_VERSION,
    });
    const builderRequestDigest = stableDigest(request);
    const workRoot = safeJoin(
      workspaceDir,
      `dependency-build-${String(process.pid)}-${String(identity.generation)}`,
    );
    rmSync(workRoot, { recursive: true, force: true });
    ensureDir(workRoot, 0o700);
    let pidDir: string | undefined;
    try {
      const seedContent = safeJoin(workRoot, "seed-content");
      ensureDir(seedContent, 0o700);
      copyFileSync(sourceArchivePath, safeJoin(seedContent, "source.tar"));
      atomicWriteJson(safeJoin(seedContent, "request.json"), request, 0o600);
      const seedPath = safeJoin(workRoot, "seed.raw");
      const seedBytes = Math.max(
        MIN_SEED_BYTES,
        Math.ceil((archiveStat.size + 64 * 1024 * 1024) / (1024 * 1024)) * 1024 * 1024,
      );
      ensureSizedFile(seedPath, seedBytes);
      throwIfAborted(signal);
      emit({ phase: "builder-command", detail: "mke2fs" });
      const mke2fs = await runner(
        mke2fsBinary,
        ["-q", "-t", "ext4", "-L", "GEMDEPBUILD", "-d", seedContent, "-F", seedPath],
        { cwd: workRoot, env: process.env, timeoutMs: 120_000, signal },
      );
      if (mke2fs.status !== 0 || mke2fs.error) {
        fail(commandErrorMessage("Pembuatan disk seed builder dependensi", mke2fs));
      }
      const outputBytes = config.outputBytes ?? DEFAULT_OUTPUT_BYTES;
      if (!Number.isSafeInteger(outputBytes) || outputBytes < 1024 * 1024) {
        fail("Ukuran perangkat ekspor builder dependensi tidak valid");
      }
      const outputRawPath = safeJoin(workRoot, "export.raw");
      ensureSizedFile(outputRawPath, outputBytes);
      const overlayPath = safeJoin(workRoot, "builder-overlay.qcow2");
      throwIfAborted(signal);
      emit({ phase: "builder-command", detail: "overlay" });
      const overlay = await runner(
        qemuImgBinary,
        ["create", "-f", "qcow2", "-F", "qcow2", "-b", builderImage, overlayPath],
        { cwd: workRoot, env: process.env, timeoutMs: 120_000, signal },
      );
      if (overlay.status !== 0 || overlay.error) {
        fail(commandErrorMessage("Pembuatan overlay VM builder dependensi", overlay));
      }
      requireRegularFile(overlayPath, "overlay VM builder dependensi");
      const serialPath = safeJoin(workRoot, "serial.log");
      pidDir = safeJoin(workRoot, "egress-pids");
      ensureDir(pidDir, 0o700);
      const sealFile = safeJoin(workRoot, "egress.sealed");
      const egressLogPath = safeJoin(workRoot, "egress-proxy.log");
      writeFileSync(egressLogPath, "", { mode: 0o600 });
      const egressScript = fileURLToPath(new URL("./preview-egress.ts", import.meta.url));
      requireRegularFile(egressScript, "skrip proxy egress preview");
      const egressCommand = buildEgressGuestfwdCommand({
        nodePath: process.execPath,
        scriptPath: egressScript,
        logPath: egressLogPath,
      });
      const qemuArgs = [
        "-name",
        `gemastik-dependency-builder-${String(identity.repositoryId)}-${String(identity.pullNumber)}`,
        "-machine",
        "q35,accel=kvm",
        "-cpu",
        "host",
        "-smp",
        String(config.cpus ?? DEFAULT_BUILDER_CPUS),
        "-m",
        String(config.memoryMiB ?? DEFAULT_BUILDER_MEMORY_MIB),
        "-no-reboot",
        "-boot",
        "order=c",
        "-display",
        "none",
        "-serial",
        `file:${serialPath}`,
        "-monitor",
        "none",
        "-sandbox",
        "on",
        "-drive",
        `file=${overlayPath},format=qcow2,if=none,id=gemastik-root`,
        "-device",
        "virtio-blk-pci,drive=gemastik-root,bootindex=0,serial=gemastik-root",
        "-drive",
        `file=${seedPath},format=raw,if=none,id=gemastik-seed,readonly=on`,
        "-device",
        "virtio-blk-pci,drive=gemastik-seed,serial=gemastik-seed",
        "-drive",
        `file=${outputRawPath},format=raw,if=none,id=gemastik-export`,
        "-device",
        "virtio-blk-pci,drive=gemastik-export,serial=gemastik-export",
        "-netdev",
        `user,id=dependency-net,restrict=on,ipv4=on,ipv6=off,guestfwd=tcp:${BUILD_PROXY_HOST}:${String(BUILD_PROXY_PORT)}-cmd:${egressCommand}`,
        "-device",
        "virtio-net-pci,netdev=dependency-net",
        "-device",
        "virtio-rng-pci",
      ];
      throwIfAborted(signal);
      emit({ phase: "builder-command", detail: "qemu" });
      const qemu = await runner(qemuBinary, qemuArgs, {
        cwd: workRoot,
        env: {
          ...process.env,
          GEMASTIK_EGRESS_ALLOWLIST: egressAllowlistFile,
          GEMASTIK_EGRESS_SEAL: sealFile,
          GEMASTIK_EGRESS_PIDS: pidDir,
          GEMASTIK_EGRESS_LOG: egressLogPath,
          GEMASTIK_EGRESS_DEBUG: "1",
        },
        timeoutMs: config.timeoutMs ?? DEFAULT_BUILDER_TIMEOUT_MS,
        signal,
        onSpawn: (pid) => {
          emit({ phase: "qemu-started", pid });
        },
      });
      emit({
        phase: "qemu-exited",
        status: qemu.status,
        ...(qemu.error !== undefined ? { error: qemu.error } : {}),
      });
      if (signal?.aborted === true) throw new DependencyBuildCancelledError();
      if (qemu.status !== 0 || qemu.error) {
        fail(commandErrorMessage("Build dependensi di builder terisolasi", qemu, serialPath));
      }
      const importRoot = safeJoin(workRoot, "imported-export");
      ensureDir(importRoot, 0o700);
      let importedTargets: ImportedPreviewCacheTarget[];
      try {
        importedTargets = importGuestPreviewCacheExport(outputRawPath, importRoot, {
          maxTotalBytes: outputBytes,
        });
      } catch (error) {
        const serialLog = serialDiagnostic(serialPath);
        fail(
          `Ekspor builder dependensi terisolasi tidak dapat dibaca: ${
            error instanceof Error ? error.message : String(error)
          }${serialLog ? `\nlog serial builder:\n${serialLog}` : ""}`,
        );
      }
      const expectedBySlug = new Map(requestTargets.map((entry) => [entry.slug, entry]));
      const seen = new Set<string>();
      for (const imported of importedTargets) {
        throwIfAborted(signal);
        const expected = expectedBySlug.get(imported.slug);
        if (expected === undefined) {
          fail(`Builder dependensi mengekspor target yang tidak diminta: ${imported.slug}`);
        }
        if (seen.has(imported.slug)) {
          fail(`Builder dependensi mengekspor target duplikat: ${imported.slug}`);
        }
        seen.add(imported.slug);
        verifyImportedTargetRegular(imported);
        const imageDigest = validateImportedMetadata({ imported, expected, identity });
        const validated = validateOciCacheExport(imported.directory);
        emit({ phase: "publishing", targetSlug: expected.slug });
        const published = cache.publish({
          scope: { kind: "shared" },
          compatibilityKey: expected.dependencyKey,
          stage: "dependencies",
          exportDir: validated.directory,
          expected: {
            runId: request.runId,
            runAttempt: String(identity.generation),
            sha: identity.candidateSha,
            targetId: expected.targetId,
            platform: expected.platform,
            imageDigest,
          },
          provenance: {
            source: "trusted-dependency-controller",
            cacheInput: {
              key: expected.dependencyKey,
              dependencyKey: expected.dependencyKey,
              dependencyRecipeSha256: expected.dependencyRecipeSha256,
              stage: "dependencies",
              platform: expected.platform,
              targetId: expected.targetId,
            },
            trustedPublication: {
              schemaVersion: 1,
              source: "preview-isolated-builder",
              stage: "dependencies",
              compatibilityKey: expected.dependencyKey,
              controller: "preview-dependency-builder",
              isolation: "qemu-builder-vm",
            },
            reviewedRecipe: {
              dockerfile: REVIEWED_MINERU_DOCKERFILE,
              context: REVIEWED_MINERU_CONTEXT,
              recipeSha256: reviewedRecipeSha256,
            },
            builder: {
              builderImageSha256: config.builderImageSha256,
              qemuBinarySha256: config.qemuBinarySha256,
              builderRequestDigest,
            },
          },
        });
        targetResults.push({
          slug: expected.slug,
          targetId: expected.targetId,
          dependencyKey: expected.dependencyKey,
          dependencyRecipeSha256: expected.dependencyRecipeSha256,
          reused: false,
          entryId: published.entry.id,
          created: published.created,
          manifestDigest: published.entry.manifestDigest,
          newBlobBytes: published.newBlobBytes,
          reusedBlobBytes: published.reusedBlobBytes,
        });
      }
      for (const expected of requestTargets) {
        if (!seen.has(expected.slug)) {
          fail(`Builder dependensi tidak mengekspor target yang diminta: ${expected.slug}`);
        }
      }
      const result: TrustedDependencyBuildResult = {
        builderRequestDigest,
        builderImageSha256: config.builderImageSha256,
        targets: targetResults.sort((left, right) => left.slug.localeCompare(right.slug)),
      };
      emit({ phase: "completed", detail: `built=${String(targetResults.length)}` });
      return result;
    } finally {
      emit({ phase: "cleanup", detail: "start" });
      if (pidDir !== undefined) {
        await stopRegisteredEgressProxies(pidDir).catch(() => undefined);
      }
      rmSync(workRoot, { recursive: true, force: true });
      emit({ phase: "cleanup", detail: "complete" });
    }
  } catch (error) {
    if (error instanceof DependencyBuildCancelledError || signal?.aborted === true) {
      emit({ phase: "cancelled" });
    } else {
      emit({
        phase: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    throw error;
  }
}

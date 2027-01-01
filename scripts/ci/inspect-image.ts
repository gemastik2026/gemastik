import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Readable } from "node:stream";
import { registerResource } from "../ephemeral-staging/runtime.ts";

export interface InspectImageOptions {
  requireNonRoot?: boolean | undefined;
  expectedUser?: string | undefined;
  expectedRuntimeEnv?: string | undefined;
  skipFiles?: boolean | undefined;
  sha?: string | undefined;
  target?: string | undefined;
}

interface DockerOptions {
  encoding?: "utf8" | "buffer" | undefined;
  stdio?: "ignore" | ["ignore", "pipe", "pipe"] | undefined;
}

function docker(args: string[], options: DockerOptions = {}): string | Buffer {
  return execFileSync("docker", args, {
    encoding: options.encoding ?? "utf8",
    maxBuffer: 512 * 1024 * 1024,
    stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function configString(value: unknown, fallback = ""): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return fallback;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function commandText(value: unknown): string {
  if (!value) return "";
  return isUnknownArray(value)
    ? value.map((item) => configString(item)).join(" ")
    : configString(value);
}

export interface InspectConfigResult {
  errors: string[];
  config: Record<string, unknown>;
  command: string;
  env: string[];
}

export function inspectImageConfig(
  inspect: unknown,
  options: InspectImageOptions = {},
): InspectConfigResult {
  const errors: string[] = [];
  const inspectRecord = isRecord(inspect) ? inspect : {};
  const configRaw = inspectRecord["Config"];
  const config: Record<string, unknown> = isRecord(configRaw) ? configRaw : {};
  const envRaw = config["Env"];
  const env = isUnknownArray(envRaw)
    ? envRaw.filter((item): item is string => typeof item === "string")
    : [];
  const command = `${commandText(config["Entrypoint"])} ${commandText(config["Cmd"])}`.trim();
  const forbiddenCommand =
    /\b(?:vitest|jest|pytest|playwright|npm(?:\s+run)?\s+test|yarn\s+test|pnpm\s+test|nodemon|nest\s+start\s+--watch|vite\s+--host|next\s+dev|uvicorn[^\n]*--reload|--reload)\b/i;
  if (forbiddenCommand.test(command)) {
    errors.push(`Entrypoint produksi menjalankan mode pengujian atau pengembangan: ${command}`);
  }
  for (const entry of env) {
    const index = entry.indexOf("=");
    const key = index >= 0 ? entry.slice(0, index) : entry;
    const value = index >= 0 ? entry.slice(index + 1) : "";
    if (key === "NODE_ENV" && value !== "production") {
      errors.push(`NODE_ENV produksi harus production, ditemukan ${value || "kosong"}`);
    }
    if (
      /(?:^|_)(?:TEST|TESTING|E2E|PLAYWRIGHT|VITEST|PYTEST|MOCK|FIXTURE)(?:_|$)/i.test(key) &&
      value !== "" &&
      value !== "false" &&
      value !== "0"
    ) {
      errors.push(`Variabel mode pengujian tidak boleh aktif di image: ${key}`);
    }
    if (/(?:vitest|pytest|playwright|jest|fixture|mock)/i.test(value) && key !== "PATH") {
      errors.push(`Nilai environment pengujian ditemukan di image: ${key}`);
    }
  }
  if (options.requireNonRoot) {
    const user = configString(config["User"]).trim();
    if (!user || /^(?:0|root)(?::|$)/i.test(user)) {
      errors.push(
        `Image produksi harus memakai pengguna non-root, ditemukan USER=${user || "kosong"}`,
      );
    }
  }
  if (options.expectedUser && configString(config["User"]).trim() !== options.expectedUser) {
    const userValue = config["User"];
    const userDisplay =
      userValue === undefined || userValue === null ? "kosong" : configString(userValue);
    errors.push(`USER image harus ${options.expectedUser}, ditemukan ${userDisplay}`);
  }
  return { errors, config, command, env };
}

export interface ImageFilesystemEvaluator {
  add(name: string): void;
  finish(): { errors: string[]; fileCount: number };
}

const MAX_IMAGE_ERRORS = 100;

export function createImageFilesystemEvaluator(
  configInput: unknown,
  options: InspectImageOptions = {},
): ImageFilesystemEvaluator {
  const errors: string[] = [];
  const config: Record<string, unknown> = isRecord(configInput) ? configInput : {};
  const forbiddenDirs = [
    /(?:^|\/)node_modules\/(?:vitest|@vitest|jest|playwright|@playwright|eslint|@eslint|prettier|knip|typescript|tsx|@typescript-eslint|@darraghor|@ysknsid25|@next\/eslint-plugin-next)(?:\/|$)/,
    /(?:^|\/)site-packages\/(?:pytest|_pytest|playwright|jest|vitest)(?:\/|$)/,
    /(?:^|\/)dist-packages\/(?:pytest|_pytest|playwright)(?:\/|$)/,
  ];
  const workRoots = [
    "usr/src/app/",
    "app/",
    "opt/gemastik/",
    "var/lib/lightrag/",
    "var/lib/mineru/",
  ];
  const workingDir = configString(config["WorkingDir"], "/").replace(/^\/+|\/+$/g, "");
  const commandRaw = config["Cmd"];
  const command: unknown[] = Array.isArray(commandRaw)
    ? commandRaw
    : commandRaw
      ? [commandRaw]
      : [];
  const entrypointRaw = config["Entrypoint"];
  const entrypoint: unknown[] = Array.isArray(entrypointRaw) ? entrypointRaw : [];
  const combined = [...entrypoint, ...command];
  const executable = combined.find((item): item is string => typeof item === "string");
  let requiredEntrypoint: string | null = null;
  if (executable && /^(?:node|python3?)$/.test(path.posix.basename(executable))) {
    const args = combined.filter((item): item is string => typeof item === "string");
    const script = args.find(
      (item, index) =>
        index > 0 &&
        !item.startsWith("-") &&
        /\.(?:js|mjs|cjs|py)$/.test(item) &&
        !args.includes("-c"),
    );
    if (script) {
      requiredEntrypoint = script.startsWith("/")
        ? script.replace(/^\/+/, "")
        : path.posix.join(workingDir, script);
    }
  }
  let entrypointFound = false;
  let fileCount = 0;
  const pushError = (message: string): void => {
    if (errors.length < MAX_IMAGE_ERRORS) errors.push(message);
  };
  return {
    add(rawName: string): void {
      const name = rawName.replace(/^\.\//, "");
      if (!name) return;
      fileCount += 1;
      if (
        requiredEntrypoint !== null &&
        (name === requiredEntrypoint || name.startsWith(`${requiredEntrypoint}/`))
      ) {
        entrypointFound = true;
      }
      if (!name.endsWith("/") && forbiddenDirs.some((pattern) => pattern.test(name))) {
        pushError(`Dependensi pengembangan/pengujian ditemukan di image: ${name}`);
      }
      if (!workRoots.some((root) => name.startsWith(root))) return;
      if (/(?:^|\/)(?:node_modules|site-packages|dist-packages)\//.test(name)) return;
      const base = path.posix.basename(name);
      if (/(?:^|\/)(?:tests?|fixtures?|mocks?)\//i.test(name) || /\.(?:test|spec)\./i.test(name)) {
        pushError(`Artefak pengujian ditemukan di runtime image: ${name}`);
      }
      if (
        /^\.env(?:\..+)?$/.test(base) &&
        !base.endsWith(".example") &&
        !base.endsWith(".sample")
      ) {
        pushError(`Berkas environment ditemukan di runtime image: ${name}`);
      }
      if (
        /^(?:pytest\.ini|vitest\.config|jest\.config|playwright\.config|eslint\.config|knip\.json|tsconfig[^/]*\.json)$/i.test(
          base,
        )
      ) {
        pushError(`Konfigurasi pengujian ditemukan di runtime image: ${name}`);
      }
    },
    finish(): { errors: string[]; fileCount: number } {
      if (requiredEntrypoint !== null && !entrypointFound) {
        pushError(`Entrypoint produksi tidak ditemukan di image: ${requiredEntrypoint}`);
      }
      const envRaw = config["Env"];
      if (options.expectedRuntimeEnv && Array.isArray(envRaw)) {
        const hasNodeEnv = envRaw.includes("NODE_ENV=production");
        if (options.expectedRuntimeEnv === "node" && !hasNodeEnv) {
          pushError("Image Node produksi wajib memiliki NODE_ENV=production");
        }
      }
      return { errors: [...errors], fileCount };
    },
  };
}

export function inspectImageFilesystem(
  entries: unknown,
  configInput: unknown,
  options: InspectImageOptions = {},
): { errors: string[]; fileCount: number } {
  const evaluator = createImageFilesystemEvaluator(configInput, options);
  if (isUnknownArray(entries)) {
    for (const entry of entries) {
      if (isRecord(entry) && typeof entry["name"] === "string") evaluator.add(entry["name"]);
    }
  }
  return evaluator.finish();
}

interface InspectionInventoryContext {
  stateRoot: string;
  inventoryFile: string;
  runKey: string;
  candidateSha: string;
  runRoot: string;
}

const RUN_KEY_PATTERN = /^[1-9][0-9]*-[1-9][0-9]*$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;

function absoluteContextPath(value: string, label: string): string {
  if (!path.isAbsolute(value) || /[\0\r\n]/.test(value)) {
    throw new Error(`${label} wajib berupa path absolut yang valid`);
  }
  return path.resolve(value);
}

function resolveInspectionInventoryContext(
  env: NodeJS.ProcessEnv = process.env,
): InspectionInventoryContext | null {
  const keys = [
    "STAGING_INSPECTION_STATE_ROOT",
    "STAGING_INSPECTION_INVENTORY_FILE",
    "STAGING_INSPECTION_RUN_KEY",
    "STAGING_INSPECTION_CANDIDATE_SHA",
    "STAGING_INSPECTION_RUN_ROOT",
  ] as const;
  const present = keys.filter((key) => typeof env[key] === "string" && env[key] !== "");
  if (present.length === 0) return null;
  if (present.length !== keys.length) {
    throw new Error("Konteks inventaris inspeksi image tidak lengkap");
  }
  const stateRoot = absoluteContextPath(
    env["STAGING_INSPECTION_STATE_ROOT"] ?? "",
    "STAGING_INSPECTION_STATE_ROOT",
  );
  const inventoryFile = absoluteContextPath(
    env["STAGING_INSPECTION_INVENTORY_FILE"] ?? "",
    "STAGING_INSPECTION_INVENTORY_FILE",
  );
  const runRoot = absoluteContextPath(
    env["STAGING_INSPECTION_RUN_ROOT"] ?? "",
    "STAGING_INSPECTION_RUN_ROOT",
  );
  const runKey = env["STAGING_INSPECTION_RUN_KEY"] ?? "";
  const candidateSha = env["STAGING_INSPECTION_CANDIDATE_SHA"] ?? "";
  if (!RUN_KEY_PATTERN.test(runKey)) throw new Error("Run key inspeksi image tidak valid");
  if (!SHA_PATTERN.test(candidateSha)) throw new Error("SHA kandidat inspeksi image tidak valid");
  const expectedInventory = path.resolve(stateRoot, "runs", runKey, "inventory.json");
  if (inventoryFile !== expectedInventory) {
    throw new Error("Path inventaris inspeksi image tidak sesuai run");
  }
  const inventory = readValidatedInventorySnapshot(inventoryFile, {
    runKey,
    candidateSha,
    runRoot,
  });
  if (inventory.runKey !== runKey) {
    throw new Error("Isi inventaris inspeksi image tidak cocok dengan identitas run");
  }
  return { stateRoot, inventoryFile, runKey, candidateSha, runRoot };
}

interface MinimalInventorySnapshot {
  runKey: string;
  sha: string;
  status: string;
  paths: { inventoryFile: string; runRoot: string };
  resources: Array<{ kind: string; id: string }>;
}

function readValidatedInventorySnapshot(
  inventoryFile: string,
  expected: { runKey?: string; candidateSha?: string; runRoot?: string },
): MinimalInventorySnapshot {
  let fd: number | undefined;
  let text: string;
  try {
    fd = openSync(inventoryFile, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error("Inventaris inspeksi image harus berkas reguler tanpa symlink");
    }
    if (stat.size > 16 * 1024 * 1024) {
      throw new Error("Inventaris inspeksi image terlalu besar");
    }
    text = readFileSync(fd, "utf8");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (realpathSync(inventoryFile) !== inventoryFile) {
    throw new Error("Inventaris inspeksi image tidak boleh melewati symlink");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Inventaris inspeksi image tidak valid");
  }
  if (!isRecord(raw)) throw new Error("Inventaris inspeksi image tidak valid");
  const pathsRaw = raw["paths"];
  const resourcesRaw = raw["resources"];
  if (
    typeof raw["runKey"] !== "string" ||
    typeof raw["sha"] !== "string" ||
    typeof raw["status"] !== "string" ||
    !isRecord(pathsRaw) ||
    typeof pathsRaw["inventoryFile"] !== "string" ||
    typeof pathsRaw["runRoot"] !== "string" ||
    !isUnknownArray(resourcesRaw)
  ) {
    throw new Error("Inventaris inspeksi image tidak valid");
  }
  const paths = {
    inventoryFile: path.resolve(pathsRaw["inventoryFile"]),
    runRoot: path.resolve(pathsRaw["runRoot"]),
  };
  const resources: Array<{ kind: string; id: string }> = [];
  for (const entry of resourcesRaw) {
    if (isRecord(entry) && typeof entry["kind"] === "string" && typeof entry["id"] === "string") {
      resources.push({ kind: entry["kind"], id: entry["id"] });
    }
  }
  const snapshot: MinimalInventorySnapshot = {
    runKey: raw["runKey"],
    sha: raw["sha"],
    status: raw["status"],
    paths,
    resources,
  };
  if (
    (expected.runKey !== undefined && snapshot.runKey !== expected.runKey) ||
    (expected.candidateSha !== undefined && snapshot.sha !== expected.candidateSha) ||
    paths.inventoryFile !== inventoryFile ||
    (expected.runRoot !== undefined && paths.runRoot !== expected.runRoot) ||
    (snapshot.status !== "ready" && snapshot.status !== "active")
  ) {
    throw new Error("Isi inventaris inspeksi image tidak cocok dengan identitas run");
  }
  return snapshot;
}

function validateInspectionContextBeforeMutation(context: InspectionInventoryContext): void {
  const current = resolveInspectionInventoryContext({
    STAGING_INSPECTION_STATE_ROOT: context.stateRoot,
    STAGING_INSPECTION_INVENTORY_FILE: context.inventoryFile,
    STAGING_INSPECTION_RUN_KEY: context.runKey,
    STAGING_INSPECTION_CANDIDATE_SHA: context.candidateSha,
    STAGING_INSPECTION_RUN_ROOT: context.runRoot,
  });
  if (current === null) throw new Error("Konteks inventaris inspeksi image hilang");
}

function registerInspectionContainer(
  context: InspectionInventoryContext,
  containerName: string,
  containerId: string | null,
): void {
  validateInspectionContextBeforeMutation(context);
  registerResource(context.inventoryFile, {
    kind: "container",
    id: containerName,
    metadata: {
      purpose: "image-inspection",
      ...(containerId === null ? {} : { dockerContainerId: containerId }),
    },
  });
  const inventory = readValidatedInventorySnapshot(context.inventoryFile, {
    runKey: context.runKey,
    candidateSha: context.candidateSha,
    runRoot: context.runRoot,
  });
  if (
    !inventory.resources.some(
      (resource) => resource.kind === "container" && resource.id === containerName,
    )
  ) {
    throw new Error("Registrasi container inspeksi tidak terverifikasi di inventaris");
  }
}

function readStderrTail(stream: Readable): () => string {
  let text = "";
  stream.on("data", (chunk: Buffer | string) => {
    text += chunk.toString();
    if (text.length > 4096) text = text.slice(-4096);
  });
  stream.on("error", () => {
    void 0;
  });
  return () => text.trim();
}

interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error: string | null;
}

function waitForChildExit(child: ReturnType<typeof spawn>): Promise<ChildExit> {
  return new Promise<ChildExit>((resolve) => {
    let spawnError: string | null = null;
    child.once("error", (error) => {
      spawnError = error.message;
    });
    child.once("close", (code, signal) => {
      resolve({ code, signal, error: spawnError });
    });
  });
}

const EXPORT_TIMEOUT_MS = 20 * 60 * 1000;
const CHILD_KILL_GRACE_MS = 5_000;

async function streamExportedImage(
  containerRef: string,
  evaluator: ImageFilesystemEvaluator,
): Promise<void> {
  const exporter = spawn("docker", ["export", containerRef], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const reader = spawn("tar", ["-tf", "-"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exporterStderr = readStderrTail(exporter.stderr);
  const readerStderr = readStderrTail(reader.stderr);
  const exporterExit = waitForChildExit(exporter);
  const readerExit = waitForChildExit(reader);
  const output = createInterface({ input: reader.stdout, crlfDelay: Infinity });
  output.on("line", (line) => {
    if (line.trim().length > 0) evaluator.add(line);
  });
  exporter.stdout.on("error", () => {
    void 0;
  });
  exporter.stdout.pipe(reader.stdin);
  reader.stdin.on("error", () => {
    void 0;
  });
  const timeoutState = { timedOut: false };
  const timeout = setTimeout(() => {
    timeoutState.timedOut = true;
    exporter.kill("SIGTERM");
    reader.kill("SIGTERM");
    setTimeout(() => {
      exporter.kill("SIGKILL");
      reader.kill("SIGKILL");
    }, CHILD_KILL_GRACE_MS).unref();
  }, EXPORT_TIMEOUT_MS);
  timeout.unref();
  const finishReader = new Promise<void>((resolve) => {
    output.once("close", () => {
      resolve();
    });
  });
  const readerResult = await readerExit;
  if (readerResult.code !== 0 && readerResult.signal === null) {
    exporter.kill("SIGTERM");
  }
  const exporterResult = await exporterExit;
  clearTimeout(timeout);
  await finishReader.catch(() => undefined);
  if (timeoutState.timedOut) {
    throw new Error("ekspor image untuk inspeksi melewati batas waktu");
  }
  if (exporterResult.error) {
    throw new Error(`docker export gagal dijalankan: ${exporterResult.error}`);
  }
  if (readerResult.error) {
    throw new Error(`pembaca tar gagal dijalankan: ${readerResult.error}`);
  }
  if (exporterResult.code !== 0) {
    const detail = exporterStderr();
    throw new Error(
      `docker export gagal (kode ${String(exporterResult.code ?? "sinyal " + String(exporterResult.signal))})${detail ? `: ${detail}` : ""}`,
    );
  }
  if (readerResult.code !== 0) {
    const detail = readerStderr();
    throw new Error(
      `tar daftar image gagal (kode ${String(readerResult.code ?? "sinyal " + String(readerResult.signal))})${detail ? `: ${detail}` : ""}`,
    );
  }
}

function removeInspectionContainer(name: string): boolean {
  try {
    docker(["rm", "-f", "-v", name], { stdio: "ignore" });
    return true;
  } catch {
    try {
      docker(["inspect", "--type=container", name], { stdio: "ignore" });
      return false;
    } catch {
      return true;
    }
  }
}

export async function inspectImage(
  image: string,
  options: InspectImageOptions = {},
): Promise<{ ok: boolean; errors: string[]; fileCount: number }> {
  const errors: string[] = [];
  let configResult: InspectConfigResult;
  try {
    const rawResult = docker(["image", "inspect", image]);
    const raw = typeof rawResult === "string" ? rawResult : rawResult.toString("utf8");
    const parsed: unknown = JSON.parse(raw) as unknown;
    const inspect: unknown = isUnknownArray(parsed) ? parsed[0] : undefined;
    configResult = inspectImageConfig(inspect, options);
    errors.push(...configResult.errors);
  } catch (error) {
    errors.push(
      `docker image inspect gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { ok: false, errors, fileCount: 0 };
  }
  if (options.skipFiles) return { ok: errors.length === 0, errors, fileCount: 0 };
  let inventoryContext: InspectionInventoryContext | null;
  try {
    inventoryContext = resolveInspectionInventoryContext();
  } catch (error) {
    errors.push(
      `konteks inventaris inspeksi image tidak valid: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { ok: false, errors, fileCount: 0 };
  }
  const nonce = randomBytes(8).toString("hex");
  const container =
    inventoryContext === null
      ? `ci-inspect-${String(process.pid)}-${nonce}`
      : `ci-inspect-${inventoryContext.runKey}-${nonce}`;
  let fileCount = 0;
  let containerId: string | null = null;
  try {
    if (inventoryContext !== null) {
      registerInspectionContainer(inventoryContext, container, null);
    }
    const createArgs = ["create", "--name", container];
    if (inventoryContext !== null) {
      createArgs.push(
        "--label",
        `gemastik.ephemeral.run=${inventoryContext.runKey}`,
        "--label",
        "gemastik.ephemeral.purpose=image-inspection",
      );
    }
    createArgs.push(image);
    const createdRaw = docker(createArgs);
    const created = typeof createdRaw === "string" ? createdRaw.trim() : "";
    if (!/^[0-9a-f]{64}$/.test(created)) {
      throw new Error("ID container inspeksi tidak valid");
    }
    containerId = created;
    if (inventoryContext !== null) {
      registerInspectionContainer(inventoryContext, container, containerId);
    }
    const evaluator = createImageFilesystemEvaluator(configResult.config, options);
    await streamExportedImage(containerId, evaluator);
    const fsResult = evaluator.finish();
    errors.push(...fsResult.errors);
    fileCount = fsResult.fileCount;
  } catch (error) {
    errors.push(
      `inspeksi filesystem image gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    const removed = removeInspectionContainer(container);
    if (!removed) {
      errors.push(`Container inspeksi ${container} gagal dihapus`);
    }
  }
  return { ok: errors.length === 0, errors, fileCount };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const image = args[0];
  if (!image) {
    console.error(
      "Pemakaian: node scripts/ci/inspect-image.ts <image> [--require-nonroot] [--expected-user user] [--expected-runtime-env node|python] [--skip-files] [--sha sha] [--target target]",
    );
    process.exit(1);
  }
  const options: InspectImageOptions = { requireNonRoot: false, skipFiles: false };
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--require-nonroot") options.requireNonRoot = true;
    else if (arg === "--expected-user") options.expectedUser = args[++index];
    else if (arg === "--expected-runtime-env") options.expectedRuntimeEnv = args[++index];
    else if (arg === "--skip-files") options.skipFiles = true;
    else if (arg === "--sha") options.sha = args[++index];
    else if (arg === "--target") options.target = args[++index];
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  const result = await inspectImage(image, options);
  if (result.ok) {
    console.log(`Image ${image} lolos inspeksi (${String(result.fileCount)} entri filesystem).`);
  } else {
    for (const error of result.errors) {
      console.error(`[${options.sha ?? "unknown"}][${options.target ?? image}] ${error}`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

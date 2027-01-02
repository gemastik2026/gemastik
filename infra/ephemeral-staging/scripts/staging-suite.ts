import { spawn, spawnSync } from "node:child_process";
import { request as httpRequest } from "node:http";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  cpSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  fail,
  HEAVY_TRIVY_SKIPPED_TARGETS,
  isRecord,
  jsonOutput,
  parseArgs,
  parseJson,
  requireArg,
  requirePositiveInteger,
  requireSha,
  requireString,
} from "./lib/contracts.ts";
import {
  DEFAULT_BUILD_CACHE_BUILDER_VERSION,
  assertReviewedMineruDependencyInputs,
  resolveBuildCacheInputs,
} from "../../../scripts/ci/build-cache-inputs.ts";
import {
  openOciBuildCache,
  validateOciCacheExport,
} from "../../../scripts/ephemeral-staging/oci-build-cache.ts";
import type { OciBuildCache } from "../../../scripts/ephemeral-staging/oci-build-cache.ts";

const TRUSTED_CONTROLLER_FILES = [
  "scripts/ci/build-plan.ts",
  "scripts/ci/build-cache-inputs.ts",
  "scripts/ci/build-image.ts",
  "scripts/ci/inspect-image.ts",
  "scripts/ci/trivy-policy.ts",
  "scripts/ci/strict.ts",
  "scripts/ci/run-ai-plane.ts",
  "scripts/ephemeral-staging/cache.ts",
  "scripts/ephemeral-staging/oci-build-cache.ts",
  "scripts/ephemeral-staging/util.ts",
  "e2e/synthetic/run.ts",
  "systems/ai-plane/release/verify-runtime-models.py",
  "infra/ephemeral-staging/config/required-staging-checks.json",
];

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const DIGEST_HEX = /^[0-9a-f]{64}$/;
const STAGING_CONTROLLED_PAGE_HOST = "staging-controlled-page.synthetic.test";
const STAGING_GPU_DEVICE_ID = "1";
const STAGING_MIN_GPU_FREE_MIB = 10 * 1024;
const STAGING_GPU_WAIT_TIMEOUT_MS = 6 * 60 * 1000;
const STAGING_GPU_POLL_INTERVAL_MS = 5_000;
const STAGING_OLLAMA_BASE_URL = "http://host.docker.internal:11434";
const STAGING_OLLAMA_TAGS_URL = "http://127.0.0.1:11434/api/tags";
const OLLAMA_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STAGING_BUILDKIT_IMAGE =
  "moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c";
let diagnosticRunRoot: string | null = null;

interface ListRunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  label?: string | undefined;
  timeoutMs?: number | undefined;
}

interface ListRunResult {
  stdout: string;
  durationMs: number;
}

interface ModelDigest {
  name: string;
  digest: string;
}

interface OllamaLockModel {
  name: string;
  digest: string;
  size: number;
}

interface OllamaHostEvidence {
  mode: "host";
  baseUrl: string;
  tagsUrl: string;
  serverVersion: string;
  containerProbe: {
    reachable: true;
    version: string;
    modelCount: number;
    embeddingDimensions: number;
    chatResponded: true;
  };
  inferenceVerified: true;
  embeddingVerified: true;
  models: Array<{
    name: string;
    expectedDigest: string;
    actualDigest: string;
    expectedSize: number;
    actualSize: number;
    matched: true;
  }>;
}

interface E2eCheck {
  name: string;
  status: "success";
  durationMs: number;
}

interface SuiteContext {
  controllerRoot: string;
  candidateDir: string;
  runRoot: string;
  assignmentDigest: string;
  receiverVm: string;
  gpuRuntime: string;
  runId: string;
  runAttempt: string;
  runKey: string;
}

interface E2eMapping {
  check: string;
  pattern: RegExp;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isErrorCode(error: unknown, code: string): boolean {
  return isRecord(error) && error["code"] === code;
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function isValidHostIpv4(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const octets = value.split(".").map(Number);
  return (
    octets.length === 4 &&
    octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255) &&
    octets[0] !== 0 &&
    octets[0] !== 127 &&
    octets[0] !== 169
  );
}

function parseExtraHosts(serviceRaw: Record<string, unknown>): Map<string, string> {
  const result = new Map<string, string>();
  const raw = serviceRaw["extra_hosts"];
  if (isRecord(raw)) {
    for (const [host, address] of Object.entries(raw)) {
      if (typeof address === "string") result.set(host, address);
    }
    return result;
  }
  if (!isUnknownArray(raw)) return result;
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const colon = entry.indexOf(":");
    const equals = entry.indexOf("=");
    const candidates = [colon, equals].filter((index) => index > 0);
    const separator = candidates.length > 0 ? Math.min(...candidates) : -1;
    if (separator <= 0) continue;
    result.set(entry.slice(0, separator), entry.slice(separator + 1));
  }
  return result;
}

function httpJsonRequest(
  url: URL,
  method: "GET" | "POST",
  body?: unknown,
  timeoutMs = 15_000,
): Promise<unknown> {
  return new Promise((resolveRequest, rejectRequest) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = httpRequest(
      url,
      {
        method,
        timeout: timeoutMs,
        headers:
          payload === undefined
            ? {}
            : {
                "content-type": "application/json",
                "content-length": String(payload.length),
              },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          raw += chunk;
        });
        res.on("end", () => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            rejectRequest(new Error(`HTTP ${String(status)} dari ${url.origin}${url.pathname}`));
            return;
          }
          try {
            resolveRequest(JSON.parse(raw) as unknown);
          } catch {
            rejectRequest(new Error("Respons Ollama host bukan JSON valid"));
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("Permintaan Ollama host melewati batas waktu"));
    });
    req.on("error", rejectRequest);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function checkRegularFile(path: string, missingMessage: string, notRegularMessage: string): void {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let fd: number | undefined;
  try {
    try {
      fd = openSync(path, constants.O_RDONLY | noFollow);
    } catch (error) {
      if (isErrorCode(error, "ELOOP")) fail(notRegularMessage);
      fail(missingMessage);
    }
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail(notRegularMessage);
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        void 0;
      }
    }
  }
}

function requireExecutionEnv(env: Record<string, unknown>, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || value.length === 0) {
    fail(`Lingkungan eksekusi suite wajib memuat ${key}`);
  }
  return value;
}

export function buildInspectionEnvironment(options: {
  env: NodeJS.ProcessEnv;
  runKey: string;
  candidateSha: string;
  runRoot: string;
}): Record<string, string> {
  const keys = [
    "STAGING_INSPECTION_STATE_ROOT",
    "STAGING_INSPECTION_INVENTORY_FILE",
    "STAGING_INSPECTION_RUN_KEY",
    "STAGING_INSPECTION_CANDIDATE_SHA",
    "STAGING_INSPECTION_RUN_ROOT",
  ] as const;
  const values: Record<string, string> = {};
  for (const key of keys) {
    const value = options.env[key];
    if (typeof value !== "string" || value.length === 0 || /[\0\r\n]/.test(value)) {
      fail(`Konteks inventaris inspeksi image wajib memuat ${key}`);
    }
    values[key] = value;
  }
  if (values["STAGING_INSPECTION_RUN_KEY"] !== options.runKey) {
    fail("STAGING_INSPECTION_RUN_KEY tidak cocok dengan identitas run");
  }
  if (values["STAGING_INSPECTION_CANDIDATE_SHA"] !== options.candidateSha) {
    fail("STAGING_INSPECTION_CANDIDATE_SHA tidak cocok dengan kandidat");
  }
  const stateRoot = resolve(values["STAGING_INSPECTION_STATE_ROOT"] ?? "");
  const inventoryFile = resolve(values["STAGING_INSPECTION_INVENTORY_FILE"] ?? "");
  const inspectionRunRoot = resolve(values["STAGING_INSPECTION_RUN_ROOT"] ?? "");
  if (!isAbsolute(values["STAGING_INSPECTION_STATE_ROOT"] ?? "")) {
    fail("STAGING_INSPECTION_STATE_ROOT wajib path absolut");
  }
  if (!isAbsolute(values["STAGING_INSPECTION_INVENTORY_FILE"] ?? "")) {
    fail("STAGING_INSPECTION_INVENTORY_FILE wajib path absolut");
  }
  if (!isAbsolute(values["STAGING_INSPECTION_RUN_ROOT"] ?? "")) {
    fail("STAGING_INSPECTION_RUN_ROOT wajib path absolut");
  }
  if (inventoryFile !== join(stateRoot, "runs", options.runKey, "inventory.json")) {
    fail("Path inventaris inspeksi image tidak sesuai run");
  }
  if (inspectionRunRoot !== options.runRoot) {
    fail("STAGING_INSPECTION_RUN_ROOT tidak cocok dengan run root suite");
  }
  let inventoryFd: number | undefined;
  let inventoryText: string;
  try {
    inventoryFd = openSync(inventoryFile, constants.O_RDONLY | constants.O_NOFOLLOW);
    const inventoryStat = fstatSync(inventoryFd);
    if (!inventoryStat.isFile()) {
      fail("Inventaris inspeksi image harus berkas reguler tanpa symlink");
    }
    if (inventoryStat.size > 16 * 1024 * 1024) {
      fail("Inventaris inspeksi image terlalu besar");
    }
    inventoryText = readFileSync(inventoryFd, "utf8");
  } finally {
    if (inventoryFd !== undefined) closeSync(inventoryFd);
  }
  if (realpathSync(inventoryFile) !== inventoryFile) {
    fail("Inventaris inspeksi image tidak boleh melewati symlink");
  }
  const inventory = parseJson(inventoryText);
  if (
    !isRecord(inventory) ||
    inventory["runKey"] !== options.runKey ||
    inventory["sha"] !== options.candidateSha ||
    !isRecord(inventory["paths"]) ||
    resolve(String(inventory["paths"]["inventoryFile"])) !== inventoryFile ||
    resolve(String(inventory["paths"]["runRoot"])) !== options.runRoot ||
    (inventory["status"] !== "ready" && inventory["status"] !== "active")
  ) {
    fail("Isi inventaris inspeksi image tidak cocok dengan identitas run");
  }
  return values;
}

export function validateSuiteExecutionContext({
  env,
  controllerRoot,
  candidateDir,
  runRoot,
}: {
  env: unknown;
  controllerRoot: unknown;
  candidateDir: unknown;
  runRoot: unknown;
}): SuiteContext {
  const controller = resolve(requireString(controllerRoot, "controller_root"));
  const candidate = resolve(requireString(candidateDir, "candidate_dir"));
  const run = resolve(requireString(runRoot, "run_root"));
  if (!isRecord(env)) fail("Environment eksekusi suite tidak valid");
  if (
    controller === candidate ||
    isWithin(controller, candidate) ||
    isWithin(candidate, controller)
  ) {
    fail("Direktori pengendali dan kandidat harus terpisah sepenuhnya");
  }
  if (isWithin(controller, run) || isWithin(run, controller)) {
    fail("Ruang run dan pengendali harus terpisah");
  }
  const executionRuntime = requireExecutionEnv(env, "STAGING_EXECUTION_RUNTIME");
  if (executionRuntime !== "supervisor-gpu-runtime") {
    fail(`Suite hanya boleh dijalankan supervisor pada runtime GPU, bukan: ${executionRuntime}`);
  }
  const assignmentDigest = requireExecutionEnv(env, "STAGING_ASSIGNMENT_DIGEST");
  if (!DIGEST_HEX.test(assignmentDigest)) fail("STAGING_ASSIGNMENT_DIGEST tidak valid");
  const receiverVm = requireExecutionEnv(env, "STAGING_RECEIVER_VM");
  if (!SAFE_ID.test(receiverVm)) fail("STAGING_RECEIVER_VM tidak valid");
  const gpuRuntime = requireExecutionEnv(env, "STAGING_GPU_RUNTIME");
  if (!SAFE_ID.test(gpuRuntime)) fail("STAGING_GPU_RUNTIME tidak valid");
  if (receiverVm === gpuRuntime) fail("VM penerima JIT dan runtime GPU tidak boleh sama");
  if (env["GEMASTIK_JIT_RECEIVER_VM"]) {
    fail("Suite menolak dijalankan di dalam VM penerima JIT");
  }
  for (const key of ["RUNNER_NAME", "RUNNER_TRACKING_ID", "RUNNER_TEMP", "GITHUB_ACTIONS"]) {
    const value = typeof env[key] === "string" ? env[key].trim() : "";
    if (value && value !== "false") {
      fail(`Suite tidak boleh dijalankan langsung oleh runner JIT (${key})`);
    }
  }
  const runId = requirePositiveInteger(env["GITHUB_RUN_ID"], "GITHUB_RUN_ID");
  const runAttempt = requirePositiveInteger(env["GITHUB_RUN_ATTEMPT"], "GITHUB_RUN_ATTEMPT");
  const runKey = `${String(runId)}-${String(runAttempt)}`;
  const expectedRunKey = requireString(env["STAGING_RUN_KEY"] ?? runKey, "STAGING_RUN_KEY");
  if (expectedRunKey !== runKey) fail("STAGING_RUN_KEY tidak cocok dengan identitas run");
  return {
    controllerRoot: controller,
    candidateDir: candidate,
    runRoot: run,
    assignmentDigest,
    receiverVm,
    gpuRuntime,
    runId: String(runId),
    runAttempt: String(runAttempt),
    runKey,
  };
}

function checkNoSymlinkParentDirectories(controllerRoot: string, filePath: string): void {
  const relativePath = relative(controllerRoot, dirname(filePath));
  if (relativePath === "") return;
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    fail("Path pengendali keluar dari controller root");
  }
  let current = controllerRoot;
  for (const segment of relativePath.split(/[\\/]+/)) {
    if (!segment) continue;
    current = join(current, segment);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      fail(`Direktori pengendali tepercaya tidak boleh symlink: ${relativePath}`);
    }
    if (!stat.isDirectory()) {
      fail(`Direktori pengendali tepercaya tidak valid: ${relativePath}`);
    }
  }
}

export function validateTrustedControllerLayout(controllerRootInput: unknown): {
  controllerRoot: string;
  files: Record<string, string>;
} {
  const controllerRoot = resolve(requireString(controllerRootInput, "controller_root"));
  const fileEntries: Array<[string, string]> = [];
  for (const relativePath of TRUSTED_CONTROLLER_FILES) {
    if (relativePath.startsWith("/") || relativePath.split("/").includes("..")) {
      fail(`Path pengendali tidak aman: ${relativePath}`);
    }
    const absolute = resolve(controllerRoot, relativePath);
    if (!isWithin(controllerRoot, absolute)) {
      fail(`Path pengendali keluar dari controller root: ${relativePath}`);
    }
    checkNoSymlinkParentDirectories(controllerRoot, absolute);
    checkRegularFile(
      absolute,
      `Berkas pengendali tepercaya hilang: ${relativePath}`,
      `Berkas pengendali tepercaya harus berkas reguler: ${relativePath}`,
    );
    fileEntries.push([relativePath, absolute]);
  }
  const files: Record<string, string> = Object.fromEntries(fileEntries);
  return { controllerRoot, files };
}

export function assertSuiteScriptInsideController(
  controllerRootInput: unknown,
  scriptPathInput: unknown,
): string {
  if (!scriptPathInput) fail("Path skrip suite tidak tersedia");
  const controllerRoot = resolve(requireString(controllerRootInput, "controller_root"));
  const scriptPath = resolve(requireString(scriptPathInput, "script_path"));
  if (!isWithin(controllerRoot, scriptPath)) {
    fail("Skrip suite harus berada di dalam direktori pengendali tepercaya");
  }
  checkNoSymlinkParentDirectories(controllerRoot, scriptPath);
  checkRegularFile(
    scriptPath,
    "Skrip suite pengendali harus berkas reguler",
    "Skrip suite pengendali harus berkas reguler",
  );
  return scriptPath;
}

export function assertRootlessDockerInfo(output: unknown): true {
  const securityOptions = requireString(output, "docker_security_options")
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!securityOptions.includes("name=rootless")) {
    fail("Runtime GPU wajib Docker rootless untuk suite staging");
  }
  return true;
}

function parseEnvFile(file: string): Record<string, string> {
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return {};
    throw error;
  }
  const entries: Array<[string, string]> = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index);
    const value = line.slice(index + 1);
    let parsedValue = value;
    try {
      const parsed: unknown = JSON.parse(value);
      if (value.startsWith('"') && typeof parsed === "string") parsedValue = parsed;
    } catch {
      parsedValue = value;
    }
    entries.push([key, parsedValue]);
  }
  return Object.fromEntries(entries);
}

const SAFE_INHERITED_ENV_KEYS = [
  "PATH",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "LANG",
  "LC_ALL",
  "TERM",
  "STAGING_EXECUTION_RUNTIME",
  "STAGING_ASSIGNMENT_DIGEST",
  "STAGING_RECEIVER_VM",
  "STAGING_GPU_RUNTIME",
  "STAGING_RUN_KEY",
  "STAGING_OLLAMA_TAGS_URL",
  "GITHUB_RUN_ID",
  "GITHUB_RUN_ATTEMPT",
  "GITHUB_REPOSITORY",
  "GITHUB_REPOSITORY_ID",
  "CANDIDATE_SHA",
  "EXPECTED_MAIN_SHA",
  "CORRELATION_ID",
  "MODE",
  "E2E_CONTROLLED_PAGE_URL",
] as const;

export function buildBaseEnvironment(
  processEnv: NodeJS.ProcessEnv,
  runtimeEnv: Record<string, string>,
  runRoot: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_INHERITED_ENV_KEYS) {
    const value = processEnv[key];
    if (typeof value === "string" && value.length > 0) env[key] = value;
  }
  const inheritedPath = env["PATH"];
  const dockerHost = processEnv["DOCKER_HOST"];
  if (typeof dockerHost === "string" && dockerHost.startsWith("unix:///")) {
    env["DOCKER_HOST"] = dockerHost;
  }
  const home = join(runRoot, "home");
  const tmp = join(runRoot, "tmp");
  const cache = join(runRoot, "cache");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const npmCache = runtimeEnv["NPM_CONFIG_CACHE"] ?? join(cache, "npm");
  mkdirSync(npmCache, { recursive: true, mode: 0o700 });
  return {
    ...env,
    ...runtimeEnv,
    ...(typeof inheritedPath === "string" && inheritedPath.length > 0
      ? { PATH: inheritedPath }
      : {}),
    HOME: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    XDG_CACHE_HOME: cache,
    NPM_CONFIG_CACHE: npmCache,
    npm_config_cache: npmCache,
    PLAYWRIGHT_BROWSERS_PATH: runtimeEnv["PLAYWRIGHT_BROWSERS_PATH"] ?? join(cache, "playwright"),
    PIP_CACHE_DIR: runtimeEnv["PIP_CACHE_DIR"] ?? join(cache, "pip"),
    TRIVY_CACHE_DIR: runtimeEnv["TRIVY_CACHE_DIR"] ?? join(cache, "trivy"),
  };
}

function requireRuntimeValue(runtimeEnv: Record<string, string>, key: string): string {
  const value = runtimeEnv[key];
  if (typeof value !== "string" || value.length === 0) {
    fail(`runtime.env staging tidak memuat ${key}`);
  }
  return value;
}

function loopbackServiceUrl(
  runtimeEnv: Record<string, string>,
  portKey: string,
  pathname = "",
): string {
  const port = Number(requireRuntimeValue(runtimeEnv, portKey));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    fail(`Port staging tidak valid pada ${portKey}`);
  }
  return `http://127.0.0.1:${String(port)}${pathname}`;
}

function controlledPageUrl(runKey: string): string {
  return `http://${STAGING_CONTROLLED_PAGE_HOST}/berita-${runKey}`;
}

function controlledPageOverrideYaml(options: { runKey: string; image: string }): string {
  const token = `PUBLIK-SINTETIS-${options.runKey.toUpperCase()}`;
  const safeRunKey = options.runKey.replace(/[^A-Za-z0-9_-]/g, "");
  const safeToken = token.replace(/[^A-Za-z0-9_-]/g, "");
  const expectedPath = `/berita-${safeRunKey}`;
  const html = [
    '<!doctype html><html lang="id"><head><meta charset="utf-8" />',
    "<title>Berita Kendali Sintetis " + safeRunKey + "</title>",
    '<meta name="description" content="Halaman uji terkendali ' + safeToken + '" />',
    "</head><body><main>",
    "<h1>Berita Kendali Sintetis</h1>",
    "<p>Penanda halaman: " + safeToken + ".</p>",
    "<p>Konten ini disajikan oleh server halaman yang dikendalikan tim pengujian.</p>",
    "</main></body></html>",
  ].join("");
  const serverScript = [
    "const { createServer } = require('node:http');",
    `const expectedPath = ${JSON.stringify(expectedPath)};`,
    `const html = ${JSON.stringify(html)};`,
    "createServer((request, response) => {",
    "  const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;",
    "  if (pathname !== expectedPath) {",
    "    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });",
    "    response.end('not found');",
    "    return;",
    "  }",
    "  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });",
    "  response.end(html);",
    "}).listen(80, '0.0.0.0');",
  ].join("\n");
  const healthcheckScript = [
    `fetch(${JSON.stringify(`http://127.0.0.1${expectedPath}`)})`,
    ".then((response) => {",
    "  if (!response.ok) throw new Error('HTTP ' + response.status);",
    "  return response.text();",
    "})",
    ".then((text) => {",
    `  if (!text.includes(${JSON.stringify(safeToken)})) throw new Error('token');`,
    "  process.exit(0);",
    "})",
    ".catch(() => process.exit(1));",
  ].join("\n");
  return [
    "services:",
    "  staging-controlled-page:",
    `    image: ${JSON.stringify(options.image)}`,
    "    pull_policy: never",
    "    build: !reset null",
    '    restart: "no"',
    '    user: "0:0"',
    "    read_only: true",
    "    cap_drop:",
    "      - ALL",
    "    cap_add:",
    "      - NET_BIND_SERVICE",
    "    security_opt:",
    '      - "no-new-privileges:true"',
    "    tmpfs:",
    '      - "/tmp:size=16m"',
    `    command: ${JSON.stringify(["node", "-e", serverScript])}`,
    "    healthcheck:",
    "      test:",
    '        - "CMD"',
    '        - "node"',
    '        - "-e"',
    `        - ${JSON.stringify(healthcheckScript)}`,
    "      interval: 5s",
    "      timeout: 3s",
    "      retries: 12",
    "    labels:",
    `      gemastik.ephemeral.run: ${JSON.stringify(options.runKey)}`,
    "    networks:",
    "      staging-shared:",
    "        aliases:",
    `          - ${STAGING_CONTROLLED_PAGE_HOST}`,
    "",
  ].join("\n");
}

export interface BuildE2eEnvironmentOptions {
  baseEnv: NodeJS.ProcessEnv;
  runtimeEnv: Record<string, string>;
  runRoot: string;
  runKey: string;
  imageTags: Record<string, string>;
}

export function buildE2eEnvironment(options: BuildE2eEnvironmentOptions): NodeJS.ProcessEnv {
  const { baseEnv, runtimeEnv, runRoot, runKey, imageTags } = options;
  const reportDir = join(runRoot, "evidence", "e2e");
  const stateFile = join(reportDir, "state.json");
  mkdirSync(reportDir, { recursive: true, mode: 0o700 });
  const imageEnvEntries: Array<[string, string]> = [];
  for (const [service, tag] of Object.entries(imageTags)) {
    const key = `E2E_IMAGE_${service.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
    imageEnvEntries.push([key, tag]);
  }
  const configuredControlledPage = baseEnv["E2E_CONTROLLED_PAGE_URL"]?.trim();
  const controlledPageUrl =
    configuredControlledPage && configuredControlledPage.length > 0
      ? configuredControlledPage
      : `http://controlled.synthetic.test/berita-${runKey}`;
  const configuredOllamaTags =
    baseEnv["STAGING_OLLAMA_TAGS_URL"]?.trim() || runtimeEnv["STAGING_OLLAMA_TAGS_URL"]?.trim();
  const ollamaTagsUrl =
    configuredOllamaTags && configuredOllamaTags.length > 0
      ? configuredOllamaTags
      : STAGING_OLLAMA_TAGS_URL;
  const institutionPassword =
    baseEnv["E2E_INSTITUTION_ADMIN_PASSWORD"]?.trim() || `Inst-${runKey}-Sintetis!1`;
  const institutionEmail =
    baseEnv["E2E_INSTITUTION_ADMIN_EMAIL"]?.trim() || `institusi-admin-${runKey}@staging.invalid`;
  const institutionName =
    baseEnv["E2E_INSTITUTION_ADMIN_NAME"]?.trim() || `Admin Instansi Sintetis ${runKey}`;
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    E2E_SYNTHETIC_RUN_ID: runKey,
    E2E_REPORT_DIR: reportDir,
    E2E_SYNTHETIC_BUILD: "0",
    E2E_SYNTHETIC_EXTERNAL: "1",
    E2E_PLATFORM_WEB_URL: loopbackServiceUrl(runtimeEnv, "PLATFORM_WEB_PORT"),
    E2E_PLATFORM_API_URL: loopbackServiceUrl(runtimeEnv, "PLATFORM_API_PORT"),
    E2E_PPID_WEB_URL: loopbackServiceUrl(runtimeEnv, "PPID_WEB_PORT"),
    E2E_PPID_API_URL: loopbackServiceUrl(runtimeEnv, "PPID_API_PORT"),
    E2E_PPID_MCP_URL: loopbackServiceUrl(runtimeEnv, "PPID_MCP_PORT"),
    E2E_DUKCAPIL_API_URL: loopbackServiceUrl(runtimeEnv, "DUKCAPIL_API_PORT"),
    E2E_DUKCAPIL_MCP_URL: loopbackServiceUrl(runtimeEnv, "DUKCAPIL_MCP_PORT"),
    E2E_DPMPTSP_API_URL: loopbackServiceUrl(runtimeEnv, "DPMPTSP_API_PORT"),
    E2E_DPMPTSP_MCP_URL: loopbackServiceUrl(runtimeEnv, "DPMPTSP_MCP_PORT"),
    E2E_CONTROLLED_PAGE_URL: controlledPageUrl,
    E2E_STATE_FILE: stateFile,
    STAGING_OLLAMA_TAGS_URL: ollamaTagsUrl,
    E2E_DB_HOST: "127.0.0.1",
    E2E_DB_PORT: requireRuntimeValue(runtimeEnv, "PLATFORM_DB_PORT"),
    E2E_DB_USER: requireRuntimeValue(runtimeEnv, "POSTGRES_USER"),
    E2E_DB_PASSWORD: requireRuntimeValue(runtimeEnv, "POSTGRES_PASSWORD"),
    E2E_DB_NAME: requireRuntimeValue(runtimeEnv, "POSTGRES_DB"),
    E2E_PLATFORM_ADMIN_EMAIL: requireRuntimeValue(runtimeEnv, "BOOTSTRAP_ADMIN_EMAIL"),
    E2E_PLATFORM_ADMIN_PASSWORD: requireRuntimeValue(runtimeEnv, "BOOTSTRAP_ADMIN_PASSWORD"),
    E2E_PLATFORM_ADMIN_NAME: runtimeEnv["BOOTSTRAP_ADMIN_NAME"] ?? "Staging Admin",
    E2E_PPID_ADMIN_USERNAME: requireRuntimeValue(runtimeEnv, "PPID_ADMIN_USERNAME"),
    E2E_PPID_ADMIN_PASSWORD: requireRuntimeValue(runtimeEnv, "PPID_ADMIN_PASSWORD"),
    E2E_PPID_INTEGRATION_TOKEN: requireRuntimeValue(runtimeEnv, "PPID_INTEGRATION_TOKEN"),
    E2E_PPID_MCP_TOKEN: requireRuntimeValue(runtimeEnv, "PPID_MCP_ACCESS_TOKEN"),
    E2E_DUKCAPIL_ADMIN_USERNAME: requireRuntimeValue(runtimeEnv, "DUKCAPIL_ADMIN_USERNAME"),
    E2E_DUKCAPIL_ADMIN_PASSWORD: requireRuntimeValue(runtimeEnv, "DUKCAPIL_ADMIN_PASSWORD"),
    E2E_DUKCAPIL_INTEGRATION_TOKEN: requireRuntimeValue(runtimeEnv, "DUKCAPIL_INTEGRATION_TOKEN"),
    E2E_DUKCAPIL_MCP_TOKEN: requireRuntimeValue(runtimeEnv, "DUKCAPIL_MCP_ACCESS_TOKEN"),
    E2E_DPMPTSP_ADMIN_USERNAME: requireRuntimeValue(runtimeEnv, "DPMPTSP_ADMIN_USERNAME"),
    E2E_DPMPTSP_ADMIN_PASSWORD: requireRuntimeValue(runtimeEnv, "DPMPTSP_ADMIN_PASSWORD"),
    E2E_DPMPTSP_INTEGRATION_TOKEN: requireRuntimeValue(runtimeEnv, "DPMPTSP_INTEGRATION_TOKEN"),
    E2E_DPMPTSP_MCP_TOKEN: requireRuntimeValue(runtimeEnv, "DPMPTSP_MCP_ACCESS_TOKEN"),
    E2E_INSTITUTION_ADMIN_EMAIL: institutionEmail,
    E2E_INSTITUTION_ADMIN_PASSWORD: institutionPassword,
    E2E_INSTITUTION_ADMIN_NAME: institutionName,
    ...Object.fromEntries(imageEnvEntries),
  };
  delete env["E2E_MOCK_AI_URL"];
  return env;
}

export function buildComposeImageOverrideYaml(
  services: readonly string[],
  serviceImages: Record<string, string>,
): string {
  const lines: string[] = ["services:"];
  let count = 0;
  for (const service of [...new Set(services)].sort()) {
    const image = serviceImages[service];
    if (!image) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(service)) {
      fail(`Nama layanan Compose tidak valid: ${service}`);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(image) || image.includes("..")) {
      fail(`Referensi image tidak valid untuk ${service}: ${image}`);
    }
    lines.push(
      `  ${service}:`,
      `    image: ${JSON.stringify(image)}`,
      "    pull_policy: never",
      "    build: !reset null",
    );
    count += 1;
  }
  if (count === 0) return "";
  return `${lines.join("\n")}\n`;
}

interface SuiteComposeComponentPlan {
  component: string;
  baseFile: string;
  overrideFile: string;
  projectName: string;
  projectSuffix: string;
  services: string[];
}

interface SuiteComposePlan {
  schemaVersion: 1;
  repoRoot: string;
  envFile: string;
  components: SuiteComposeComponentPlan[];
}

function loadSuiteComposePlan(runRoot: string): SuiteComposePlan {
  const planFile = join(runRoot, "config", "compose-plan.json");
  let raw: unknown;
  try {
    raw = parseJson(readFileSync(planFile, "utf8"), "rencana Compose staging");
  } catch {
    fail("Rencana Compose staging tidak ditemukan atau rusak");
  }
  if (
    !isRecord(raw) ||
    raw["schemaVersion"] !== 1 ||
    typeof raw["repoRoot"] !== "string" ||
    typeof raw["envFile"] !== "string" ||
    !isUnknownArray(raw["components"]) ||
    raw["components"].length === 0
  ) {
    fail("Struktur rencana Compose staging tidak valid");
  }
  const components: SuiteComposeComponentPlan[] = [];
  for (const entry of raw["components"]) {
    if (
      !isRecord(entry) ||
      typeof entry["component"] !== "string" ||
      typeof entry["baseFile"] !== "string" ||
      typeof entry["overrideFile"] !== "string" ||
      typeof entry["projectName"] !== "string" ||
      typeof entry["projectSuffix"] !== "string" ||
      !isUnknownArray(entry["services"])
    ) {
      fail("Entri rencana Compose staging tidak valid");
    }
    const services = entry["services"].map((service) => requireString(service, "service"));
    components.push({
      component: entry["component"],
      baseFile: entry["baseFile"],
      overrideFile: entry["overrideFile"],
      projectName: entry["projectName"],
      projectSuffix: entry["projectSuffix"],
      services,
    });
  }
  return {
    schemaVersion: 1,
    repoRoot: resolve(raw["repoRoot"]),
    envFile: resolve(raw["envFile"]),
    components,
  };
}

function isExternalComposeResource(value: unknown): boolean {
  return isRecord(value) && value["external"] === true;
}

function parseComposeVolumeValue(
  value: unknown,
): { type: "bind" | "volume" | "tmpfs"; source: string; target: string; readOnly: boolean } | null {
  if (typeof value === "string") {
    const [source = "", target = "", mode = ""] = value.split(":");
    if (!source || !target) return null;
    if (source.startsWith("/") || source.startsWith(".") || source.startsWith("~")) {
      return {
        type: "bind",
        source,
        target,
        readOnly: /(?:^|,)ro(?:,|$)/.test(mode),
      };
    }
    return { type: "volume", source, target, readOnly: /(?:^|,)ro(?:,|$)/.test(mode) };
  }
  if (!isRecord(value)) return null;
  const typeRaw = typeof value["type"] === "string" ? value["type"] : "volume";
  const type = typeRaw === "bind" || typeRaw === "tmpfs" ? typeRaw : "volume";
  const source = typeof value["source"] === "string" ? value["source"] : "";
  const target = typeof value["target"] === "string" ? value["target"] : "";
  const readOnly = value["read_only"] === true || value["readonly"] === true;
  return { type, source, target, readOnly };
}

function isProductionDataMount(source: string): boolean {
  const normalized = resolve(source);
  const root = resolve("/mnt/model-storage");
  if (!isWithin(root, normalized)) return false;
  return !isWithin(join(root, "ci-cache"), normalized);
}

export function validateStagingComposeConfig(
  input: unknown,
  options: {
    runRoot: string;
    approvedReadOnlyCacheRoots: string[];
    expectedProjectPrefix?: string | undefined;
  },
): void {
  if (!isRecord(input)) fail("Hasil docker compose config tidak valid");
  const errors: string[] = [];
  if (
    options.expectedProjectPrefix &&
    typeof input["name"] === "string" &&
    !input["name"].startsWith(options.expectedProjectPrefix)
  ) {
    errors.push(`Nama proyek Compose tidak cocok: ${input["name"]}`);
  }
  const volumesTop = isRecord(input["volumes"]) ? input["volumes"] : {};
  for (const [name, definition] of Object.entries(volumesTop)) {
    if (isExternalComposeResource(definition))
      errors.push(`Volume eksternal tidak diizinkan: ${name}`);
  }
  const networksTop = isRecord(input["networks"]) ? input["networks"] : {};
  for (const [name, definition] of Object.entries(networksTop)) {
    if (isExternalComposeResource(definition))
      errors.push(`Jaringan eksternal tidak diizinkan: ${name}`);
  }
  const services = isRecord(input["services"]) ? input["services"] : {};
  if (services["ollama"] !== undefined) {
    errors.push("Layanan ollama lokal tidak diizinkan pada staging host-only");
  }
  for (const [serviceName, serviceRaw] of Object.entries(services)) {
    if (!isRecord(serviceRaw)) {
      errors.push(`Definisi layanan tidak valid: ${serviceName}`);
      continue;
    }
    const environment = isRecord(serviceRaw["environment"]) ? serviceRaw["environment"] : {};
    if (
      "ALLOW_LOCAL_WEBHOOKS" in environment &&
      serviceName !== "firecrawl-api" &&
      serviceName !== "firecrawl-playwright"
    ) {
      errors.push(`Layanan ${serviceName} tidak boleh memakai ALLOW_LOCAL_WEBHOOKS pada staging`);
    }
    const ollamaConsumers = ["OLLAMA_BASE_URL", "AI_PLANE_OLLAMA_URL"].filter(
      (key) => key in environment,
    );
    for (const key of ollamaConsumers) {
      if (environment[key] !== STAGING_OLLAMA_BASE_URL) {
        errors.push(
          `Layanan ${serviceName} wajib memakai ${key}=${STAGING_OLLAMA_BASE_URL}, bukan ${String(environment[key])}`,
        );
      }
    }
    const extraHosts = parseExtraHosts(serviceRaw);
    for (const [host, address] of extraHosts) {
      if (address === "host-gateway" || address === "host-gateway-v6") {
        errors.push(
          `Layanan ${serviceName} tidak boleh memakai ${host}:${address} untuk Ollama host`,
        );
      }
    }
    if (ollamaConsumers.length > 0) {
      const mapped = extraHosts.get("host.docker.internal");
      if (!isValidHostIpv4(mapped)) {
        errors.push(`Layanan ${serviceName} wajib memetakan host.docker.internal ke IP host valid`);
      }
    }
    if (serviceRaw["privileged"] === true) {
      errors.push(`Layanan ${serviceName} tidak boleh privileged`);
    }
    for (const key of ["pid", "ipc", "uts", "userns_mode", "cgroup"]) {
      if (serviceRaw[key] === "host") {
        errors.push(`Layanan ${serviceName} tidak boleh memakai mode host pada ${key}`);
      }
    }
    const networkMode = serviceRaw["network_mode"];
    if (networkMode === "host" || networkMode === "service:host" || networkMode === "container") {
      errors.push(`Layanan ${serviceName} tidak boleh memakai network_mode ${networkMode}`);
    }
    const serviceNetworksRaw = serviceRaw["networks"];
    const serviceNetworks = isRecord(serviceNetworksRaw)
      ? Object.keys(serviceNetworksRaw)
      : isUnknownArray(serviceNetworksRaw)
        ? serviceNetworksRaw.filter((entry): entry is string => typeof entry === "string")
        : [];
    for (const networkName of serviceNetworks) {
      if (networkName !== "staging-shared") {
        errors.push(
          `Layanan ${serviceName} wajib hanya memakai jaringan staging-shared, ditemukan ${networkName}`,
        );
      }
    }
    const capAdd = isUnknownArray(serviceRaw["cap_add"]) ? serviceRaw["cap_add"] : [];
    if (capAdd.includes("ALL") || capAdd.includes("SYS_ADMIN")) {
      errors.push(`Layanan ${serviceName} tidak boleh menambah kapabilitas berbahaya`);
    }
    if (isUnknownArray(serviceRaw["devices"]) && serviceRaw["devices"].length > 0) {
      errors.push(`Layanan ${serviceName} tidak boleh memetakan device host langsung`);
    }
    const volumes = isUnknownArray(serviceRaw["volumes"]) ? serviceRaw["volumes"] : [];
    for (const volume of volumes) {
      const parsed = parseComposeVolumeValue(volume);
      if (!parsed) {
        errors.push(`Volume layanan ${serviceName} tidak valid`);
        continue;
      }
      if (parsed.type !== "bind") continue;
      const source = parsed.source;
      const normalized = resolve(source);
      if (
        /(?:^|[\\/])\.ssh(?:[\\/]|$)/i.test(source) ||
        normalized.toLowerCase().includes("docker.sock") ||
        source.startsWith("\\\\") ||
        normalized.includes("/var/run/docker.sock")
      ) {
        errors.push(`Layanan ${serviceName} me-mount jalur terlarang: ${source}`);
        continue;
      }
      const inRun = isWithin(options.runRoot, normalized);
      const inApproved = options.approvedReadOnlyCacheRoots.some((root) =>
        isWithin(root, normalized),
      );
      if (!inRun && !(inApproved && parsed.readOnly)) {
        errors.push(
          `Bind mount ${serviceName} di luar ruang run atau cache baca-saja yang disetujui: ${source}`,
        );
        continue;
      }
      if (isProductionDataMount(normalized)) {
        errors.push(`Layanan ${serviceName} me-mount data produksi: ${source}`);
      }
    }
    const envFiles = isUnknownArray(serviceRaw["env_file"]) ? serviceRaw["env_file"] : [];
    for (const envFile of envFiles) {
      const envPath = isRecord(envFile)
        ? typeof envFile["path"] === "string"
          ? envFile["path"]
          : ""
        : typeof envFile === "string"
          ? envFile
          : "";
      if (envPath && !isWithin(options.runRoot, resolve(envPath))) {
        errors.push(`env_file layanan ${serviceName} harus berada di ruang run: ${envPath}`);
      }
    }
    const ports = isUnknownArray(serviceRaw["ports"]) ? serviceRaw["ports"] : [];
    for (const port of ports) {
      const hostIp = isRecord(port) && typeof port["host_ip"] === "string" ? port["host_ip"] : "";
      if (hostIp && hostIp !== "127.0.0.1" && hostIp !== "::1") {
        errors.push(`Port layanan ${serviceName} harus terikat loopback, ditemukan ${hostIp}`);
      }
    }
  }
  if (errors.length > 0) fail(errors.join("; "));
}

interface StagingGpuSample {
  deviceId: string;
  totalMiB: number;
  usedMiB: number;
  freeMiB: number;
}

function logStagingVram(runRoot: string, label: string, text: string): void {
  try {
    const logsDir = join(runRoot, "logs");
    mkdirSync(logsDir, { recursive: true, mode: 0o700 });
    appendFileSync(
      join(logsDir, "vram.log"),
      `${new Date().toISOString()} ${label}: ${text.replace(/\s+/g, " ").trim()}\n`,
      { mode: 0o600 },
    );
  } catch {
    void 0;
  }
}

function probeStagingGpu(runRoot: string, label: string): StagingGpuSample {
  const result = spawnSync(
    "nvidia-smi",
    ["--query-gpu=index,memory.total,memory.used,memory.free", "--format=csv,noheader,nounits"],
    { encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024 },
  );
  const raw = `${typeof result.stdout === "string" ? result.stdout : ""}\n${
    typeof result.stderr === "string" ? result.stderr : ""
  }`.trim();
  logStagingVram(runRoot, label, raw);
  if (result.error || result.status !== 0) {
    fail(
      `nvidia-smi gagal saat menyiapkan staging: ${
        result.error?.message ?? (typeof result.stderr === "string" ? result.stderr.trim() : "")
      }`,
    );
  }
  for (const line of raw.split(/\r?\n/)) {
    const columns = line.split(",").map((value) => value.trim());
    if (columns.length < 4) continue;
    const [deviceId, total, used, free] = columns;
    if (deviceId !== STAGING_GPU_DEVICE_ID) continue;
    const totalMiB = Number(total);
    const usedMiB = Number(used);
    const freeMiB = Number(free);
    if (![totalMiB, usedMiB, freeMiB].every((value) => Number.isFinite(value))) break;
    return { deviceId, totalMiB, usedMiB, freeMiB };
  }
  fail(`GPU staging device ${STAGING_GPU_DEVICE_ID} tidak ditemukan`);
}

function waitForStagingGpuCapacity(options: { runRoot: string; label: string }): void {
  const deadline = Date.now() + STAGING_GPU_WAIT_TIMEOUT_MS;
  for (;;) {
    const sample = probeStagingGpu(options.runRoot, options.label);
    if (sample.freeMiB >= STAGING_MIN_GPU_FREE_MIB) return;
    if (Date.now() >= deadline) {
      fail(
        `GPU staging device ${STAGING_GPU_DEVICE_ID} sibuk: bebas ${String(sample.freeMiB)} MiB < ${String(STAGING_MIN_GPU_FREE_MIB)} MiB setelah ${String(STAGING_GPU_WAIT_TIMEOUT_MS)} ms`,
      );
    }
    const delay = Math.min(STAGING_GPU_POLL_INTERVAL_MS, deadline - Date.now());
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, delay));
  }
}

function isVramAllocationFailureDiagnostic(text: string): boolean {
  return /out of memory|CUDA out of memory|No available memory|Free memory on device|gpu_memory_utilization|memory utilization|CUDNN_STATUS_ALLOC_FAILED|std::bad_alloc/i.test(
    text,
  );
}

function readComposeFailureDiagnostic(runRoot: string): string {
  try {
    const file = join(runRoot, "logs", "compose-failure.log");
    return existsSync(file) ? readFileSync(file, "utf8").slice(-3_500) : "";
  } catch {
    return "";
  }
}

function writeComposeFailureDiagnostic(options: {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  runRoot: string;
}): void {
  try {
    const ps = spawnSync("docker", [...options.args, "ps", "-a", "--format", "json"], {
      cwd: options.cwd,
      env: options.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const timeline = spawnSync(
      "docker",
      [
        ...options.args,
        "ps",
        "-a",
        "--format",
        "{{.Service}}\t{{.State}}\t{{.Health}}\t{{.ExitCode}}\t{{.Name}}",
      ],
      {
        cwd: options.cwd,
        env: options.env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    const psText = typeof ps.stdout === "string" ? ps.stdout : "";
    const timelineText = typeof timeline.stdout === "string" ? timeline.stdout : "";
    const failedServices = new Set<string>();
    const serviceOutput = timelineText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of serviceOutput) {
      const [service = "", state = "", health = "", exitCode = ""] = line.split("\t");
      if (!service) continue;
      const exited =
        exitCode !== "" && exitCode !== "0"
          ? true
          : state.toLowerCase() !== "running" || health.toLowerCase() === "unhealthy";
      if (exited || state.toLowerCase() === "restarting") failedServices.add(service);
    }
    const sections: string[] = [`--- compose ps ---\n${timelineText || psText}`];
    const failedSections: string[] = [];
    for (const service of failedServices) {
      const serviceLogs = spawnSync(
        "docker",
        [...options.args, "logs", "--no-color", "--tail", "200", service],
        {
          cwd: options.cwd,
          env: options.env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 30_000,
          maxBuffer: 8 * 1024 * 1024,
        },
      );
      failedSections.push(
        `--- failed service ${service} ---\n${typeof serviceLogs.stdout === "string" ? serviceLogs.stdout : ""}\n${
          typeof serviceLogs.stderr === "string" ? serviceLogs.stderr : ""
        }`,
      );
    }
    const logs = spawnSync("docker", [...options.args, "logs", "--no-color", "--tail", "80"], {
      cwd: options.cwd,
      env: options.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    sections.push(
      `--- compose logs tail ---\n${typeof logs.stdout === "string" ? logs.stdout : ""}\n${
        typeof logs.stderr === "string" ? logs.stderr : ""
      }`,
      ...failedSections,
    );
    const sanitized = redactOutput(sections.join("\n"), options.env).slice(-128 * 1024);
    const logsDir = join(options.runRoot, "logs");
    mkdirSync(logsDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(logsDir, "compose-failure.log"), sanitized, { mode: 0o600 });
  } catch {
    void 0;
  }
}

function startStagingCompose(options: {
  runRoot: string;
  runKey: string;
  baseEnv: NodeJS.ProcessEnv;
  runtimeEnv: Record<string, string>;
  serviceImages: Record<string, string>;
}): SuiteComposePlan {
  const plan = loadSuiteComposePlan(options.runRoot);
  if (!existsSync(plan.repoRoot)) fail("Repo root rencana Compose staging tidak ditemukan");
  const configDir = join(options.runRoot, "config");
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  if (!existsSync(plan.envFile)) fail("Env file Compose staging tidak ditemukan");
  const controlledPageImage = options.serviceImages["platform-web"];
  if (!controlledPageImage) fail("Image platform-web untuk halaman terkendali tidak tersedia");
  const controlledPageOverride = join(configDir, "override-controlled-page.yml");
  writeFileSync(
    controlledPageOverride,
    controlledPageOverrideYaml({ runKey: options.runKey, image: controlledPageImage }),
    { mode: 0o600 },
  );
  const approvedReadOnlyCacheRoots = [
    options.runtimeEnv["MODEL_CACHE_ROOT"] ?? "",
    plan.repoRoot,
  ].filter(Boolean);
  for (const component of plan.components) {
    const imageOverride = buildComposeImageOverrideYaml(component.services, options.serviceImages);
    const args = ["compose", "-p", component.projectName, "--env-file", plan.envFile];
    if (component.baseFile) {
      const baseFile = isAbsolute(component.baseFile)
        ? component.baseFile
        : resolve(plan.repoRoot, component.baseFile);
      args.push("-f", baseFile);
    }
    const overrideFile = isAbsolute(component.overrideFile)
      ? component.overrideFile
      : resolve(plan.repoRoot, component.overrideFile);
    args.push("-f", overrideFile);
    if (imageOverride) {
      const imageOverrideFile = join(configDir, `override-images-${component.component}.yml`);
      writeFileSync(imageOverrideFile, imageOverride, { mode: 0o600 });
      args.push("-f", imageOverrideFile);
    }
    if (component.component === "main") args.push("-f", controlledPageOverride);
    const configResult = run("docker", [...args, "config", "--format", "json"], {
      cwd: plan.repoRoot,
      env: options.baseEnv,
      label: `validasi compose ${component.component}`,
      timeoutMs: 120_000,
    });
    const parsedConfig = parseJsonOutput(configResult.stdout, `compose ${component.component}`);
    validateStagingComposeConfig(parsedConfig, {
      runRoot: resolve(options.runRoot),
      approvedReadOnlyCacheRoots,
      expectedProjectPrefix: component.projectName,
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      waitForStagingGpuCapacity({
        runRoot: options.runRoot,
        label: `${component.component} sebelum startup percobaan ${String(attempt + 1)}`,
      });
      try {
        run(
          "docker",
          [
            ...args,
            "up",
            "-d",
            "--no-build",
            "--wait",
            "--wait-timeout",
            "600",
            "--remove-orphans",
          ],
          {
            cwd: plan.repoRoot,
            env: options.baseEnv,
            label: `startup compose ${component.component}`,
            timeoutMs: 900_000,
          },
        );
        break;
      } catch (error) {
        writeComposeFailureDiagnostic({
          args,
          cwd: plan.repoRoot,
          env: options.baseEnv,
          runRoot: options.runRoot,
        });
        const diagnostic = readComposeFailureDiagnostic(options.runRoot);
        if (attempt === 0 && isVramAllocationFailureDiagnostic(diagnostic)) {
          logStagingVram(
            options.runRoot,
            "compose-retry",
            `kegagalan alokasi VRAM pada ${component.component}; membersihkan lalu mengulang`,
          );
          run("docker", [...args, "down", "-v", "--remove-orphans"], {
            cwd: plan.repoRoot,
            env: options.baseEnv,
            label: `cleanup percobaan gagal ${component.component}`,
            timeoutMs: 180_000,
          });
          continue;
        }
        const detail = [error instanceof Error ? error.message : String(error), diagnostic]
          .filter(Boolean)
          .join("\n");
        throw new Error(detail);
      }
    }
  }
  return plan;
}

function grantMirrorReadAccess(root: string): void {
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      chmodSync(current, (stat.mode & 0o777) | 0o055);
      for (const entry of readdirSync(current)) stack.push(join(current, entry));
    } else if (stat.isFile()) {
      chmodSync(current, (stat.mode & 0o777) | 0o044);
    }
  }
}

function symlinkStagingPath(target: string, linkPath: string): void {
  const targetStat = statSync(target);
  symlinkSync(
    target,
    linkPath,
    targetStat.isDirectory() ? (process.platform === "win32" ? "junction" : "dir") : "file",
  );
}

function loadTrustedDependencyLayout(controllerRootInput: unknown): {
  controllerRoot: string;
  controllerModules: string;
  packages: Record<string, unknown>;
  workspaceLinks: Map<string, string>;
} {
  const controllerRoot = resolve(requireString(controllerRootInput, "controller_root"));
  const controllerModules = join(controllerRoot, "node_modules");
  const lockFile = join(controllerRoot, "package-lock.json");
  if (!existsSync(controllerModules)) {
    fail("node_modules pengendali tepercaya tidak ditemukan");
  }
  if (!existsSync(lockFile)) fail("package-lock pengendali tepercaya tidak ditemukan");
  const lock = parseJson(readFileSync(lockFile, "utf8"), "package-lock pengendali tepercaya");
  if (!isRecord(lock) || !isRecord(lock["packages"])) {
    fail("package-lock pengendali tepercaya tidak valid");
  }
  const packages = lock["packages"];
  const workspaceLinks = new Map<string, string>();
  for (const [key, rawEntry] of Object.entries(packages)) {
    if (!isRecord(rawEntry) || rawEntry["link"] !== true) continue;
    const resolved = rawEntry["resolved"];
    if (key.startsWith("node_modules/") && typeof resolved === "string" && resolved.length > 0) {
      workspaceLinks.set(key, resolved);
    }
  }
  const dependencyErrors: string[] = [];
  for (const [key, rawEntry] of Object.entries(packages)) {
    if (!isRecord(rawEntry) || rawEntry["link"] === true) continue;
    const version = rawEntry["version"];
    if (typeof version !== "string") continue;
    const installedPath =
      key.startsWith("node_modules/") || /^(?:packages|systems)\/.+\/node_modules\//.test(key)
        ? join(controllerRoot, key)
        : null;
    if (!installedPath) continue;
    const packageFile = join(installedPath, "package.json");
    if (!existsSync(packageFile)) {
      if (rawEntry["optional"] !== true) dependencyErrors.push(`${key} tidak terpasang`);
      continue;
    }
    let installedVersion: unknown = null;
    try {
      const installed: unknown = JSON.parse(readFileSync(packageFile, "utf8"));
      installedVersion = isRecord(installed) ? installed["version"] : null;
    } catch {
      installedVersion = null;
    }
    if (installedVersion !== version) {
      dependencyErrors.push(`${key} versi ${String(installedVersion)} bukan ${version}`);
    }
  }
  if (dependencyErrors.length > 0) {
    fail(
      `Dependency pengendali tepercaya tidak cocok dengan package-lock: ${dependencyErrors.slice(0, 5).join("; ")}`,
    );
  }
  return { controllerRoot, controllerModules, packages, workspaceLinks };
}

export function validateTrustedMirrorDependencies(controllerRootInput: unknown): void {
  loadTrustedDependencyLayout(controllerRootInput);
}

export function prepareTrustedMirrorDependencies(options: {
  controllerRoot: string;
  mirrorRoot: string;
}): void {
  const { controllerRoot, controllerModules, packages, workspaceLinks } =
    loadTrustedDependencyLayout(options.controllerRoot);
  const mirrorRoot = resolve(options.mirrorRoot);
  const mirrorModules = join(mirrorRoot, "node_modules");
  if (existsSync(mirrorModules)) rmSync(mirrorModules, { recursive: true, force: true });
  mkdirSync(mirrorModules, { recursive: true, mode: 0o755 });
  for (const entry of readdirSync(controllerModules, { withFileTypes: true })) {
    const name = entry.name;
    const topKey = `node_modules/${name}`;
    if (workspaceLinks.has(topKey)) continue;
    const source = join(controllerModules, name);
    if (name.startsWith("@")) {
      const scopeLinkKeys = [...workspaceLinks.keys()].filter((key) =>
        key.startsWith(`${topKey}/`),
      );
      if (scopeLinkKeys.length === 0) {
        symlinkStagingPath(source, join(mirrorModules, name));
        continue;
      }
      const mirrorScope = join(mirrorModules, name);
      mkdirSync(mirrorScope, { recursive: true, mode: 0o755 });
      for (const child of readdirSync(source)) {
        const childKey = `${topKey}/${child}`;
        if (workspaceLinks.has(childKey)) continue;
        symlinkStagingPath(join(source, child), join(mirrorScope, child));
      }
      continue;
    }
    symlinkStagingPath(source, join(mirrorModules, name));
  }
  for (const [key, workspaceRelative] of workspaceLinks) {
    const target = resolve(mirrorRoot, workspaceRelative);
    if (!isWithin(mirrorRoot, target) || target === mirrorRoot) {
      fail(`Link workspace tidak valid pada package-lock: ${key}`);
    }
    if (!existsSync(join(target, "package.json"))) {
      fail(`Workspace kandidat untuk ${key} tidak ditemukan`);
    }
    const destination = join(mirrorRoot, key);
    mkdirSync(dirname(destination), { recursive: true, mode: 0o755 });
    symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
  }
  for (const workspaceRelative of new Set(workspaceLinks.values())) {
    const normalized = workspaceRelative.replace(/\\/g, "/").replace(/\/+$/, "");
    const nestedPrefix = `${normalized}/node_modules/`;
    if (!Object.keys(packages).some((key) => key.startsWith(nestedPrefix))) continue;
    const controllerWorkspaceModules = join(controllerRoot, normalized, "node_modules");
    if (!existsSync(controllerWorkspaceModules)) {
      fail(`node_modules workspace ${normalized} tidak ditemukan di pengendali tepercaya`);
    }
    const mirrorWorkspace = join(mirrorRoot, normalized);
    if (!existsSync(mirrorWorkspace)) {
      fail(`Workspace kandidat ${normalized} tidak ditemukan`);
    }
    const mirrorWorkspaceModules = join(mirrorWorkspace, "node_modules");
    if (existsSync(mirrorWorkspaceModules)) {
      rmSync(mirrorWorkspaceModules, { recursive: true, force: true });
    }
    symlinkSync(
      controllerWorkspaceModules,
      mirrorWorkspaceModules,
      process.platform === "win32" ? "junction" : "dir",
    );
  }
}

function prepareCandidateMirror(options: {
  candidateDir: string;
  candidateSha: string;
  controllerRoot: string;
  runRoot: string;
  baseEnv: NodeJS.ProcessEnv;
}): string {
  const mirrorRoot = join(options.runRoot, "deps", "candidate-mirror");
  if (isWithin(options.candidateDir, mirrorRoot) || isWithin(options.controllerRoot, mirrorRoot)) {
    fail("Mirror kandidat tidak boleh berada di dalam checkout kandidat atau pengendali");
  }
  mkdirSync(dirname(mirrorRoot), { recursive: true, mode: 0o700 });
  if (existsSync(mirrorRoot)) rmSync(mirrorRoot, { recursive: true, force: true });
  run("git", ["clone", "--quiet", "--no-checkout", "--shared", options.candidateDir, mirrorRoot], {
    cwd: options.runRoot,
    env: options.baseEnv,
    label: "mirror checkout kandidat",
  });
  run("git", ["-C", mirrorRoot, "checkout", "--quiet", "--detach", options.candidateSha], {
    cwd: options.runRoot,
    env: options.baseEnv,
    label: "checkout mirror kandidat",
  });
  const trustedE2eDir = join(options.controllerRoot, "e2e");
  if (!existsSync(join(trustedE2eDir, "synthetic", "run.ts"))) {
    fail("Harness E2E pengendali tepercaya tidak ditemukan");
  }
  const mirrorE2e = join(mirrorRoot, "e2e");
  if (existsSync(mirrorE2e)) rmSync(mirrorE2e, { recursive: true, force: true });
  cpSync(trustedE2eDir, mirrorE2e, { recursive: true, dereference: true });
  prepareTrustedMirrorDependencies({
    controllerRoot: options.controllerRoot,
    mirrorRoot,
  });
  grantMirrorReadAccess(mirrorRoot);
  return mirrorRoot;
}

function redactOutput(text: string, env: NodeJS.ProcessEnv): string {
  let sanitized = text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    )
    .replace(
      /(\b(?:authorization|proxy-authorization)\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|session[_-]?secret|authorization|credential)[A-Za-z0-9_-]*\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1[REDACTED]",
    );
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || value.length < 4) continue;
    if (
      !/(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|credential|private[_-]?key)/i.test(
        key,
      )
    ) {
      continue;
    }
    sanitized = sanitized.split(value).join("[REDACTED]");
  }
  return sanitized;
}

function run(command: string, args: readonly string[], options: ListRunOptions): ListRunResult {
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 128 * 1024 * 1024,
    timeout: options.timeoutMs,
  });
  const durationMs = Date.now() - started;
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  if (stdout) process.stdout.write(redactOutput(stdout, options.env));
  if (stderr) process.stderr.write(redactOutput(stderr, options.env));
  if (result.error) fail(`${options.label ?? command} gagal: ${result.error.message}`);
  if (result.status !== 0) {
    const combined = `${stdout}\n${stderr}`.trim();
    const detail = combined ? redactOutput(combined.slice(-2_000), options.env) : "";
    fail(
      `${options.label ?? command} gagal dengan kode ${String(result.status)}${
        detail ? `: ${detail}` : ""
      }`,
    );
  }
  return { stdout, durationMs };
}

export function withStagingCacheBuilder(
  runRoot: string,
  runKey: string,
  env: NodeJS.ProcessEnv,
  build: (builder: string) => void,
): void {
  const builder = `gemastik-builder-${runKey}`;
  const config = join(runRoot, "tmp", `${builder}.toml`);
  writeFileSync(config, "[system]\nmaxRegistryConcurrency = 1\n", { mode: 0o600, flag: "wx" });
  const options = { cwd: runRoot, env, timeoutMs: 60_000 };
  run(
    "docker",
    [
      "buildx",
      "create",
      "--name",
      builder,
      "--node",
      `${builder}0`,
      "--driver",
      "docker-container",
      "--driver-opt",
      `image=${STAGING_BUILDKIT_IMAGE}`,
      "--buildkitd-config",
      config,
    ],
    options,
  );
  try {
    run("docker", ["buildx", "inspect", "--bootstrap", builder], {
      ...options,
      timeoutMs: 300_000,
    });
    build(builder);
  } finally {
    run("docker", ["buildx", "rm", builder], options);
  }
}

function runAsync(
  command: string,
  args: readonly string[],
  options: ListRunOptions,
): Promise<ListRunResult> {
  return new Promise((resolveRun, rejectRun) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    let settled = false;
    const finish = (error: Error | undefined, status: number | null): void => {
      if (settled) return;
      settled = true;
      const stdout = stdoutChunks.join("");
      const stderr = stderrChunks.join("");
      if (stdout) process.stdout.write(redactOutput(stdout, options.env));
      if (stderr) process.stderr.write(redactOutput(stderr, options.env));
      if (error) {
        rejectRun(error);
        return;
      }
      if (status !== 0) {
        const detail = redactOutput(
          [stdout.trim(), stderr.trim()].filter(Boolean).join("\n"),
          options.env,
        )
          .trim()
          .slice(-3000);
        rejectRun(
          new Error(
            `${options.label ?? command} gagal dengan kode ${String(status)}${detail ? `\n${detail}` : ""}`,
          ),
        );
        return;
      }
      resolveRun({ stdout, durationMs: Date.now() - started });
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderrChunks.push(chunk);
    });
    child.once("error", (error) => {
      finish(error, null);
    });
    child.once("close", (status) => {
      finish(undefined, status);
    });
  });
}

function parseJsonOutput(text: string, label: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) fail(`${label} tidak menghasilkan JSON`);
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed;
  } catch {
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      try {
        const parsed: unknown = JSON.parse(line);
        return parsed;
      } catch {
        continue;
      }
    }
    fail(`${label} menghasilkan JSON tidak valid`);
  }
}

function sanitizeSlug(value: string): string {
  return value
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function modelDigests(candidateDir: string): ModelDigest[] {
  const lockFile = join(candidateDir, "systems", "ai-plane", "models.lock.json");
  const lock = parseJson(readFileSync(lockFile, "utf8"), "models.lock.json");
  if (!isRecord(lock)) fail("models.lock.json tidak valid");
  const models: ModelDigest[] = [];
  const ollama = isRecord(lock["ollama"]) ? lock["ollama"] : {};
  for (const [name, entry] of Object.entries(ollama)) {
    if (!isRecord(entry) || typeof entry["digest"] !== "string") continue;
    models.push({ name: `ollama:${name}`, digest: `sha256:${entry["digest"]}` });
  }
  const mineru = isRecord(lock["mineru"]) ? lock["mineru"] : {};
  const files = isRecord(mineru["files"]) ? mineru["files"] : {};
  for (const [file, entry] of Object.entries(files)) {
    if (!isRecord(entry) || typeof entry["sha256"] !== "string") continue;
    models.push({ name: `mineru:${file}`, digest: `sha256:${entry["sha256"]}` });
  }
  if (models.length === 0) fail("Digest model tidak ditemukan pada models.lock.json");
  for (const model of models) {
    if (!/^sha256:[0-9a-f]{64}$/.test(model.digest))
      fail(`Digest model tidak valid: ${model.name}`);
  }
  return models;
}

function e2eCheckMapping(): E2eMapping[] {
  return [
    { check: "platform-admin-mcp-discovery-publish", pattern: /^platform:/i },
    { check: "ppid-chat-request-officer-status", pattern: /^PPID:/i },
    {
      check: "dukcapil-form-submit-status-attachment",
      pattern: /^Dukcapil dan DPMPTSP/i,
    },
    {
      check: "dpmptsp-form-submit-status-attachment",
      pattern: /^Dukcapil dan DPMPTSP/i,
    },
    { check: "knowledge-pdf-mineru-lightrag-chat-gpu", pattern: /^Knowledge dan AI:/i },
    { check: "firecrawl-controlled-page-knowledge", pattern: /^Firecrawl:/i },
    { check: "access-denied-cross-tenant-no-production-mutation", pattern: /^akses:/i },
  ];
}

export function verifyE2eReport(
  reportFile: string,
  requiredChecks: readonly string[],
  candidateSha: string,
  runKeyInput: unknown,
): E2eCheck[] {
  let content: string;
  try {
    content = readFileSync(reportFile, "utf8");
  } catch {
    fail("Laporan Playwright E2E tidak ditemukan");
  }
  const report = parseJson(content, "laporan Playwright");
  if (!isRecord(report) || report["status"] !== "passed") fail("Status E2E tidak lulus");
  const runKey = requireString(runKeyInput, "run_key");
  if (
    report["mode"] !== "external" ||
    report["commitSha"] !== candidateSha ||
    String(report["runId"]) !== runKey ||
    !isRecord(report["mockEvents"]) ||
    Object.keys(report["mockEvents"]).length > 0
  ) {
    fail("Bukti E2E layanan nyata tidak cocok dengan kandidat dan run key");
  }
  if (!isUnknownArray(report["tests"])) fail("Daftar test E2E tidak tersedia");
  const tests = report["tests"].filter(isRecord).map((entry) => ({
    title: requireString(entry["title"], "test.title"),
    status: requireString(entry["status"], "test.status"),
    durationMs: typeof entry["durationMs"] === "number" ? entry["durationMs"] : 0,
  }));
  for (const test of tests) {
    if (test.status !== "passed") fail(`Test E2E tidak lulus: ${test.title} (${test.status})`);
  }
  const checks: E2eCheck[] = [];
  for (const mapping of e2eCheckMapping()) {
    const matches = tests.filter((test) => mapping.pattern.test(test.title));
    if (matches.length === 0) fail(`Test E2E wajib tidak ditemukan: ${mapping.check}`);
    if (!requiredChecks.includes(mapping.check)) continue;
    checks.push({
      name: mapping.check,
      status: "success",
      durationMs: matches.reduce((sum, item) => sum + item.durationMs, 0),
    });
  }
  const cleanup = report["cleanup"];
  if (isRecord(cleanup) && cleanup["verified"] !== true) fail("Cleanup E2E tidak terverifikasi");
  return checks;
}

function ollamaLockModels(mirrorRoot: string): OllamaLockModel[] {
  const lockFile = join(mirrorRoot, "systems", "ai-plane", "models.lock.json");
  const lock = parseJson(readFileSync(lockFile, "utf8"), "models.lock.json");
  if (!isRecord(lock) || !isRecord(lock["ollama"])) {
    fail("Lock model Ollama tidak tersedia");
  }
  const models: OllamaLockModel[] = [];
  for (const [name, entry] of Object.entries(lock["ollama"])) {
    if (
      !isRecord(entry) ||
      typeof entry["digest"] !== "string" ||
      !DIGEST_HEX.test(entry["digest"]) ||
      typeof entry["size"] !== "number" ||
      !Number.isSafeInteger(entry["size"]) ||
      entry["size"] <= 0
    ) {
      fail(`Entri lock model Ollama tidak valid: ${name}`);
    }
    models.push({ name, digest: entry["digest"], size: entry["size"] });
  }
  if (models.length === 0) fail("Lock model Ollama kosong");
  return models;
}

function requireOllamaModelName(
  value: string | undefined,
  fallback: string,
  label: string,
): string {
  const candidate = value?.trim() || fallback;
  if (!OLLAMA_MODEL_NAME.test(candidate)) fail(`${label} tidak valid`);
  return candidate;
}

async function verifyHostOllama(options: {
  tagsUrl: URL;
  mirrorRoot: string;
  runtimeEnv: Record<string, string>;
  baseEnv: NodeJS.ProcessEnv;
  projectName: string;
}): Promise<OllamaHostEvidence> {
  const lockModels = ollamaLockModels(options.mirrorRoot);
  const versionUrl = new URL(options.tagsUrl.href);
  versionUrl.pathname = "/api/version";
  versionUrl.search = "";
  versionUrl.hash = "";
  const versionPayload = await httpJsonRequest(versionUrl, "GET");
  if (!isRecord(versionPayload)) fail("Respons versi Ollama host tidak valid");
  const serverVersion = requireString(versionPayload["version"], "ollama.version");
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/.test(serverVersion)) {
    fail("Versi server Ollama host tidak valid");
  }
  const tagsPayload = await httpJsonRequest(options.tagsUrl, "GET");
  if (!isRecord(tagsPayload) || !isUnknownArray(tagsPayload["models"])) {
    fail("Respons daftar model Ollama host tidak valid");
  }
  const available = new Map<string, { digest: string; size: number }>();
  for (const item of tagsPayload["models"]) {
    if (
      !isRecord(item) ||
      typeof item["name"] !== "string" ||
      typeof item["digest"] !== "string" ||
      typeof item["size"] !== "number"
    ) {
      continue;
    }
    available.set(item["name"], { digest: item["digest"], size: item["size"] });
  }
  const modelChecks = lockModels.map((expected) => {
    const actual = available.get(expected.name);
    if (!actual) fail(`Model Ollama host tidak tersedia: ${expected.name}`);
    if (actual.digest !== expected.digest) {
      fail(`Digest model Ollama host tidak cocok: ${expected.name}`);
    }
    if (actual.size !== expected.size) {
      fail(`Ukuran model Ollama host tidak cocok: ${expected.name}`);
    }
    return {
      name: expected.name,
      expectedDigest: expected.digest,
      actualDigest: actual.digest,
      expectedSize: expected.size,
      actualSize: actual.size,
      matched: true as const,
    };
  });
  const chatModel = requireOllamaModelName(
    options.runtimeEnv["OLLAMA_MODEL"],
    "gemma4:26b",
    "OLLAMA_MODEL",
  );
  const embeddingModel = requireOllamaModelName(
    options.runtimeEnv["OLLAMA_EMBEDDING_MODEL"],
    "bge-m3",
    "OLLAMA_EMBEDDING_MODEL",
  );
  const containers = run(
    "docker",
    [
      "ps",
      "--filter",
      `label=com.docker.compose.project=${options.projectName}`,
      "--filter",
      "label=com.docker.compose.service=platform-api",
      "--format",
      "{{.ID}}",
    ],
    { cwd: options.mirrorRoot, env: options.baseEnv, label: "container platform-api probe Ollama" },
  )
    .stdout.trim()
    .split(/\s+/)
    .filter(Boolean);
  if (containers.length !== 1) {
    fail("Container platform-api untuk probe Ollama host tidak ditemukan secara unik");
  }
  const probeScript = [
    "(async()=>{",
    `const base=${JSON.stringify(STAGING_OLLAMA_BASE_URL)};`,
    "const signal=AbortSignal.timeout(240000);",
    "const get=async(p)=>{const r=await fetch(base+p,{signal});if(!r.ok)throw new Error('HTTP '+r.status);return r.json();};",
    "const post=async(p,b)=>{const r=await fetch(base+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b),signal});if(!r.ok)throw new Error('HTTP '+r.status);return r.json();};",
    "const version=await get('/api/version');",
    "const tags=await get('/api/tags');",
    "const embed=await post('/api/embed',{model:" +
      JSON.stringify(embeddingModel) +
      ",input:'staging host ollama probe'});",
    "const chat=await post('/api/chat',{model:" +
      JSON.stringify(chatModel) +
      ",messages:[{role:'user',content:'Balas satu kata: siap'}],stream:false,think:false,options:{num_predict:8,temperature:0}});",
    "const dims=Array.isArray(embed.embeddings)&&Array.isArray(embed.embeddings[0])?embed.embeddings[0].length:0;",
    "const content=chat&&chat.message&&typeof chat.message.content==='string'?chat.message.content:'';",
    "process.stdout.write(JSON.stringify({version:version.version,modelCount:Array.isArray(tags.models)?tags.models.length:0,embeddingDimensions:dims,chatResponded:content.length>0}));",
    "})().catch((e)=>{console.error(String(e&&e.message||e));process.exit(1);});",
  ].join("");
  const probeResult = run("docker", ["exec", containers[0] ?? "", "node", "-e", probeScript], {
    cwd: options.mirrorRoot,
    env: options.baseEnv,
    label: "probe inferensi dan embedding Ollama host dari container",
    timeoutMs: 300_000,
  });
  const probe = parseJsonOutput(probeResult.stdout, "probe Ollama host");
  if (!isRecord(probe)) fail("Probe inferensi dan embedding Ollama host tidak valid");
  const { chatResponded, embeddingDimensions, modelCount, version: probeVersion } = probe;
  if (
    chatResponded !== true ||
    typeof embeddingDimensions !== "number" ||
    !Number.isSafeInteger(embeddingDimensions) ||
    embeddingDimensions <= 0 ||
    typeof modelCount !== "number" ||
    !Number.isSafeInteger(modelCount) ||
    modelCount < lockModels.length ||
    probeVersion !== serverVersion
  ) {
    fail("Probe inferensi dan embedding Ollama host dari container tidak valid");
  }
  return {
    mode: "host",
    baseUrl: STAGING_OLLAMA_BASE_URL,
    tagsUrl: options.tagsUrl.href,
    serverVersion,
    containerProbe: {
      reachable: true,
      version: serverVersion,
      modelCount,
      embeddingDimensions,
      chatResponded: true,
    },
    inferenceVerified: true,
    embeddingVerified: true,
    models: modelChecks,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const runRoot = resolve(requireArg(args, "run-root"));
  diagnosticRunRoot = runRoot;
  const candidateDir = resolve(requireArg(args, "candidate-dir"));
  const controllerRoot = resolve(requireArg(args, "controller-root"));
  const output = resolve(requireArg(args, "output"));
  const candidateSha = requireSha(process.env["CANDIDATE_SHA"], "CANDIDATE_SHA");
  const expectedMainSha = requireSha(process.env["EXPECTED_MAIN_SHA"], "EXPECTED_MAIN_SHA");
  const correlationId = requireString(process.env["CORRELATION_ID"], "CORRELATION_ID");
  if (process.env["PUBLIC_WORKFLOW_RUN_ID"] || process.env["PUBLIC_RUN_ATTEMPT"]) {
    fail("Kontrak dua run tidak didukung; gunakan identitas satu run");
  }
  const repository = requireString(process.env["GITHUB_REPOSITORY"], "GITHUB_REPOSITORY");
  const repositoryId = requirePositiveInteger(
    process.env["GITHUB_REPOSITORY_ID"],
    "GITHUB_REPOSITORY_ID",
  );
  const runId = String(requirePositiveInteger(process.env["GITHUB_RUN_ID"], "GITHUB_RUN_ID"));
  const runAttempt = String(
    requirePositiveInteger(process.env["GITHUB_RUN_ATTEMPT"], "GITHUB_RUN_ATTEMPT"),
  );
  const runKey = `${runId}-${runAttempt}`;
  const mode = process.env["MODE"] === "cold" ? "cold" : "warm";
  const buildCacheRootRaw = args.get("build-cache-root");
  if (
    args.has("build-cache-root") &&
    (typeof buildCacheRootRaw !== "string" ||
      !isAbsolute(buildCacheRootRaw) ||
      /[\0\r\n]/.test(buildCacheRootRaw))
  ) {
    fail("--build-cache-root wajib path absolut yang valid");
  }
  const buildCacheRoot =
    mode === "warm" && typeof buildCacheRootRaw === "string" ? resolve(buildCacheRootRaw) : null;
  const runtimeEnv = parseEnvFile(join(runRoot, "config", "runtime.env"));
  if (runtimeEnv["STAGING_OLLAMA_MODE"] !== "host") {
    fail("Mode Ollama staging wajib host-only");
  }
  if (
    runtimeEnv["OLLAMA_BASE_URL"] !== STAGING_OLLAMA_BASE_URL ||
    runtimeEnv["AI_PLANE_OLLAMA_URL"] !== STAGING_OLLAMA_BASE_URL
  ) {
    fail(`Endpoint Ollama staging wajib ${STAGING_OLLAMA_BASE_URL}`);
  }
  if (runtimeEnv["OLLAMA_HOST_PORT"] !== undefined || runtimeEnv["OLLAMA_IMAGE"] !== undefined) {
    fail("Konfigurasi Ollama lokal staging tidak diizinkan");
  }
  const baseEnv: NodeJS.ProcessEnv = buildBaseEnvironment(process.env, runtimeEnv, runRoot);
  const verifyCandidateHead = (directory: string, label: string): void => {
    const result = run("git", ["-C", directory, "rev-parse", "HEAD"], {
      cwd: directory,
      env: baseEnv,
      label,
    });
    if (result.stdout.trim() !== candidateSha) fail(`${label} tidak cocok dengan kandidat`);
  };
  const verifyCandidateClean = (): void => {
    const result = run(
      "git",
      ["-C", candidateDir, "status", "--porcelain", "--untracked-files=no"],
      {
        cwd: candidateDir,
        env: baseEnv,
        label: "pemeriksaan checkout bersih",
      },
    );
    if (result.stdout.trim().length > 0) fail("Checkout kandidat tidak bersih");
  };
  const context = validateSuiteExecutionContext({
    env: { ...process.env, ...baseEnv },
    controllerRoot,
    candidateDir,
    runRoot,
  });
  const inspectionEnv = buildInspectionEnvironment({
    env: { ...process.env, ...baseEnv },
    runKey: context.runKey,
    candidateSha,
    runRoot: context.runRoot,
  });
  const layout = validateTrustedControllerLayout(controllerRoot);
  assertSuiteScriptInsideController(controllerRoot, fileURLToPath(import.meta.url));
  const controllerFile = (relativePath: string): string => {
    const file = layout.files[relativePath];
    if (!file) fail(`Berkas pengendali tidak tersedia: ${relativePath}`);
    return file;
  };
  const dockerInfo = run(
    "docker",
    ["info", "--format", "{{range .SecurityOptions}}{{println .}}{{end}}"],
    { cwd: candidateDir, env: baseEnv, label: "verifikasi Docker rootless" },
  );
  assertRootlessDockerInfo(dockerInfo.stdout);
  const evidenceDir = join(runRoot, "evidence");
  mkdirSync(evidenceDir, { recursive: true });
  verifyCandidateHead(candidateDir, "HEAD checkout kandidat");
  verifyCandidateClean();
  const ancestor = spawnSync(
    "git",
    ["-C", candidateDir, "merge-base", "--is-ancestor", expectedMainSha, candidateSha],
    { encoding: "utf8", env: baseEnv },
  );
  if (ancestor.status !== 0) fail("expected_main_sha bukan leluhur kandidat");
  const node = process.execPath;
  const matrixResult = run(
    node,
    [controllerFile("scripts/ci/build-plan.ts"), "--matrix", "--matrix-group", "all"],
    { cwd: candidateDir, env: baseEnv, label: "penurunan rencana build" },
  );
  const matrix = parseJsonOutput(matrixResult.stdout, "rencana build");
  if (!isRecord(matrix) || !isUnknownArray(matrix["include"]) || matrix["include"].length === 0) {
    fail("Matriks build kosong");
  }
  const entries = matrix["include"].filter(isRecord);
  const expectedTargets = entries.map((entry) => requireString(entry["id"], "target.id"));
  if (new Set(expectedTargets).size !== expectedTargets.length) fail("Target build duplikat");
  const actual: Array<{
    target: string;
    digest: string;
    imageId: string;
    platform: string;
    inspected: boolean;
    trivyPassed: boolean;
    trivyStatus: string;
    trivyReason?: string | undefined;
    trivyRecordedAt?: string | undefined;
  }> = [];
  const trivyExclusions: Array<Record<string, string>> = [];
  const cacheDir = join(runRoot, "cache-overlay", "build");
  const cacheEvidence: Array<Record<string, unknown>> = [];
  const ociCache: OciBuildCache | null =
    buildCacheRoot !== null ? openOciBuildCache({ cacheRoot: buildCacheRoot }) : null;
  if (ociCache !== null) {
    if (!isWithin(runRoot, cacheDir)) {
      fail("Direktori ekspor cache build keluar dari ruang run");
    }
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  }
  const targetTagByService = new Map<string, string>();
  const imageDigestByService = new Map<string, string>();
  const targetTagById = new Map<string, string>();
  const imageTagFor = (slug: string): string => `gemastik-ci-${slug}:${runKey}-${candidateSha}`;
  const buildTarget = (entry: Record<string, unknown>, builder?: string): void => {
    const targetId = requireString(entry["id"], "target.id");
    const slug = requireString(entry["slug"], "target.slug");
    const dockerfile = requireString(entry["dockerfile"], "target.dockerfile");
    const targetName = requireString(entry["target"], "target.target");
    const platform = requireString(entry["platform"], "target.platform");
    const heavy = entry["heavy"] === true || entry["heavy"] === "true";
    if (heavy && !HEAVY_TRIVY_SKIPPED_TARGETS.has(targetId)) {
      fail(`Target build berat tidak diizinkan untuk pengecualian Trivy: ${targetId}`);
    }
    const tag = imageTagFor(slug);
    targetTagById.set(targetId, tag);
    const metadata = join(evidenceDir, `build-metadata-${sanitizeSlug(slug)}.json`);
    const buildArgs = [
      controllerFile("scripts/ci/strict.ts"),
      "node",
      controllerFile("scripts/ci/build-image.ts"),
      "--matrix-json",
      JSON.stringify(entry),
      "--tag",
      tag,
      "--sha",
      candidateSha,
      "--cache-backend",
      mode === "cold" ? "none" : "buildkit",
      "--metadata-output",
      metadata,
      "--run-id",
      runId,
      "--run-attempt",
      runAttempt,
    ];
    if (builder) {
      buildArgs.push(
        "--builder",
        builder,
        "--builder-version",
        DEFAULT_BUILD_CACHE_BUILDER_VERSION,
      );
    }
    const cacheInputs =
      ociCache !== null
        ? resolveBuildCacheInputs({
            root: candidateDir,
            context: typeof entry["context"] === "string" ? entry["context"] : undefined,
            dockerfile,
            target: targetName,
            platform,
            args: isRecord(entry["args"])
              ? entry["args"]
              : typeof entry["args"] === "string" && entry["args"] !== ""
                ? (() => {
                    const parsed: unknown = parseJson(entry["args"], "build args target");
                    if (!isRecord(parsed)) fail(`Argumen build target tidak valid: ${targetId}`);
                    return parsed;
                  })()
                : {},
          })
        : null;
    const cacheLeases: string[] = [];
    const importedCache: Array<Record<string, unknown>> = [];
    const candidateDependencyKey =
      cacheInputs !== null && cacheInputs.cacheStage === "runtime"
        ? (cacheInputs.dependencyKey ?? null)
        : null;
    let cachePolicyRejection: string | null = null;
    if (
      ociCache !== null &&
      cacheInputs !== null &&
      (cacheInputs.cacheStage === "runtime" || cacheInputs.cacheStage === "dependencies")
    ) {
      try {
        assertReviewedMineruDependencyInputs({
          root: candidateDir,
          input: cacheInputs,
          dockerfile,
          context: typeof entry["context"] === "string" ? entry["context"] : undefined,
          targetName,
          platform,
          targetId,
          services:
            typeof entry["services"] === "string"
              ? entry["services"].split(",").filter(Boolean)
              : [],
        });
      } catch (error) {
        cachePolicyRejection = error instanceof Error ? error.message : String(error);
      }
    }
    if (cachePolicyRejection !== null) {
      cacheEvidence.push({
        targetId,
        cachePolicyRejected: cachePolicyRejection,
      });
    }
    const cachePolicyAllowed = cachePolicyRejection === null;
    const splitRuntime = ociCache !== null && candidateDependencyKey !== null && cachePolicyAllowed;
    const sharedCacheEligible =
      ociCache !== null &&
      cacheInputs !== null &&
      cacheInputs.cacheStage === "dependencies" &&
      cachePolicyAllowed;
    const dependencyKey = splitRuntime ? candidateDependencyKey : null;
    const buildDependencyStage = (): string | null => {
      if (ociCache === null || cacheInputs === null || dependencyKey === null) return null;
      const dependencySlug = sanitizeSlug(`${slug}-dependencies`);
      const dependencyTag = `gemastik-ci-${dependencySlug}:${runKey}-${candidateSha}`;
      const dependencyMetadata = join(
        evidenceDir,
        `build-metadata-${sanitizeSlug(dependencySlug)}.json`,
      );
      const dependencyMatrix = {
        ...entry,
        id: `${dockerfile}|dependencies|${platform}`,
        slug: dependencySlug,
        target: "dependencies",
        services: "",
      };
      const dependencyArgs = [
        controllerFile("scripts/ci/strict.ts"),
        "node",
        controllerFile("scripts/ci/build-image.ts"),
        "--matrix-json",
        JSON.stringify(dependencyMatrix),
        "--tag",
        dependencyTag,
        "--sha",
        candidateSha,
        "--cache-backend",
        "buildkit",
        "--metadata-output",
        dependencyMetadata,
        "--run-id",
        runId,
        "--run-attempt",
        runAttempt,
        "--cache-dir",
        cacheDir,
      ];
      if (builder) {
        dependencyArgs.push(
          "--builder",
          builder,
          "--builder-version",
          DEFAULT_BUILD_CACHE_BUILDER_VERSION,
        );
      }
      let dependencyImportDirectory: string | null = null;
      const dependencyImport = join(runRoot, "cache-overlay", "build", "imports", dependencySlug);
      try {
        const materialized = ociCache.materialize({
          scope: { kind: "shared" },
          compatibilityKey: dependencyKey,
          stage: "dependencies",
          runId: runKey,
          destinationDir: dependencyImport,
        });
        if (materialized !== null) {
          cacheLeases.push(materialized.leaseId);
          importedCache.push({
            scope: materialized.scope,
            stage: "dependencies",
            entryId: materialized.entryId,
            manifestDigest: materialized.manifestDigest,
          });
          buildArgs.push("--cache-from-dir", materialized.directory);
          dependencyImportDirectory = materialized.directory;
          cacheEvidence.push({
            targetId,
            stage: "dependencies",
            compatibilityKey: dependencyKey,
            importedEntryId: materialized.entryId,
            reused: true,
          });
        }
      } catch (error) {
        cacheEvidence.push({
          targetId,
          stage: "dependencies",
          compatibilityKey: dependencyKey,
          importError: error instanceof Error ? error.message : String(error),
        });
      }
      if (dependencyImportDirectory !== null) return dependencyImportDirectory;
      run(node, dependencyArgs, {
        cwd: candidateDir,
        env: baseEnv,
        label: `build dependencies ${targetId}`,
      });
      const metadataRaw: unknown = parseJson(
        readFileSync(dependencyMetadata, "utf8"),
        `metadata build dependencies ${targetId}`,
      );
      if (!isRecord(metadataRaw) || metadataRaw["status"] !== "success") {
        throw new Error("Metadata build tahap dependensi tidak sukses");
      }
      const provenanceRaw = metadataRaw["provenance"];
      const exportRaw = metadataRaw["cacheExport"];
      if (!isRecord(provenanceRaw) || !isRecord(exportRaw)) {
        throw new Error("Metadata build tahap dependensi tidak memuat ekspor cache");
      }
      const provenanceTarget = provenanceRaw["target"];
      if (
        provenanceRaw["sha"] !== candidateSha ||
        provenanceRaw["runId"] !== runId ||
        provenanceRaw["runAttempt"] !== runAttempt ||
        !isRecord(provenanceTarget) ||
        provenanceTarget["id"] !== `${dockerfile}#dependencies` ||
        provenanceTarget["platform"] !== platform
      ) {
        throw new Error("Provenance metadata build tahap dependensi tidak cocok");
      }
      const exportDirectory = exportRaw["directory"];
      if (
        typeof exportDirectory !== "string" ||
        !isWithin(join(runRoot, "cache-overlay", "build"), exportDirectory)
      ) {
        throw new Error("Direktori ekspor cache dependensi keluar dari ruang karantina");
      }
      const imageIdResult = run(
        "docker",
        ["image", "inspect", "--format", "{{.Id}}", dependencyTag],
        { cwd: candidateDir, env: baseEnv, label: `image id dependencies ${targetId}` },
      );
      const dependencyImageId = imageIdResult.stdout.trim();
      if (
        !/^sha256:[0-9a-f]{64}$/.test(dependencyImageId) ||
        provenanceRaw["imageDigest"] !== dependencyImageId
      ) {
        throw new Error(`Image ID tahap dependensi tidak valid untuk ${targetId}`);
      }
      validateOciCacheExport(exportDirectory);
      const published = ociCache.publish({
        scope: { kind: "shared" },
        compatibilityKey: dependencyKey,
        stage: "dependencies",
        exportDir: exportDirectory,
        expected: {
          runId,
          runAttempt,
          sha: candidateSha,
          targetId: `${dockerfile}#dependencies`,
          platform,
          imageDigest: dependencyImageId,
        },
        provenance: {
          source: "trusted-controller-build",
          cacheInput: cacheInputs,
          stage: "dependencies",
          trustedPublication: {
            schemaVersion: 1,
            source: "staging-controller",
            stage: "dependencies",
            compatibilityKey: dependencyKey,
            controller: "staging-suite",
            isolation: "host-rootless-buildkit",
          },
        },
      });
      cacheEvidence.push({
        targetId,
        stage: "dependencies",
        compatibilityKey: dependencyKey,
        publishedEntryId: published.entry.id,
        manifestDigest: published.entry.manifestDigest,
        newBlobBytes: published.newBlobBytes,
        reusedBlobBytes: published.reusedBlobBytes,
      });
      const rematerialized = ociCache.materialize({
        scope: { kind: "shared" },
        compatibilityKey: dependencyKey,
        stage: "dependencies",
        runId: runKey,
        destinationDir: dependencyImport,
      });
      if (rematerialized === null) {
        throw new Error("Cache dependensi yang baru diterbitkan tidak dapat dimaterialisasi");
      }
      cacheLeases.push(rematerialized.leaseId);
      importedCache.push({
        scope: rematerialized.scope,
        stage: "dependencies",
        entryId: rematerialized.entryId,
        manifestDigest: rematerialized.manifestDigest,
      });
      buildArgs.push("--cache-from-dir", rematerialized.directory);
      return rematerialized.directory;
    };
    if (mode !== "cold") {
      if (splitRuntime) buildDependencyStage();
      buildArgs.push("--cache-dir", cacheDir);
    }
    if (sharedCacheEligible) {
      const importDirectory = join(
        runRoot,
        "cache-overlay",
        "build",
        "imports",
        sanitizeSlug(slug),
      );
      try {
        const materialized = ociCache.materialize({
          scope: { kind: "shared" },
          compatibilityKey: cacheInputs.key,
          stage: cacheInputs.cacheStage,
          runId: runKey,
          destinationDir: importDirectory,
        });
        if (materialized !== null) {
          cacheLeases.push(materialized.leaseId);
          importedCache.push({
            scope: materialized.scope,
            entryId: materialized.entryId,
            manifestDigest: materialized.manifestDigest,
          });
          buildArgs.push("--cache-from-dir", materialized.directory);
        }
      } catch (error) {
        cacheEvidence.push({
          targetId,
          compatibilityKey: cacheInputs.key,
          importError: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (
      mode !== "cold" &&
      (ociCache === null || importedCache.length > 0 || splitRuntime || !sharedCacheEligible)
    ) {
      buildArgs.push("--cache-to", "false");
    }
    try {
      run(node, buildArgs, { cwd: candidateDir, env: baseEnv, label: `build ${targetId}` });
    } finally {
      if (ociCache !== null) {
        for (const leaseId of cacheLeases) {
          try {
            ociCache.releaseLease(leaseId);
          } catch {
            void 0;
          }
        }
      }
    }
    const imageIdResult = run("docker", ["image", "inspect", "--format", "{{.Id}}", tag], {
      cwd: candidateDir,
      env: baseEnv,
      label: `image id ${targetId}`,
    });
    const imageId = imageIdResult.stdout.trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) fail(`Image ID tidak valid untuk ${targetId}`);
    if (ociCache !== null && cacheInputs !== null && importedCache.length > 0) {
      cacheEvidence.push({
        targetId,
        compatibilityKey: cacheInputs.key,
        imported: importedCache,
        reused: true,
      });
    } else if (
      ociCache !== null &&
      cacheInputs !== null &&
      sharedCacheEligible &&
      importedCache.length === 0
    ) {
      try {
        const metadataRaw: unknown = parseJson(
          readFileSync(metadata, "utf8"),
          `metadata build ${targetId}`,
        );
        if (!isRecord(metadataRaw) || metadataRaw["status"] !== "success") {
          throw new Error("Metadata build tidak sukses");
        }
        const provenanceRaw = metadataRaw["provenance"];
        const exportRaw = metadataRaw["cacheExport"];
        if (!isRecord(provenanceRaw) || !isRecord(exportRaw)) {
          throw new Error("Metadata build tidak memuat ekspor cache");
        }
        const provenanceTarget = provenanceRaw["target"];
        if (
          provenanceRaw["sha"] !== candidateSha ||
          provenanceRaw["imageDigest"] !== imageId ||
          provenanceRaw["runId"] !== runId ||
          provenanceRaw["runAttempt"] !== runAttempt ||
          !isRecord(provenanceTarget) ||
          provenanceTarget["id"] !== `${dockerfile}#${targetName}` ||
          provenanceTarget["platform"] !== platform
        ) {
          throw new Error("Provenance metadata build tidak cocok");
        }
        const exportDirectory = exportRaw["directory"];
        if (
          typeof exportDirectory !== "string" ||
          !isWithin(join(runRoot, "cache-overlay", "build"), exportDirectory)
        ) {
          throw new Error("Direktori ekspor cache build keluar dari ruang karantina");
        }
        validateOciCacheExport(exportDirectory);
        const published = ociCache.publish({
          scope: { kind: "shared" },
          compatibilityKey: cacheInputs.key,
          ...(cacheInputs.cacheStage !== undefined ? { stage: cacheInputs.cacheStage } : {}),
          exportDir: exportDirectory,
          expected: {
            runId,
            runAttempt,
            sha: candidateSha,
            targetId: `${dockerfile}#${targetName}`,
            platform,
            imageDigest: imageId,
          },
          provenance: {
            source: "trusted-controller-build",
            cacheInput: cacheInputs,
            trustedPublication: {
              schemaVersion: 1,
              source: "staging-controller",
              stage: "dependencies",
              compatibilityKey: cacheInputs.key,
              controller: "staging-suite",
              isolation: "host-rootless-buildkit",
            },
          },
        });
        cacheEvidence.push({
          targetId,
          compatibilityKey: cacheInputs.key,
          imported: importedCache,
          publishedEntryId: published.entry.id,
          manifestDigest: published.entry.manifestDigest,
          newBlobBytes: published.newBlobBytes,
          reusedBlobBytes: published.reusedBlobBytes,
        });
      } catch (error) {
        cacheEvidence.push({
          targetId,
          compatibilityKey: cacheInputs.key,
          imported: importedCache,
          publishError: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const inspectArgs = [
      controllerFile("scripts/ci/strict.ts"),
      "node",
      controllerFile("scripts/ci/inspect-image.ts"),
      tag,
      "--sha",
      candidateSha,
      "--target",
      `${dockerfile}#${targetName}`,
      "--require-nonroot",
    ];
    run(node, inspectArgs, {
      cwd: candidateDir,
      env: { ...baseEnv, ...inspectionEnv },
      label: `inspeksi ${targetId}`,
    });
    if (heavy) {
      trivyExclusions.push({
        target: targetId,
        imageDigest: imageId,
        platform,
        status: "skipped-heavy",
        reason: "Target build berat dikecualikan dari pemindaian Trivy pada acceptance staging",
        recordedAt: new Date().toISOString(),
      });
      actual.push({
        target: targetId,
        digest: imageId,
        imageId,
        platform,
        inspected: true,
        trivyPassed: false,
        trivyStatus: "skipped-heavy",
        trivyReason: "target build berat dikecualikan dari Trivy pada acceptance staging",
        trivyRecordedAt: new Date().toISOString(),
      });
    } else {
      run(
        node,
        [
          controllerFile("scripts/ci/strict.ts"),
          "node",
          controllerFile("scripts/ci/trivy-policy.ts"),
          "--image",
          tag,
          "--image-id",
          imageId,
          "--target",
          `${dockerfile}#${targetName}`,
          "--platform",
          platform,
          "--summary",
          join(evidenceDir, `trivy-${sanitizeSlug(slug)}.json`),
        ],
        { cwd: candidateDir, env: baseEnv, label: `trivy ${targetId}` },
      );
      actual.push({
        target: targetId,
        digest: imageId,
        imageId,
        platform,
        inspected: true,
        trivyPassed: true,
        trivyStatus: "passed",
      });
    }
    const services = requireString(entry["services"], "target.services").split(",").filter(Boolean);
    for (const service of services) {
      targetTagByService.set(service, tag);
      imageDigestByService.set(service, imageId);
    }
  };
  const buildTargets = (builder?: string): void => {
    for (const entry of entries) buildTarget(entry, builder);
  };
  if (ociCache !== null && entries.length > 0) {
    withStagingCacheBuilder(runRoot, runKey, baseEnv, buildTargets);
  } else {
    buildTargets();
  }
  const mirrorRoot = prepareCandidateMirror({
    candidateDir,
    candidateSha,
    controllerRoot,
    runRoot,
    baseEnv,
  });
  verifyCandidateHead(mirrorRoot, "HEAD mirror kandidat");
  const aiDbEntry = entries.find((entry) =>
    /systems\/ai-plane\/postgres\/Dockerfile$/.test(String(entry["dockerfile"])),
  );
  if (!aiDbEntry) fail("Target image database AI tidak ditemukan");
  const aiDbId = requireString(aiDbEntry["id"], "ai-db.id");
  const aiDbTag = targetTagById.get(aiDbId);
  if (!aiDbTag) fail("Tag image database AI tidak ditemukan pada hasil build");
  run(
    node,
    [
      controllerFile("scripts/ci/strict.ts"),
      "node",
      controllerFile("scripts/ci/run-ai-plane.ts"),
      "--integration-only",
      "--postgres-image",
      aiDbTag,
    ],
    { cwd: mirrorRoot, env: baseEnv, label: "integrasi database AI" },
  );
  const serviceImages = Object.fromEntries(targetTagByService);
  const composePlan = startStagingCompose({
    runRoot,
    runKey,
    baseEnv,
    runtimeEnv,
    serviceImages,
  });
  const e2eEnv = buildE2eEnvironment({
    baseEnv,
    runtimeEnv,
    runRoot,
    runKey,
    imageTags: serviceImages,
  });
  function verifyRunningImages(): void {
    const project = `gemastik-${runKey}`;
    const fallbackProjects = [project, `${project}-platform`, `${project}-ai`];
    const projects = [
      ...new Set([
        ...composePlan.components.map((component) => component.projectName),
        ...fallbackProjects,
      ]),
    ];
    for (const [service, digest] of imageDigestByService) {
      const containers = projects.flatMap((name) =>
        run(
          "docker",
          [
            "ps",
            "--filter",
            `label=com.docker.compose.project=${name}`,
            "--filter",
            `label=com.docker.compose.service=${service}`,
            "--format",
            "{{.ID}}",
          ],
          { cwd: mirrorRoot, env: baseEnv, label: `container ${service}` },
        )
          .stdout.trim()
          .split(/\s+/)
          .filter(Boolean),
      );
      if (containers.length === 0) fail(`Layanan staging belum berjalan: ${service}`);
      const images = run(
        "docker",
        ["container", "inspect", "--format", "{{.Image}}", ...containers],
        { cwd: mirrorRoot, env: baseEnv, label: `verifikasi image aktif ${service}` },
      )
        .stdout.trim()
        .split(/\s+/);
      if (images.length !== containers.length || images.some((image) => image !== digest)) {
        fail(`Image aktif tidak cocok dengan hasil build: ${service}`);
      }
    }
  }
  verifyCandidateHead(candidateDir, "HEAD checkout kandidat sebelum verifikasi image");
  verifyRunningImages();
  const ollamaTags = new URL(
    requireString(e2eEnv["STAGING_OLLAMA_TAGS_URL"], "STAGING_OLLAMA_TAGS_URL"),
  );
  if (
    ollamaTags.protocol !== "http:" ||
    ollamaTags.hostname !== "127.0.0.1" ||
    ollamaTags.port !== "11434" ||
    ollamaTags.pathname !== "/api/tags" ||
    ollamaTags.username ||
    ollamaTags.password ||
    ollamaTags.search ||
    ollamaTags.hash
  ) {
    fail("Endpoint Ollama staging wajib host-only 127.0.0.1:11434");
  }
  const hostOllamaEvidence = await verifyHostOllama({
    tagsUrl: ollamaTags,
    mirrorRoot,
    runtimeEnv,
    baseEnv,
    projectName: `gemastik-${runKey}`,
  });
  run(
    "python3",
    [
      controllerFile("systems/ai-plane/release/verify-runtime-models.py"),
      "--root",
      join(runRoot, "ai-plane-home"),
      "--release-dir",
      join(mirrorRoot, "systems", "ai-plane"),
      "--ollama-url",
      ollamaTags.href,
    ],
    { cwd: mirrorRoot, env: baseEnv, label: "verifikasi model runtime" },
  );
  e2eEnv["E2E_CONTROLLED_PAGE_URL"] = controlledPageUrl(runKey);
  await runAsync(node, [join(mirrorRoot, "e2e", "synthetic", "run.ts")], {
    cwd: mirrorRoot,
    env: e2eEnv,
    label: "E2E sintetis",
  });
  verifyCandidateHead(candidateDir, "HEAD checkout kandidat setelah E2E");
  verifyRunningImages();
  const checkConfig = parseJson(
    readFileSync(
      controllerFile("infra/ephemeral-staging/config/required-staging-checks.json"),
      "utf8",
    ),
    "konfigurasi pemeriksaan staging",
  );
  if (!isRecord(checkConfig) || !isUnknownArray(checkConfig["requiredChecks"])) {
    fail("Konfigurasi requiredChecks tidak valid");
  }
  const requiredChecks = checkConfig["requiredChecks"].map((entry) =>
    requireString(entry, "requiredCheck"),
  );
  const checks = verifyE2eReport(
    join(evidenceDir, "e2e", "report.json"),
    requiredChecks,
    candidateSha,
    runKey,
  );
  run(
    node,
    [
      controllerFile("scripts/ci/strict.ts"),
      "npm",
      "run",
      "build",
      "--workspace",
      "@gemastik/mcp-apps",
    ],
    { cwd: mirrorRoot, env: baseEnv, label: "build mcp-apps kandidat" },
  );
  const crossPlaneChecks: ReadonlyArray<readonly [string, string]> = [
    ["test:ppid-cross-plane", "test:ppid-cross-plane"],
    ["test:instansi-cross-plane", "test:instansi-cross-plane"],
  ];
  for (const [name, script] of crossPlaneChecks) {
    const result = run(node, [controllerFile("scripts/ci/strict.ts"), "npm", "run", script], {
      cwd: mirrorRoot,
      env: baseEnv,
      label: name,
    });
    if (requiredChecks.includes(name)) {
      checks.push({ name, status: "success", durationMs: result.durationMs });
    }
  }
  for (const required of requiredChecks) {
    if (!checks.some((entry) => entry.name === required)) {
      fail(`Pemeriksaan wajib hilang dari bukti: ${required}`);
    }
  }
  const evidence = {
    kind: "staging-evidence",
    version: 1,
    candidateSha,
    expectedMainSha,
    correlationId,
    repository,
    repositoryId,
    runId,
    runAttempt,
    mode,
    build: {
      expectedTargets,
      actual: actual.map((entry) => ({ ...entry, runningImageDigest: entry.digest })),
    },
    models: modelDigests(mirrorRoot),
    ollama: hostOllamaEvidence,
    ...(ociCache !== null ? { cache: cacheEvidence } : {}),
    checks,
    ...(trivyExclusions.length > 0
      ? {
          verificationStatus: "pass-with-exclusions",
          trivyExclusions,
        }
      : {}),
    assignmentDigest: context.assignmentDigest,
    execution: {
      runtime: "supervisor-gpu-runtime",
      receiverVm: context.receiverVm,
      gpuRuntime: context.gpuRuntime,
      runnerVmSeparated: true,
    },
    imageIdentityVerified: true,
    sanitized: true,
    generatedAt: new Date().toISOString(),
  };
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  jsonOutput({ output, targetCount: expectedTargets.length, checkCount: checks.length });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (diagnosticRunRoot) {
      try {
        const logsDir = join(diagnosticRunRoot, "logs");
        mkdirSync(logsDir, { recursive: true, mode: 0o700 });
        const gpu = spawnSync(
          "nvidia-smi",
          [
            "--query-gpu=index,memory.total,memory.used,memory.free",
            "--format=csv,noheader,nounits",
          ],
          { encoding: "utf8", timeout: 15_000 },
        );
        const vram = `${typeof gpu.stdout === "string" ? gpu.stdout.trim() : ""}${
          typeof gpu.stderr === "string" && gpu.stderr.trim() ? `\n${gpu.stderr.trim()}` : ""
        }`;
        writeFileSync(
          join(logsDir, "staging-suite-error.log"),
          `${message}${vram ? `\n--- vram ---\n${vram}` : ""}\n`,
          { mode: 0o600 },
        );
      } catch {
        void 0;
      }
    }
    console.error("[staging-suite] suite staging gagal");
    process.exitCode = 1;
  });
}

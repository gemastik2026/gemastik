import { execFile, execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import {
  validatePreviewBootstrap,
  validatePreviewComposePolicy,
  verifyPreviewBootstrapFiles,
} from "./preview-bootstrap.ts";
import type { PreviewBootstrapConfig, PreviewComposeConfig } from "./preview-bootstrap.ts";
import {
  PREVIEW_CACHE_EXPORT_DEVICE,
  PREVIEW_CACHE_INPUT_ROOT,
  writeGuestPreviewCacheExport,
} from "./preview-cache-format.ts";
import type { GuestPreviewCacheWriteTarget } from "./preview-cache-format.ts";

const execFileAsync = promisify(execFile);
const logProgress = (message: string): void => {
  process.stderr.write(`[preview-controller] ${message}\n`);
};
const DEFAULT_BOOTSTRAP_FILE = "/run/gemastik-preview/bootstrap.json";
const RUNTIME_ROOT = "/run/gemastik-preview";
const BUILD_EGRESS_CONTROL = "/dev/virtio-ports/preview-build-control";
const BUILD_PROXY_URL = "http://10.0.2.100:3128";
const BUILD_NO_PROXY = "localhost,127.0.0.1,::1,10.0.2.100,172.17.0.1,host.docker.internal";
const PREVIEW_BUILD_IMAGE_SCRIPT = "/opt/gemastik-preview/bin/scripts/ci/build-image.ts";
const PREVIEW_CACHE_BUILD_ROOT = "/var/lib/gemastik-preview/cache-build";
const GUEST_BUILDKIT_IMAGE =
  "moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c";

interface PreviewCacheTarget {
  slug: string;
  dockerfile: string;
  target: string;
  platform: string;
  services: string[];
  skipExport: boolean;
  hasShared: boolean;
  hasPrivate: boolean;
  matrix: Record<string, unknown>;
}

interface PreviewCacheManifest {
  schemaVersion: 1;
  builderVersion: string;
  targets: PreviewCacheTarget[];
}

function safeRelativePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} tidak valid`);
  const normalized = value.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`${label} tidak aman`);
  }
  return normalized;
}

function loadPreviewCacheManifest(): PreviewCacheManifest | null {
  const manifestPath = path.join(PREVIEW_CACHE_INPUT_ROOT, "manifest.json");
  if (!existsSync(manifestPath)) return null;
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""));
  if (!isRecord(parsed) || parsed["schemaVersion"] !== 1) {
    throw new Error("Manifest cache build preview tidak valid");
  }
  const builderVersion = parsed["builderVersion"];
  if (typeof builderVersion !== "string" || builderVersion.length === 0) {
    throw new Error("builderVersion cache build preview tidak valid");
  }
  const rawTargets = parsed["targets"];
  if (!isUnknownArray(rawTargets)) throw new Error("Target cache build preview tidak valid");
  const targets: PreviewCacheTarget[] = [];
  const seenSlugs = new Set<string>();
  for (const raw of rawTargets) {
    if (!isRecord(raw)) throw new Error("Entri target cache build preview tidak valid");
    const slug = raw["slug"];
    if (typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) {
      throw new Error("Slug target cache build preview tidak valid");
    }
    if (seenSlugs.has(slug)) throw new Error("Slug target cache build preview duplikat");
    seenSlugs.add(slug);
    const servicesRaw = raw["services"];
    if (
      !isUnknownArray(servicesRaw) ||
      !servicesRaw.every((item): item is string => typeof item === "string")
    ) {
      throw new Error("Layanan target cache build preview tidak valid");
    }
    const services = servicesRaw;
    const matrix = raw["matrix"];
    if (!isRecord(matrix)) throw new Error("Matriks target cache build preview tidak valid");
    const dockerfile = safeRelativePath(raw["dockerfile"], "dockerfile");
    const context = safeRelativePath(raw["context"], "context");
    const targetValue = typeof raw["target"] === "string" ? raw["target"] : "";
    const platform =
      typeof raw["platform"] === "string" && /^[a-z0-9]+\/[a-z0-9]+$/.test(raw["platform"])
        ? raw["platform"]
        : "";
    if (!platform) throw new Error("Platform target cache build preview tidak valid");
    const matrixArgs = matrix["args"];
    if (typeof matrixArgs !== "string") {
      throw new Error("Argumen matriks build preview tidak berupa JSON");
    }
    targets.push({
      slug,
      dockerfile,
      target: targetValue,
      platform,
      services: [...services],
      skipExport: raw["skipExport"] === true,
      hasShared: raw["hasShared"] === true,
      hasPrivate: raw["hasPrivate"] === true,
      matrix: {
        id:
          typeof matrix["id"] === "string"
            ? matrix["id"]
            : typeof raw["id"] === "string"
              ? raw["id"]
              : "",
        slug,
        context,
        dockerfile,
        target: targetValue || "final",
        platform,
        services: services.join(","),
        images: typeof matrix["images"] === "string" ? matrix["images"] : "",
        heavy: "true",
        args: matrixArgs,
      },
    });
  }
  return { schemaVersion: 1, builderVersion, targets };
}

function requireStringValue(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} tidak valid`);
  return value;
}

function isWithinDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function removeGuestCacheBuilder(builder: string): Promise<void> {
  await execFileAsync("docker", ["buildx", "rm", builder], {
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
  }).catch(() => undefined);
}

async function createGuestCacheBuilder(builder: string): Promise<void> {
  await removeGuestCacheBuilder(builder);
  const config = path.join(RUNTIME_ROOT, `${builder}.toml`);
  writeFileSync(config, "[system]\nmaxRegistryConcurrency = 1\n", { mode: 0o600 });
  await execFileAsync(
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
      `image=${GUEST_BUILDKIT_IMAGE}`,
      "--driver-opt",
      `env.HTTP_PROXY=${BUILD_PROXY_URL}`,
      "--driver-opt",
      `env.HTTPS_PROXY=${BUILD_PROXY_URL}`,
      "--buildkitd-config",
      config,
    ],
    { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
  );
  await execFileAsync("docker", ["buildx", "inspect", "--bootstrap", builder], {
    timeout: 300_000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

async function buildHeavyPreviewTarget(options: {
  target: PreviewCacheTarget;
  config: PreviewBootstrapConfig;
  manifest: PreviewCacheManifest;
  builder: string;
  tag: string;
  buildEnv: NodeJS.ProcessEnv;
}): Promise<GuestPreviewCacheWriteTarget | null> {
  const { target, config, manifest, builder, tag, buildEnv } = options;
  const workRoot = path.join(PREVIEW_CACHE_BUILD_ROOT, target.slug);
  const quarantineDir = path.join(workRoot, "quarantine");
  const metadataPath = path.join(workRoot, "metadata.json");
  mkdirSync(quarantineDir, { recursive: true, mode: 0o700 });
  mkdirSync(path.dirname(metadataPath), { recursive: true, mode: 0o700 });
  rmSync(metadataPath, { force: true });
  const args = [
    "--experimental-strip-types",
    PREVIEW_BUILD_IMAGE_SCRIPT,
    "--matrix-json",
    JSON.stringify(target.matrix),
    "--tag",
    tag,
    "--sha",
    config.candidateSha,
    "--cache-backend",
    "buildkit",
    "--cache-dir",
    quarantineDir,
    "--metadata-output",
    metadataPath,
    "--run-id",
    `preview-${String(config.sessionId)}-${String(config.generation)}`,
    "--run-attempt",
    String(config.generation),
    "--builder",
    builder,
    "--builder-version",
    manifest.builderVersion,
  ];
  const cacheSources: string[] = [];
  if (target.hasShared) {
    const directory = path.join(PREVIEW_CACHE_INPUT_ROOT, target.slug, "shared");
    if (existsSync(directory)) cacheSources.push(directory);
  }
  if (target.hasPrivate) {
    const directory = path.join(PREVIEW_CACHE_INPUT_ROOT, target.slug, "private");
    if (existsSync(directory)) cacheSources.push(directory);
  }
  for (const directory of cacheSources) {
    args.push("--cache-from-dir", directory);
  }
  if (target.skipExport) {
    args.push("--cache-to", "false");
  }
  await execFileAsync(process.execPath, args, {
    cwd: config.sourceRoot,
    env: buildEnv,
    timeout: 60 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const metadataRaw: unknown = JSON.parse(readFileSync(metadataPath, "utf8"));
  if (!isRecord(metadataRaw) || metadataRaw["status"] !== "success") {
    throw new Error(`Metadata build cache ${target.slug} tidak sukses`);
  }
  const provenance = metadataRaw["provenance"];
  if (!isRecord(provenance)) {
    throw new Error(`Metadata build cache ${target.slug} tidak lengkap`);
  }
  const imageDigest = requireStringValue(provenance["imageDigest"], "digest image build");
  if (!/^sha256:[0-9a-f]{64}$/.test(imageDigest)) {
    throw new Error(`Digest image build ${target.slug} tidak valid`);
  }
  if (target.skipExport) return null;
  const cacheExport = metadataRaw["cacheExport"];
  if (!isRecord(cacheExport)) {
    throw new Error(`Metadata build cache ${target.slug} tidak lengkap`);
  }
  const exportDirectory = requireStringValue(cacheExport["directory"], "direktori ekspor cache");
  if (
    !path.isAbsolute(exportDirectory) ||
    !isWithinDirectory(PREVIEW_CACHE_BUILD_ROOT, exportDirectory)
  ) {
    throw new Error(`Direktori ekspor cache ${target.slug} keluar dari area build`);
  }
  if (!existsSync(exportDirectory)) {
    throw new Error(`Direktori ekspor cache ${target.slug} tidak ditemukan`);
  }
  return {
    slug: target.slug,
    exportDirectory,
    metadata: { imageDigest },
  };
}

async function sealBuildEgress(): Promise<void> {
  let fd: number;
  try {
    fd = openSync(BUILD_EGRESS_CONTROL, constants.O_RDWR | constants.O_NONBLOCK);
  } catch {
    throw new Error("Kanal kontrol egress build tidak tersedia");
  }
  try {
    writeSync(fd, "BUILD_DONE\n");
    const deadline = Date.now() + 60_000;
    const buffer = Buffer.alloc(1024);
    let pending = "";
    while (Date.now() < deadline) {
      let bytes = 0;
      try {
        bytes = readSync(fd, buffer, 0, buffer.length, null);
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
        if (code !== "EAGAIN" && code !== "EWOULDBLOCK") throw error;
      }
      if (bytes > 0) {
        pending += buffer.subarray(0, bytes).toString("utf8");
        for (const line of pending.split("\n")) {
          if (line.trim() === "SEALED") return;
          if (line.trim() === "SEAL_FAILED") {
            throw new Error("Host menolak seal egress build");
          }
        }
      }
      await sleep(100);
    }
    throw new Error("Konfirmasi SEALED egress build timeout");
  } finally {
    closeSync(fd);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function execErrorOutput(error: unknown): string {
  if (!isRecord(error)) {
    return error instanceof Error ? error.message : String(error);
  }
  const stderr = typeof error["stderr"] === "string" ? error["stderr"] : "";
  const stdout = typeof error["stdout"] === "string" ? error["stdout"] : "";
  const message = typeof error["message"] === "string" ? error["message"] : "";
  return (stderr + stdout).slice(-4000) || message;
}

function composeArgs(config: PreviewBootstrapConfig, command: readonly string[]): string[] {
  const args = ["compose", "-p", config.composeProject];
  for (const file of config.composeFiles) {
    args.push("-f", path.join(config.sourceRoot, file));
  }
  args.push("--env-file", path.join(RUNTIME_ROOT, config.envFile));
  args.push(...command);
  return args;
}

function parseComposeConfig(text: string): PreviewComposeConfig {
  const parsed: unknown = JSON.parse(text) as unknown;
  if (!isRecord(parsed) || !isRecord(parsed["services"])) {
    throw new Error("Konfigurasi compose efektif tidak valid");
  }
  return { services: parsed["services"] };
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitReady(check: { url: string; timeoutMs: number }): Promise<void> {
  const deadline = Date.now() + check.timeoutMs;
  for (;;) {
    try {
      const response = await fetch(check.url, { signal: AbortSignal.timeout(5_000) });
      if (response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return;
      }
    } catch {
      void 0;
    }
    if (Date.now() >= deadline) throw new Error(`Readiness timeout: ${check.url}`);
    await sleep(2_000);
  }
}

async function bootstrapPreviewGuest(input: unknown): Promise<PreviewBootstrapConfig> {
  const config = validatePreviewBootstrap(input);
  verifyPreviewBootstrapFiles(config);
  const baseArgs = composeArgs(config, []);
  const rendered = await execFileAsync("docker", [...baseArgs, "config", "--format", "json"], {
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const composeConfig = parseComposeConfig(rendered.stdout);
  const policy = validatePreviewComposePolicy(composeConfig);
  if (!policy.ok) throw new Error(`Compose preview melanggar isolasi: ${policy.errors.join("; ")}`);
  const buildableServices: string[] = [];
  for (const service of config.services) {
    const definition = composeConfig.services[service];
    if (!Object.hasOwn(composeConfig.services, service) || !isRecord(definition)) {
      throw new Error(`Service preview tidak ditemukan: ${service}`);
    }
    if (definition["build"] !== undefined) buildableServices.push(service);
  }
  const pullableServices: string[] = [];
  for (const [name, definition] of Object.entries(composeConfig.services)) {
    if (isRecord(definition) && definition["build"] === undefined) pullableServices.push(name);
  }
  const buildEnv = {
    ...process.env,
    HTTP_PROXY: BUILD_PROXY_URL,
    HTTPS_PROXY: BUILD_PROXY_URL,
    http_proxy: BUILD_PROXY_URL,
    https_proxy: BUILD_PROXY_URL,
    NO_PROXY: BUILD_NO_PROXY,
    no_proxy: BUILD_NO_PROXY,
    COMPOSE_BAKE: "false",
    COMPOSE_PARALLEL_LIMIT: "1",
    DOCKER_BUILDKIT: "1",
    BUILDKIT_PROGRESS: "plain",
  };
  const proxyBuildArgs = [
    `HTTP_PROXY=${BUILD_PROXY_URL}`,
    `HTTPS_PROXY=${BUILD_PROXY_URL}`,
    `http_proxy=${BUILD_PROXY_URL}`,
    `https_proxy=${BUILD_PROXY_URL}`,
    `NO_PROXY=${BUILD_NO_PROXY}`,
    `no_proxy=${BUILD_NO_PROXY}`,
  ].flatMap((entry) => ["--build-arg", entry]);
  const cacheManifest = loadPreviewCacheManifest();
  const cacheTargetsByService = new Map<string, PreviewCacheTarget>();
  for (const target of cacheManifest?.targets ?? []) {
    for (const service of target.services) {
      cacheTargetsByService.set(service, target);
    }
  }
  const builtCacheTargets = new Map<string, GuestPreviewCacheWriteTarget | null>();
  const cacheExportRecords: GuestPreviewCacheWriteTarget[] = [];
  try {
    let builder: string | null = null;
    if (
      cacheManifest !== null &&
      cacheManifest.targets.length > 0 &&
      buildableServices.some((service) => cacheTargetsByService.has(service))
    ) {
      builder = `gemastik-preview-${String(config.sessionId)}-${String(config.generation)}`;
      logProgress(`menyiapkan builder cache BuildKit ${builder}`);
      await createGuestCacheBuilder(builder);
    }
    try {
      for (const service of buildableServices) {
        const cacheTarget = cacheTargetsByService.get(service);
        if (cacheManifest !== null && cacheTarget !== undefined) {
          if (!builtCacheTargets.has(cacheTarget.slug)) {
            const definition = composeConfig.services[service];
            const configuredImage =
              isRecord(definition) && typeof definition["image"] === "string"
                ? definition["image"]
                : "";
            const tag =
              configuredImage && !/\s/.test(configuredImage)
                ? configuredImage
                : `gemastik-ci-${cacheTarget.slug}:${config.candidateSha}`;
            if (builder === null) throw new Error("Builder cache BuildKit belum tersedia");
            logProgress(`build berat ${cacheTarget.slug} untuk ${service}`);
            try {
              const imported = await buildHeavyPreviewTarget({
                target: cacheTarget,
                config,
                manifest: cacheManifest,
                builder,
                tag,
                buildEnv,
              });
              builtCacheTargets.set(cacheTarget.slug, imported);
              if (imported !== null) cacheExportRecords.push(imported);
            } catch (error) {
              logProgress(`build berat ${cacheTarget.slug} gagal: ${execErrorOutput(error)}`);
              throw error;
            }
          }
          continue;
        }
        logProgress(`build ${service}`);
        try {
          await execFileAsync("docker", [...baseArgs, "build", ...proxyBuildArgs, service], {
            env: buildEnv,
            timeout: 60 * 60 * 1000,
            maxBuffer: 64 * 1024 * 1024,
          });
        } catch (error) {
          logProgress(`build ${service} gagal: ${execErrorOutput(error)}`);
          throw error;
        }
      }
      if (cacheManifest !== null) {
        if (!existsSync(PREVIEW_CACHE_EXPORT_DEVICE)) {
          throw new Error("Perangkat ekspor cache preview tidak tersedia");
        }
        logProgress(
          `mengekspor ${String(cacheExportRecords.length)} target cache ke perangkat privat`,
        );
        writeGuestPreviewCacheExport(PREVIEW_CACHE_EXPORT_DEVICE, cacheExportRecords);
      }
    } finally {
      if (builder !== null) {
        await removeGuestCacheBuilder(builder);
      }
    }
    logProgress(`menarik image runtime non-build (${String(pullableServices.length)})`);
    if (pullableServices.length > 0) {
      await execFileAsync("docker", [...baseArgs, "pull", ...pullableServices], {
        env: buildEnv,
        timeout: 60 * 60 * 1000,
        maxBuffer: 16 * 1024 * 1024,
      });
    }
    logProgress("build selesai; mencabut egress build");
    await sealBuildEgress();
    logProgress("egress build tercabut; menjalankan compose");
    try {
      await execFileAsync(
        "docker",
        [
          ...baseArgs,
          "up",
          "-d",
          "--no-build",
          "--pull",
          "never",
          "--remove-orphans",
          "--wait",
          ...config.services,
        ],
        { timeout: 45 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 },
      );
    } catch (error) {
      let disk = "";
      try {
        disk = execFileSync("df", ["-h", "/", "/var/lib/docker"], { encoding: "utf8" });
      } catch {
        disk = "";
      }
      logProgress(`compose up gagal: ${execErrorOutput(error)}\n${disk}`);
      throw error;
    }
    logProgress("compose selesai; memeriksa readiness");
    for (const check of config.readinessChecks) {
      await waitReady(check);
    }
    logProgress("semua layanan siap");
    mkdirSync(path.dirname(config.readyMarker), { recursive: true, mode: 0o700 });
    const marker = {
      schemaVersion: 1,
      sessionId: config.sessionId,
      generation: config.generation,
      candidateSha: config.candidateSha,
      readyAt: new Date().toISOString(),
    };
    const fs = await import("node:fs");
    fs.writeFileSync(config.readyMarker, JSON.stringify(marker) + "\n", { mode: 0o600 });
    return config;
  } catch (error) {
    await execFileAsync("docker", [...baseArgs, "down", "-v", "--remove-orphans"], {
      timeout: 10 * 60 * 1000,
      maxBuffer: 4 * 1024 * 1024,
    }).catch(() => undefined);
    throw error;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let bootstrapFile = DEFAULT_BOOTSTRAP_FILE;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--bootstrap") bootstrapFile = args[++index] ?? bootstrapFile;
    else throw new Error(`Argumen tidak dikenal: ${String(args[index])}`);
  }
  if (!path.isAbsolute(bootstrapFile) || !bootstrapFile.startsWith("/run/gemastik-preview/")) {
    throw new Error("Path bootstrap preview tidak diizinkan");
  }
  if (!existsSync(bootstrapFile)) throw new Error("Berkas bootstrap preview belum tersedia");
  const parsed: unknown = JSON.parse(readFileSync(bootstrapFile, "utf8").replace(/^\uFEFF/, ""));
  const config = await bootstrapPreviewGuest(parsed);
  process.stdout.write(
    JSON.stringify({ ok: true, sessionId: config.sessionId, generation: config.generation }) + "\n",
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[preview-controller] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

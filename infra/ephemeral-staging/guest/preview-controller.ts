import { execFile, execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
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

const execFileAsync = promisify(execFile);
const logProgress = (message: string): void => {
  process.stderr.write(`[preview-controller] ${message}\n`);
};
const DEFAULT_BOOTSTRAP_FILE = "/run/gemastik-preview/bootstrap.json";
const RUNTIME_ROOT = "/run/gemastik-preview";
const BUILD_EGRESS_CONTROL = "/dev/virtio-ports/preview-build-control";
const BUILD_PROXY_URL = "http://10.0.2.100:3128";
const BUILD_NO_PROXY = "localhost,127.0.0.1,::1,10.0.2.100,172.17.0.1,host.docker.internal";

async function sealBuildEgress(): Promise<void> {
  if (!existsSync(BUILD_EGRESS_CONTROL)) {
    throw new Error("Kanal kontrol egress build tidak tersedia");
  }
  const fd = openSync(BUILD_EGRESS_CONTROL, constants.O_RDWR | constants.O_NONBLOCK);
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
  try {
    for (const service of buildableServices) {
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
    fs.writeFileSync(config.readyMarker, `${JSON.stringify(marker)}\n`, { mode: 0o600 });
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
    `${JSON.stringify({ ok: true, sessionId: config.sessionId, generation: config.generation })}\n`,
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

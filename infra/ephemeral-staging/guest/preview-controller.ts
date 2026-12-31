import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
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
const DEFAULT_DEPENDENCIES_FILE = "/run/gemastik-preview/deps.json";
const BUILD_COMPOSE_FILE = "/opt/gemastik-preview/source/compose.build.preview.yml";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function composeArgs(config: PreviewBootstrapConfig, command: readonly string[]): string[] {
  const args = ["compose", "-p", config.composeProject];
  for (const file of config.composeFiles) {
    args.push("-f", path.join(config.sourceRoot, file));
  }
  args.push("--env-file", path.join(config.sourceRoot, config.envFile));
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

export function parseDependencyState(file: string): {
  ociArchives: Array<{ image: string; archive: string }>;
} {
  if (!existsSync(file)) throw new Error("Dependensi offline preview belum diverifikasi");
  const raw: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!isRecord(raw) || raw["schemaVersion"] !== 1 || !Array.isArray(raw["ociArchives"])) {
    throw new Error("State dependensi offline preview tidak valid");
  }
  const ociArchives: Array<{ image: string; archive: string }> = [];
  for (const entry of raw["ociArchives"]) {
    if (
      !isRecord(entry) ||
      typeof entry["image"] !== "string" ||
      typeof entry["archive"] !== "string" ||
      !path.isAbsolute(entry["archive"])
    ) {
      throw new Error("Entri OCI dependensi offline tidak valid");
    }
    ociArchives.push({ image: entry["image"], archive: entry["archive"] });
  }
  if (ociArchives.length === 0) throw new Error("Daftar OCI dependensi kosong");
  return { ociArchives };
}

async function loadOfflineDependencies(stateFile: string): Promise<void> {
  const state = parseDependencyState(stateFile);
  for (const [index, entry] of state.ociArchives.entries()) {
    if (!existsSync(entry.archive)) {
      throw new Error(`Arsip OCI dependensi tidak ditemukan: ${entry.image}`);
    }
    logProgress(`memuat arsip OCI ${String(index + 1)}/${String(state.ociArchives.length)}`);
    await execFileAsync("docker", ["load", "--input", entry.archive], {
      timeout: 10 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
    });
  }
}

async function bootstrapPreviewGuest(input: unknown): Promise<PreviewBootstrapConfig> {
  const config = validatePreviewBootstrap(input);
  verifyPreviewBootstrapFiles(config);
  logProgress("memuat arsip OCI dependensi");
  await loadOfflineDependencies(DEFAULT_DEPENDENCIES_FILE);
  logProgress("arsip OCI selesai dimuat");
  const baseArgs = composeArgs(config, []);
  const rendered = await execFileAsync("docker", [...baseArgs, "config", "--format", "json"], {
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const composeConfig = parseComposeConfig(rendered.stdout);
  const policy = validatePreviewComposePolicy(composeConfig);
  if (!policy.ok) throw new Error(`Compose preview melanggar isolasi: ${policy.errors.join("; ")}`);
  for (const service of config.services) {
    if (!Object.hasOwn(composeConfig.services, service)) {
      throw new Error(`Service preview tidak ditemukan: ${service}`);
    }
  }
  if (!existsSync(BUILD_COMPOSE_FILE)) {
    throw new Error("Konfigurasi build offline preview tidak ditemukan");
  }
  try {
    const buildBaseArgs = [
      "compose",
      "-p",
      config.composeProject,
      "--env-file",
      path.join(config.sourceRoot, config.envFile),
      "-f",
      BUILD_COMPOSE_FILE,
    ];
    const buildEnv = {
      ...process.env,
      COMPOSE_BAKE: "false",
      COMPOSE_PARALLEL_LIMIT: "1",
      DOCKER_BUILDKIT: "1",
    };
    for (const service of config.services) {
      logProgress(`build ${service}`);
      await execFileAsync("docker", [...buildBaseArgs, "build", service], {
        env: buildEnv,
        timeout: 60 * 60 * 1000,
        maxBuffer: 64 * 1024 * 1024,
      });
    }
    logProgress("build selesai; menjalankan compose");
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

import { existsSync, statSync } from "node:fs";
import path from "node:path";

export interface PreviewReadinessCheck {
  url: string;
  timeoutMs: number;
}

export interface PreviewBootstrapConfig {
  schemaVersion: 1;
  sessionId: number;
  generation: number;
  candidateSha: string;
  sourceRoot: string;
  composeProject: string;
  composeFiles: readonly string[];
  envFile: string;
  services: readonly string[];
  readinessChecks: readonly PreviewReadinessCheck[];
  readyMarker: string;
}

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const PROJECT_PATTERN = /^[a-z0-9][a-z0-9_-]{1,62}$/;
const SERVICE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const ALLOWED_SOURCE_ROOT = "/opt/gemastik-preview/source";
const ALLOWED_RUNTIME_ROOT = "/run/gemastik-preview";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function fail(message: string): never {
  throw new Error(message);
}

function safeRelative(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib string`);
  const normalized = value.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    fail(`${label} wajib path relatif aman`);
  }
  return normalized;
}

export function validatePreviewBootstrap(input: unknown): PreviewBootstrapConfig {
  if (!isRecord(input)) fail("Bootstrap preview wajib berupa objek");
  const allowed = new Set([
    "schemaVersion",
    "sessionId",
    "generation",
    "candidateSha",
    "sourceRoot",
    "composeProject",
    "composeFiles",
    "envFile",
    "services",
    "readinessChecks",
    "readyMarker",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) fail(`Bootstrap preview memuat field tidak dikenal: ${key}`);
  }
  if (input["schemaVersion"] !== 1) fail("schemaVersion bootstrap preview wajib 1");
  const sessionId = input["sessionId"];
  const generation = input["generation"];
  if (typeof sessionId !== "number" || !Number.isSafeInteger(sessionId) || sessionId <= 0) {
    fail("sessionId bootstrap tidak valid");
  }
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation <= 0) {
    fail("generation bootstrap tidak valid");
  }
  const candidateSha = input["candidateSha"];
  if (typeof candidateSha !== "string" || !SHA_PATTERN.test(candidateSha)) {
    fail("candidateSha bootstrap tidak valid");
  }
  const sourceRoot = input["sourceRoot"];
  if (sourceRoot !== ALLOWED_SOURCE_ROOT) {
    fail(`sourceRoot bootstrap wajib ${ALLOWED_SOURCE_ROOT}`);
  }
  const composeProject = input["composeProject"];
  if (typeof composeProject !== "string" || !PROJECT_PATTERN.test(composeProject)) {
    fail("composeProject bootstrap tidak valid");
  }
  const rawComposeFiles = input["composeFiles"];
  if (!isUnknownArray(rawComposeFiles) || rawComposeFiles.length === 0) {
    fail("composeFiles bootstrap wajib terisi");
  }
  const composeFiles = rawComposeFiles.map((entry) => safeRelative(entry, "composeFiles"));
  const envFile = safeRelative(input["envFile"], "envFile");
  const rawServices = input["services"];
  if (!isUnknownArray(rawServices) || rawServices.length === 0) {
    fail("services bootstrap wajib terisi");
  }
  const services: string[] = [];
  for (const service of rawServices) {
    if (typeof service !== "string" || !SERVICE_PATTERN.test(service)) {
      fail("Nama service bootstrap tidak valid");
    }
    services.push(service);
  }
  const rawChecks = input["readinessChecks"];
  if (!isUnknownArray(rawChecks) || rawChecks.length === 0) {
    fail("readinessChecks bootstrap wajib terisi");
  }
  const readinessChecks: PreviewReadinessCheck[] = [];
  for (const check of rawChecks) {
    if (!isRecord(check)) fail("readinessChecks bootstrap tidak valid");
    const url = check["url"];
    let parsed: URL;
    try {
      parsed = new URL(typeof url === "string" ? url : "");
    } catch {
      fail("URL readiness bootstrap tidak valid");
    }
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      !(
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname.endsWith("-web") ||
        parsed.hostname === "platform-api" ||
        parsed.hostname === "ppid-api" ||
        parsed.hostname === "dukcapil-api" ||
        parsed.hostname === "dpmptsp-api" ||
        parsed.hostname === "lightrag-adapter" ||
        parsed.hostname === "mineru-api" ||
        parsed.hostname === "firecrawl-api" ||
        parsed.hostname === "ai-inference" ||
        parsed.hostname === "ollama"
      )
    ) {
      fail("URL readiness bootstrap harus internal guest");
    }
    const timeoutMs = check["timeoutMs"];
    if (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000) {
      fail("timeoutMs readiness bootstrap tidak valid");
    }
    readinessChecks.push({ url: parsed.toString(), timeoutMs });
  }
  const readyMarker = input["readyMarker"];
  if (
    typeof readyMarker !== "string" ||
    !path.isAbsolute(readyMarker) ||
    !readyMarker.startsWith(`${ALLOWED_RUNTIME_ROOT}/`) ||
    readyMarker.includes("..")
  ) {
    fail(`readyMarker bootstrap wajib berada di ${ALLOWED_RUNTIME_ROOT}`);
  }
  return {
    schemaVersion: 1,
    sessionId,
    generation,
    candidateSha,
    sourceRoot,
    composeProject,
    composeFiles,
    envFile,
    services,
    readinessChecks,
    readyMarker,
  };
}

export function verifyPreviewBootstrapFiles(config: PreviewBootstrapConfig): void {
  if (!existsSync(config.sourceRoot) || !statSync(config.sourceRoot).isDirectory()) {
    fail("sourceRoot bootstrap tidak ditemukan");
  }
  for (const relative of config.composeFiles) {
    const file = path.resolve(config.sourceRoot, relative);
    const relativeCheck = path.relative(config.sourceRoot, file);
    if (relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) {
      fail(`Path bootstrap keluar dari sourceRoot: ${relative}`);
    }
    if (!existsSync(file) || !statSync(file).isFile()) {
      fail(`Berkas bootstrap tidak ditemukan: ${relative}`);
    }
  }
  const envPath = path.resolve(ALLOWED_RUNTIME_ROOT, config.envFile);
  const envRelative = path.relative(ALLOWED_RUNTIME_ROOT, envPath);
  if (envRelative.startsWith("..") || path.isAbsolute(envRelative)) {
    fail(`Path env bootstrap keluar dari runtime: ${config.envFile}`);
  }
  if (!existsSync(envPath) || !statSync(envPath).isFile()) {
    fail(`Berkas env bootstrap tidak ditemukan: ${config.envFile}`);
  }
}

export function validatePreviewComposePolicy(config: PreviewComposeConfig): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const services = config.services;
  for (const [name, service] of Object.entries(services)) {
    if (!isRecord(service)) {
      errors.push(`Service ${name} tidak valid`);
      continue;
    }
    if (service["privileged"] === true) errors.push(`Service ${name} privileged`);
    if (service["network_mode"] === "host") errors.push(`Service ${name} memakai host network`);
    const environment = service["environment"];
    if (isRecord(environment)) {
      for (const [key, value] of Object.entries(environment)) {
        if (
          typeof value === "string" &&
          (/docker\.sock/i.test(value) ||
            /\/srv\/production|\/mnt\/model-storage\/production/i.test(value))
        ) {
          errors.push(`Service ${name} memuat nilai terlarang pada ${key}`);
        }
      }
    }
    const volumes = service["volumes"];
    if (isUnknownArray(volumes)) {
      for (const volume of volumes) {
        const source = isRecord(volume)
          ? volume["source"]
          : typeof volume === "string"
            ? volume.split(":")[0]
            : "";
        if (
          typeof source === "string" &&
          (/docker\.sock/i.test(source) ||
            /\/srv\/production|\/mnt\/model-storage\/production|\/etc\/gemastik-ephemeral|\/var\/lib\/gemastik-ephemeral/i.test(
              source,
            ))
        ) {
          errors.push(`Service ${name} me-mount path terlarang: ${source}`);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export interface PreviewComposeConfig {
  services: Record<string, unknown>;
}

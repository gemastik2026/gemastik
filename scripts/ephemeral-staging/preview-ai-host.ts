import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { parseDocument } from "yaml";
import {
  DEFAULT_BUILD_CACHE_BUILDER_VERSION,
  resolveBuildCacheInputs,
} from "../ci/build-cache-inputs.ts";
import { extractPreviewSourceArchive } from "./preview-build-cache.ts";
import { defaultCommandRunner } from "./runtime.ts";
import type { CommandRunner } from "./runtime.ts";
import {
  atomicWriteJson,
  isRecord,
  isUnknownArray,
  normalizeRelativePath,
  readJsonFile,
  sha256File,
  stableDigest,
} from "./util.ts";

export const AI_HOST_MANIFEST_SCHEMA_VERSION = 1 as const;
export const AI_HOST_MANIFEST_KIND = "gemastik-ai-host-manifest";
export const AI_HOST_MANIFEST_FILE = "ai-host-manifest.json";
export const AI_HOST_REPOSITORY = "gemastik2026/gemastik";
export const AI_HOST_PLATFORM = "linux/amd64";
export const AI_HOST_DOCKERFILE = "systems/ai-plane/mineru/Dockerfile";
export const AI_HOST_COMPOSE_FILE = "systems/ai-plane/compose.yml";
export const AI_HOST_MODEL_LOCK_FILE = "systems/ai-plane/models.lock.json";
export const AI_HOST_REQUIREMENTS_FILE = "systems/ai-plane/mineru/requirements.lock";
export const AI_HOST_MINERU_CONFIG_FILE = "systems/ai-plane/mineru/mineru-api.json";
export const AI_HOST_SCRIPT_FILES = [
  "systems/ai-plane/mineru/inference_supervisor.py",
  "systems/ai-plane/mineru/inference_health.py",
  "systems/ai-plane/mineru/mineru_gpu_check.py",
] as const;

export const AI_HOST_PROFILE_SOURCE_FILES = [
  AI_HOST_DOCKERFILE,
  AI_HOST_COMPOSE_FILE,
  AI_HOST_MODEL_LOCK_FILE,
  AI_HOST_REQUIREMENTS_FILE,
  AI_HOST_MINERU_CONFIG_FILE,
  ...AI_HOST_SCRIPT_FILES,
] as const;

export const AI_HOST_SERVICES = {
  mineru: {
    containerName: "gemastik-ai-mineru",
    role: "ai-host-mineru",
    composeService: "mineru-api",
    modelTarget: "/models/mineru-pipeline/MinerU-4_models_torch",
  },
  reranker: {
    containerName: "gemastik-ai-reranker",
    role: "ai-host-reranker",
    composeService: "ai-inference",
    modelTarget: "/models/bge-reranker-v2-m3",
  },
} as const;

export type AiHostServiceKey = keyof typeof AI_HOST_SERVICES;

const IMAGE_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*(?::[A-Za-z0-9._-]+)$/;
const IMAGE_ID_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const REVISION_PATTERN = /^[0-9a-f]{40}$/;
const INSTALLATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const CONTAINER_FILE_SOURCES: ReadonlyArray<{
  containerPath: string;
  sourcePath: (typeof AI_HOST_PROFILE_SOURCE_FILES)[number];
  kind: "script" | "config";
}> = [
  {
    containerPath: "/opt/gemastik/inference_supervisor.py",
    sourcePath: "systems/ai-plane/mineru/inference_supervisor.py",
    kind: "script",
  },
  {
    containerPath: "/opt/gemastik/inference_health.py",
    sourcePath: "systems/ai-plane/mineru/inference_health.py",
    kind: "script",
  },
  {
    containerPath: "/opt/gemastik/mineru_gpu_check.py",
    sourcePath: "systems/ai-plane/mineru/mineru_gpu_check.py",
    kind: "script",
  },
  {
    containerPath: "/etc/mineru/mineru-api.json",
    sourcePath: "systems/ai-plane/mineru/mineru-api.json",
    kind: "config",
  },
];

const IMAGE_HASH_SCRIPT = [
  "import hashlib, json, sys",
  "result = {}",
  "for value in sys.argv[1:]:",
  "    digest = hashlib.sha256()",
  "    with open(value, 'rb') as stream:",
  "        for chunk in iter(lambda: stream.read(1048576), b''):",
  "            digest.update(chunk)",
  "    result[value] = digest.hexdigest()",
  "print(json.dumps(result, sort_keys=True))",
].join("\n");

export interface AiHostProfileFile {
  path: string;
  sha256: string;
}

export interface AiHostProfileMineruModel {
  version: string;
  vllmVersion: string;
  revisionKey: string;
  revision: string;
  files: Array<{ path: string; bytes: number; sha256: string }>;
}

export interface AiHostProfile {
  schemaVersion: 1;
  platform: typeof AI_HOST_PLATFORM;
  image: {
    dockerfile: string;
    dockerfileSha256: string;
    baseImage: string;
    builderVersion: string;
    dependencyCacheKey: string;
    runtimeCacheKey: string;
    requirementsLockSha256: string;
  };
  scripts: AiHostProfileFile[];
  config: {
    mineruApiJsonSha256: string;
    services: {
      mineru: Record<string, unknown>;
      reranker: Record<string, unknown>;
    };
  };
  models: {
    lockSha256: string;
    mineru: AiHostProfileMineruModel;
    reranker: { repository: string; revision: string };
    runtimeProfile: {
      mineru: Record<string, unknown>;
      reranker: Record<string, unknown>;
    };
  };
}

export interface AiHostManifestFile {
  containerPath: string;
  sourcePath: string;
  sha256: string;
}

export interface AiHostManifest {
  schemaVersion: 1;
  kind: typeof AI_HOST_MANIFEST_KIND;
  installationId: string;
  generatedAt: string;
  image: {
    reference: string;
    imageId: string;
    verifiedFiles: AiHostManifestFile[];
  };
  compatibility: {
    profileKey: string;
    profile: AiHostProfile;
  };
}

export interface AiHostDockerObservation {
  containers: Record<AiHostServiceKey, unknown>;
  imageByReference: unknown;
  imageById: unknown;
}

export interface ImageFileHashObserver {
  (input: {
    runner: CommandRunner;
    imageId: string;
    paths: readonly string[];
  }): Record<string, string>;
}

export interface VerifiedAiHostManifestResult {
  ok: boolean;
  errors: string[];
  manifest?: AiHostManifest | undefined;
  profileKey?: string | undefined;
}

export interface PreviewHostAiReuseDecision {
  ok: boolean;
  mode?: "host" | "isolated-candidate" | undefined;
  reason?: string | undefined;
  profileKey?: string | undefined;
  hostProfileKey?: string | undefined;
  manifestGeneratedAt?: string | undefined;
}

function fail(message: string): never {
  throw new Error(message);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib berupa string`);
  return value;
}

function requireSha256(value: unknown, label: string): string {
  return requireString(value, label).match(SHA256_PATTERN)?.[0] ?? fail(`${label} wajib SHA-256`);
}

function requireRevision(value: unknown, label: string): string {
  return (
    requireString(value, label).match(REVISION_PATTERN)?.[0] ?? fail(`${label} wajib revisi 40 hex`)
  );
}

function readCandidateText(root: string, relativeInput: string): string {
  const relative = normalizeRelativePath(relativeInput);
  const file = path.join(root, ...relative.split("/"));
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(file);
  } catch {
    fail(`Berkas kandidat AI tidak ditemukan: ${relative}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    fail(`Berkas kandidat AI harus berupa berkas reguler: ${relative}`);
  }
  return readFileSync(file, "utf8");
}

function cloneJsonRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${label} wajib berupa object`);
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (!isRecord(parsed)) fail(`${label} wajib berupa object`);
  return parsed;
}

function parseModelLock(text: string): {
  models: AiHostProfile["models"];
} {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, "")) as unknown;
  } catch {
    fail("models.lock.json kandidat tidak valid");
  }
  if (!isRecord(raw)) fail("models.lock.json kandidat wajib berupa object");
  const mineru = raw["mineru"];
  if (!isRecord(mineru)) fail("models.lock.json kandidat tidak memuat mineru");
  const mineruVersion = requireString(mineru["version"], "mineru.version");
  const vllmVersion = requireString(mineru["vllmVersion"], "mineru.vllmVersion");
  const revisionKey = "opendatalab/MinerU-4_models_torch";
  const revision = requireRevision(mineru[revisionKey], `mineru.${revisionKey}`);
  const rawFiles = mineru["files"];
  if (!isRecord(rawFiles) || Object.keys(rawFiles).length === 0) {
    fail("models.lock.json kandidat tidak memuat manifest berkas MinerU");
  }
  const files: AiHostProfileMineruModel["files"] = [];
  for (const [name, entry] of Object.entries(rawFiles)) {
    const relative = normalizeRelativePath(name);
    if (!isRecord(entry)) fail(`Entri berkas MinerU tidak valid: ${relative}`);
    const bytes = entry["bytes"];
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) {
      fail(`Ukuran berkas MinerU tidak valid: ${relative}`);
    }
    files.push({
      path: relative,
      bytes,
      sha256: requireSha256(entry["sha256"], `sha256 MinerU ${relative}`),
    });
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  const reranker = raw["reranker"];
  if (!isRecord(reranker)) fail("models.lock.json kandidat tidak memuat reranker");
  const repository = requireString(reranker["repository"], "reranker.repository");
  const rerankerRevision = requireRevision(reranker["revision"], "reranker.revision");
  const runtimeProfile = raw["runtimeProfile"];
  if (!isRecord(runtimeProfile)) {
    fail("models.lock.json kandidat tidak memuat runtimeProfile");
  }
  return {
    models: {
      lockSha256: stableDigest({
        mineru,
        reranker,
        runtimeProfile,
      }),
      mineru: {
        version: mineruVersion,
        vllmVersion,
        revisionKey,
        revision,
        files,
      },
      reranker: { repository, revision: rerankerRevision },
      runtimeProfile: {
        mineru: cloneJsonRecord(runtimeProfile["mineru"], "runtimeProfile.mineru"),
        reranker: cloneJsonRecord(runtimeProfile["reranker"], "runtimeProfile.reranker"),
      },
    },
  };
}

function parseComposeServices(text: string): AiHostProfile["config"]["services"] {
  let parsed: unknown;
  try {
    const document = parseDocument(text);
    if (document.errors.length > 0) {
      fail(
        `Compose AI Plane kandidat tidak valid: ${document.errors
          .map((error) => error.message)
          .join("; ")}`,
      );
    }
    parsed = document.toJS();
  } catch (error) {
    fail(
      `Compose AI Plane kandidat tidak dapat dibaca: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed) || !isRecord(parsed["services"])) {
    fail("Compose AI Plane kandidat tidak memuat services");
  }
  const services = parsed["services"];
  const pick = (serviceName: string): Record<string, unknown> => {
    const value = services[serviceName];
    if (!isRecord(value)) fail(`Compose AI Plane kandidat tidak memuat layanan ${serviceName}`);
    return cloneJsonRecord(value, `layanan ${serviceName}`);
  };
  return {
    mineru: pick(AI_HOST_SERVICES.mineru.composeService),
    reranker: pick(AI_HOST_SERVICES.reranker.composeService),
  };
}

export function computeAiHostProfile(rootInput: string): AiHostProfile {
  const root = path.resolve(rootInput);
  readCandidateText(root, AI_HOST_DOCKERFILE);
  readCandidateText(root, AI_HOST_SCRIPT_FILES[0]);
  readCandidateText(root, AI_HOST_SCRIPT_FILES[1]);
  readCandidateText(root, AI_HOST_SCRIPT_FILES[2]);
  readCandidateText(root, AI_HOST_MINERU_CONFIG_FILE);
  readCandidateText(root, AI_HOST_REQUIREMENTS_FILE);
  const modelsText = readCandidateText(root, AI_HOST_MODEL_LOCK_FILE);
  const composeText = readCandidateText(root, AI_HOST_COMPOSE_FILE);
  const { models } = parseModelLock(modelsText);
  const scripts: AiHostProfileFile[] = AI_HOST_SCRIPT_FILES.map((relative) => ({
    path: relative,
    sha256: sha256File(path.join(root, ...relative.split("/"))),
  }));
  let inputs: ReturnType<typeof resolveBuildCacheInputs>;
  try {
    inputs = resolveBuildCacheInputs({
      root,
      dockerfile: AI_HOST_DOCKERFILE,
      target: "final",
      platform: AI_HOST_PLATFORM,
      args: { AI_PLANE_RELEASE_SHA: "0".repeat(40) },
      builderVersion: DEFAULT_BUILD_CACHE_BUILDER_VERSION,
    });
  } catch (error) {
    fail(
      `Input build AI kandidat tidak valid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const dependencyCacheKey = inputs.dependencyKey ?? inputs.key;
  const runtimeCacheKey = inputs.runtimeExactKey ?? inputs.key;
  return {
    schemaVersion: 1,
    platform: AI_HOST_PLATFORM,
    image: {
      dockerfile: AI_HOST_DOCKERFILE,
      dockerfileSha256: inputs.dockerfileSha256,
      baseImage: inputs.baseImage,
      builderVersion: inputs.builderVersion,
      dependencyCacheKey,
      runtimeCacheKey,
      requirementsLockSha256: sha256File(path.join(root, ...AI_HOST_REQUIREMENTS_FILE.split("/"))),
    },
    scripts,
    config: {
      mineruApiJsonSha256: sha256File(path.join(root, ...AI_HOST_MINERU_CONFIG_FILE.split("/"))),
      services: parseComposeServices(composeText),
    },
    models,
  };
}

export function aiHostProfileKey(profile: AiHostProfile): string {
  return stableDigest(profile);
}

function parseProfileFile(value: unknown, label: string): AiHostProfileFile {
  if (!isRecord(value)) fail(`${label} tidak valid`);
  const filePath = normalizeRelativePath(requireString(value["path"], `${label}.path`));
  return { path: filePath, sha256: requireSha256(value["sha256"], `${label}.sha256`) };
}

function parseStoredAiHostProfile(raw: unknown): AiHostProfile {
  if (!isRecord(raw) || raw["schemaVersion"] !== 1) fail("Profil AI host tidak valid");
  if (raw["platform"] !== AI_HOST_PLATFORM) fail("Platform profil AI host tidak valid");
  const image = raw["image"];
  if (!isRecord(image) || image["dockerfile"] !== AI_HOST_DOCKERFILE) {
    fail("Image profil AI host tidak valid");
  }
  const scriptsRaw = raw["scripts"];
  if (!isUnknownArray(scriptsRaw)) fail("Daftar skrip profil AI host tidak valid");
  const scripts = scriptsRaw.map((entry, index) =>
    parseProfileFile(entry, `scripts[${String(index)}]`),
  );
  for (const required of AI_HOST_SCRIPT_FILES) {
    if (!scripts.some((entry) => entry.path === required)) {
      fail(`Skrip wajib tidak ada di profil AI host: ${required}`);
    }
  }
  const config = raw["config"];
  if (!isRecord(config) || !isRecord(config["services"])) {
    fail("Konfigurasi profil AI host tidak valid");
  }
  const services = config["services"];
  const mineruService = cloneJsonRecord(services["mineru"], "services.mineru");
  const rerankerService = cloneJsonRecord(services["reranker"], "services.reranker");
  const models = raw["models"];
  if (!isRecord(models) || !isRecord(models["mineru"]) || !isRecord(models["reranker"])) {
    fail("Model profil AI host tidak valid");
  }
  const mineruModel = models["mineru"];
  const filesRaw = mineruModel["files"];
  if (!isUnknownArray(filesRaw) || filesRaw.length === 0) {
    fail("Manifest berkas MinerU pada profil AI host tidak valid");
  }
  const files = filesRaw.map((entry) => {
    if (!isRecord(entry)) fail("Entri berkas MinerU pada profil AI host tidak valid");
    const bytes = entry["bytes"];
    if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) {
      fail("Ukuran berkas MinerU pada profil AI host tidak valid");
    }
    return {
      path: normalizeRelativePath(requireString(entry["path"], "mineru.files.path")),
      bytes,
      sha256: requireSha256(entry["sha256"], "mineru.files.sha256"),
    };
  });
  const runtimeProfile = models["runtimeProfile"];
  if (!isRecord(runtimeProfile)) fail("runtimeProfile profil AI host tidak valid");
  return {
    schemaVersion: 1,
    platform: AI_HOST_PLATFORM,
    image: {
      dockerfile: AI_HOST_DOCKERFILE,
      dockerfileSha256: requireSha256(image["dockerfileSha256"], "image.dockerfileSha256"),
      baseImage: requireString(image["baseImage"], "image.baseImage"),
      builderVersion: requireString(image["builderVersion"], "image.builderVersion"),
      dependencyCacheKey: requireSha256(image["dependencyCacheKey"], "image.dependencyCacheKey"),
      runtimeCacheKey: requireSha256(image["runtimeCacheKey"], "image.runtimeCacheKey"),
      requirementsLockSha256: requireSha256(
        image["requirementsLockSha256"],
        "image.requirementsLockSha256",
      ),
    },
    scripts,
    config: {
      mineruApiJsonSha256: requireSha256(
        config["mineruApiJsonSha256"],
        "config.mineruApiJsonSha256",
      ),
      services: { mineru: mineruService, reranker: rerankerService },
    },
    models: {
      lockSha256: requireSha256(models["lockSha256"], "models.lockSha256"),
      mineru: {
        version: requireString(mineruModel["version"], "mineru.version"),
        vllmVersion: requireString(mineruModel["vllmVersion"], "mineru.vllmVersion"),
        revisionKey: requireString(mineruModel["revisionKey"], "mineru.revisionKey"),
        revision: requireRevision(mineruModel["revision"], "mineru.revision"),
        files,
      },
      reranker: {
        repository: requireString(models["reranker"]["repository"], "reranker.repository"),
        revision: requireRevision(models["reranker"]["revision"], "reranker.revision"),
      },
      runtimeProfile: {
        mineru: cloneJsonRecord(runtimeProfile["mineru"], "runtimeProfile.mineru"),
        reranker: cloneJsonRecord(runtimeProfile["reranker"], "runtimeProfile.reranker"),
      },
    },
  };
}

function expectedImageFiles(profile: AiHostProfile): AiHostManifestFile[] {
  return CONTAINER_FILE_SOURCES.map((entry) => {
    let sha256: string;
    if (entry.kind === "script") {
      const found = profile.scripts.find((script) => script.path === entry.sourcePath);
      if (!found) fail(`Skrip profil tidak ditemukan: ${entry.sourcePath}`);
      sha256 = found.sha256;
    } else {
      sha256 = profile.config.mineruApiJsonSha256;
    }
    return { containerPath: entry.containerPath, sourcePath: entry.sourcePath, sha256 };
  }).sort((left, right) => left.containerPath.localeCompare(right.containerPath));
}

export function validateAiHostManifest(raw: unknown): {
  ok: boolean;
  errors: string[];
  manifest?: AiHostManifest | undefined;
} {
  const errors: string[] = [];
  try {
    if (!isRecord(raw)) fail("Manifest layanan AI host wajib berupa object");
    const allowed = new Set([
      "schemaVersion",
      "kind",
      "installationId",
      "generatedAt",
      "image",
      "compatibility",
    ]);
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key)) fail(`Manifest layanan AI host memuat field tidak dikenal: ${key}`);
    }
    if (raw["schemaVersion"] !== AI_HOST_MANIFEST_SCHEMA_VERSION) {
      fail("schemaVersion manifest layanan AI host wajib 1");
    }
    if (raw["kind"] !== AI_HOST_MANIFEST_KIND) {
      fail("kind manifest layanan AI host tidak valid");
    }
    const installationId = requireString(raw["installationId"], "installationId");
    if (!INSTALLATION_ID_PATTERN.test(installationId)) fail("installationId manifest tidak valid");
    const generatedAt = requireString(raw["generatedAt"], "generatedAt");
    if (!Number.isFinite(Date.parse(generatedAt))) fail("generatedAt manifest tidak valid");
    const image = raw["image"];
    if (!isRecord(image)) fail("image manifest tidak valid");
    const imageKeys = new Set(["reference", "imageId", "verifiedFiles"]);
    for (const key of Object.keys(image)) {
      if (!imageKeys.has(key)) fail(`image manifest memuat field tidak dikenal: ${key}`);
    }
    const reference = requireString(image["reference"], "image.reference");
    if (!IMAGE_REFERENCE_PATTERN.test(reference)) fail("Referensi image AI host tidak valid");
    const imageId = requireString(image["imageId"], "image.imageId");
    if (!IMAGE_ID_PATTERN.test(imageId)) fail("imageId AI host tidak valid");
    const compatibility = raw["compatibility"];
    if (!isRecord(compatibility)) fail("compatibility manifest tidak valid");
    const compatibilityKeys = new Set(["profileKey", "profile"]);
    for (const key of Object.keys(compatibility)) {
      if (!compatibilityKeys.has(key)) fail(`compatibility memuat field tidak dikenal: ${key}`);
    }
    const profileKey = requireSha256(compatibility["profileKey"], "profileKey");
    const profile = parseStoredAiHostProfile(compatibility["profile"]);
    if (stableDigest(profile) !== profileKey) fail("profileKey manifest tidak cocok dengan profil");
    const expectedFiles = expectedImageFiles(profile);
    const rawFiles = image["verifiedFiles"];
    if (!isUnknownArray(rawFiles) || rawFiles.length !== expectedFiles.length) {
      fail("Daftar berkas terverifikasi image AI host tidak lengkap");
    }
    const verifiedFiles: AiHostManifestFile[] = rawFiles.map((entry) => {
      if (!isRecord(entry)) fail("Entri berkas terverifikasi image AI host tidak valid");
      return {
        containerPath: requireString(entry["containerPath"], "verifiedFiles.containerPath"),
        sourcePath: normalizeRelativePath(
          requireString(entry["sourcePath"], "verifiedFiles.sourcePath"),
        ),
        sha256: requireSha256(entry["sha256"], "verifiedFiles.sha256"),
      };
    });
    if (stableDigest(verifiedFiles) !== stableDigest(expectedFiles)) {
      fail("Berkas terverifikasi image AI host tidak cocok dengan profil");
    }
    return {
      ok: true,
      errors: [],
      manifest: {
        schemaVersion: 1,
        kind: AI_HOST_MANIFEST_KIND,
        installationId,
        generatedAt,
        image: { reference, imageId, verifiedFiles },
        compatibility: { profileKey, profile },
      },
    };
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    return { ok: false, errors };
  }
}

function toArgv(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return [];
  if (typeof value === "string") return [value];
  if (!isUnknownArray(value) || !value.every((item) => typeof item === "string")) {
    fail(`${label} tidak valid`);
  }
  return [...value];
}

function serviceEnvironment(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  const result: Record<string, string> = {};
  if (isUnknownArray(value)) {
    for (const entry of value) {
      if (typeof entry !== "string" || !entry.includes("=")) {
        fail("environment layanan AI wajib berformat KEY=value");
      }
      const index = entry.indexOf("=");
      result[entry.slice(0, index)] = entry.slice(index + 1);
    }
    return result;
  }
  if (!isRecord(value)) fail("environment layanan AI tidak valid");
  for (const [key, raw] of Object.entries(value)) {
    if (raw === null || raw === undefined) continue;
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") {
      fail(`Nilai environment layanan AI tidak valid: ${key}`);
    }
    result[key] = String(raw);
  }
  return result;
}

function expectedServiceContract(
  profile: AiHostProfile,
  serviceKey: AiHostServiceKey,
): {
  argv: string[];
  environment: Record<string, string>;
  modelTarget: string;
  modelRevision: string;
} {
  const service = profile.config.services[serviceKey];
  const argv = [
    ...toArgv(service["entrypoint"], "entrypoint layanan AI"),
    ...toArgv(service["command"], "command layanan AI"),
  ];
  const environment = serviceEnvironment(service["environment"]);
  const modelRevision =
    serviceKey === "mineru" ? profile.models.mineru.revision : profile.models.reranker.revision;
  return {
    argv,
    environment,
    modelTarget: AI_HOST_SERVICES[serviceKey].modelTarget,
    modelRevision,
  };
}

function inspectContainerErrors(
  container: unknown,
  manifest: AiHostManifest,
  serviceKey: AiHostServiceKey,
): string[] {
  const errors: string[] = [];
  const service = AI_HOST_SERVICES[serviceKey];
  if (!isRecord(container)) return [`Container ${service.containerName} tidak ditemukan`];
  const state = container["State"];
  if (!isRecord(state) || state["Running"] !== true) {
    errors.push(`Container ${service.containerName} tidak berjalan`);
  }
  if (container["Image"] !== manifest.image.imageId) {
    errors.push(`Image container ${service.containerName} tidak cocok dengan manifest`);
  }
  const config = container["Config"];
  if (!isRecord(config))
    return [...errors, `Config container ${service.containerName} tidak valid`];
  if (config["Image"] !== manifest.image.reference) {
    errors.push(`Referensi image container ${service.containerName} tidak cocok dengan manifest`);
  }
  const labels = config["Labels"];
  if (!isRecord(labels)) {
    errors.push(`Label container ${service.containerName} tidak tersedia`);
  } else {
    const expectedLabels: Record<string, string> = {
      "gemastik.repository": AI_HOST_REPOSITORY,
      "gemastik.installationId": manifest.installationId,
      "gemastik.ownership": "project-exclusive",
      "gemastik.consumers": "both",
      "gemastik.role": service.role,
    };
    for (const [key, expected] of Object.entries(expectedLabels)) {
      if (labels[key] !== expected) {
        errors.push(`Label ${key} container ${service.containerName} tidak cocok`);
      }
    }
  }
  const contract = expectedServiceContract(manifest.compatibility.profile, serviceKey);
  const observedArgv = [
    ...toArgv(config["Entrypoint"], "entrypoint container"),
    ...toArgv(config["Cmd"], "command container"),
  ];
  if (stableDigest(observedArgv) !== stableDigest(contract.argv)) {
    errors.push(`Argumen layanan ${serviceKey} tidak cocok dengan konfigurasi kandidat`);
  }
  const rawEnv = config["Env"];
  const observedEnv: Record<string, string> = {};
  if (isUnknownArray(rawEnv)) {
    for (const entry of rawEnv) {
      if (typeof entry !== "string") continue;
      const index = entry.indexOf("=");
      if (index <= 0) continue;
      observedEnv[entry.slice(0, index)] = entry.slice(index + 1);
    }
  }
  for (const [key, expected] of Object.entries(contract.environment)) {
    if (observedEnv[key] !== expected) {
      errors.push(
        `Environment ${key} layanan ${serviceKey} tidak cocok dengan konfigurasi kandidat`,
      );
    }
  }
  const mounts = container["Mounts"];
  const modelMount = isUnknownArray(mounts)
    ? mounts.find(
        (entry) =>
          isRecord(entry) &&
          entry["Destination"] === contract.modelTarget &&
          typeof entry["Source"] === "string",
      )
    : undefined;
  if (!isRecord(modelMount)) {
    errors.push(`Mount model layanan ${serviceKey} tidak ditemukan`);
  } else {
    const source = typeof modelMount["Source"] === "string" ? modelMount["Source"] : "";
    const normalizedSource = source.replace(/\\/g, "/");
    if (!normalizedSource.startsWith("/") || normalizedSource.includes("/../")) {
      errors.push(`Path mount model layanan ${serviceKey} tidak aman`);
    }
    if (!normalizedSource.includes(`/snapshots/${contract.modelRevision}`)) {
      errors.push(`Revisi model layanan ${serviceKey} pada mount tidak cocok dengan manifest`);
    }
    if (modelMount["RW"] !== false) {
      errors.push(`Mount model layanan ${serviceKey} wajib read-only`);
    }
  }
  return errors;
}

export function verifyAiHostObservation(
  manifest: AiHostManifest,
  observation: AiHostDockerObservation,
): { ok: boolean; errors: string[] } {
  try {
    const errors: string[] = [];
    const byReference = observation.imageByReference;
    const byId = observation.imageById;
    if (!isRecord(byReference) || byReference["Id"] !== manifest.image.imageId) {
      errors.push("Identitas image referensi tidak cocok dengan manifest");
    }
    if (!isRecord(byId) || byId["Id"] !== manifest.image.imageId) {
      errors.push("Identitas digest image tidak cocok dengan manifest");
    }
    for (const serviceKey of ["mineru", "reranker"] as const) {
      errors.push(
        ...inspectContainerErrors(observation.containers[serviceKey], manifest, serviceKey),
      );
    }
    return { ok: errors.length === 0, errors };
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Struktur hasil inspeksi Docker AI host tidak valid: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ],
    };
  }
}

function dockerFailure(result: ReturnType<CommandRunner["run"]>): string {
  const detail = `${result.stderr}\n${result.stdout}`.trim().slice(-1200);
  return `${detail || "tanpa keluaran"}${result.error ? ` (${result.error})` : ""}`;
}

function runDockerJson(runner: CommandRunner, args: string[], label: string): unknown {
  const result = runner.run("docker", args, { timeoutMs: 60_000 });
  if (result.error || result.status !== 0) {
    fail(`${label} gagal: ${dockerFailure(result)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout) as unknown;
  } catch {
    fail(`Keluaran ${label} bukan JSON valid`);
  }
  if (!isUnknownArray(parsed) || parsed.length === 0) {
    fail(`Keluaran ${label} tidak memuat objek`);
  }
  return parsed[0];
}

export function inspectAiHostDocker(input: {
  runner?: CommandRunner | undefined;
  imageReference: string;
  imageId?: string | undefined;
}): AiHostDockerObservation {
  const runner = input.runner ?? defaultCommandRunner;
  const imageByReference = runDockerJson(
    runner,
    ["image", "inspect", input.imageReference],
    "inspeksi image referensi AI host",
  );
  const resolvedImageId =
    input.imageId ??
    (isRecord(imageByReference) && typeof imageByReference["Id"] === "string"
      ? imageByReference["Id"]
      : "");
  if (!IMAGE_ID_PATTERN.test(resolvedImageId)) {
    fail("ID image AI host dari Docker tidak valid");
  }
  const imageById = runDockerJson(
    runner,
    ["image", "inspect", resolvedImageId],
    "inspeksi digest image AI host",
  );
  return {
    containers: {
      mineru: runDockerJson(
        runner,
        ["inspect", "--type", "container", AI_HOST_SERVICES.mineru.containerName],
        "inspeksi container MinerU host",
      ),
      reranker: runDockerJson(
        runner,
        ["inspect", "--type", "container", AI_HOST_SERVICES.reranker.containerName],
        "inspeksi container reranker host",
      ),
    },
    imageByReference,
    imageById,
  };
}

function defaultObserveImageFileHashes(input: {
  runner: CommandRunner;
  imageId: string;
  paths: readonly string[];
}): Record<string, string> {
  const result = input.runner.run(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--entrypoint",
      "python3",
      input.imageId,
      "-c",
      IMAGE_HASH_SCRIPT,
      ...input.paths,
    ],
    { timeoutMs: 120_000 },
  );
  if (result.error || result.status !== 0) {
    fail(`Verifikasi berkas di image AI host gagal: ${dockerFailure(result)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.trim()) as unknown;
  } catch {
    fail("Hasil verifikasi berkas image AI host bukan JSON valid");
  }
  if (!isRecord(parsed)) fail("Hasil verifikasi berkas image AI host tidak valid");
  const hashes: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
      fail(`Hash berkas image AI host tidak valid: ${key}`);
    }
    hashes[key] = value;
  }
  return hashes;
}

export function generateAiHostManifest(input: {
  sourceRoot: string;
  installationId: string;
  imageReference: string;
  runner?: CommandRunner | undefined;
  observation?: AiHostDockerObservation | undefined;
  imageFileHashes?: Record<string, string> | undefined;
  observeImageFiles?: ImageFileHashObserver | undefined;
  now?: (() => Date) | undefined;
}): AiHostManifest {
  if (!INSTALLATION_ID_PATTERN.test(input.installationId)) {
    fail("ID instalasi manifest AI host tidak valid");
  }
  if (!IMAGE_REFERENCE_PATTERN.test(input.imageReference)) {
    fail("Referensi image manifest AI host tidak valid");
  }
  const runner = input.runner ?? defaultCommandRunner;
  const profile = computeAiHostProfile(input.sourceRoot);
  const observation =
    input.observation ??
    inspectAiHostDocker({
      runner,
      imageReference: input.imageReference,
    });
  if (
    !isRecord(observation.imageByReference) ||
    typeof observation.imageByReference["Id"] !== "string" ||
    !IMAGE_ID_PATTERN.test(observation.imageByReference["Id"])
  ) {
    fail("Identitas image referensi host tidak valid");
  }
  const imageId = observation.imageByReference["Id"];
  const expectedFiles = expectedImageFiles(profile);
  const manifest: AiHostManifest = {
    schemaVersion: 1,
    kind: AI_HOST_MANIFEST_KIND,
    installationId: input.installationId,
    generatedAt: (input.now ?? (() => new Date()))().toISOString(),
    image: {
      reference: input.imageReference,
      imageId,
      verifiedFiles: expectedFiles,
    },
    compatibility: {
      profileKey: aiHostProfileKey(profile),
      profile,
    },
  };
  const observationResult = verifyAiHostObservation(manifest, observation);
  if (!observationResult.ok) {
    fail(
      `Layanan AI host tidak cocok dengan profil kandidat: ${observationResult.errors.join("; ")}`,
    );
  }
  const hashes =
    input.imageFileHashes ??
    (input.observeImageFiles ?? defaultObserveImageFileHashes)({
      runner,
      imageId,
      paths: expectedFiles.map((entry) => entry.containerPath),
    });
  for (const file of expectedFiles) {
    if (hashes[file.containerPath] !== file.sha256) {
      fail(`Isi berkas image AI host tidak cocok dengan profil: ${file.containerPath}`);
    }
  }
  const validated = validateAiHostManifest(manifest);
  if (!validated.ok || !validated.manifest) {
    fail(`Manifest AI host tidak valid: ${validated.errors.join("; ")}`);
  }
  return validated.manifest;
}

export function loadVerifiedAiHostManifest(input: {
  manifestPath: string;
  runner?: CommandRunner | undefined;
  observation?: AiHostDockerObservation | undefined;
}): VerifiedAiHostManifestResult {
  if (!path.isAbsolute(input.manifestPath) || /[\0\r\n]/.test(input.manifestPath)) {
    return { ok: false, errors: ["Path manifest AI host wajib absolut dan aman"] };
  }
  if (!existsSync(input.manifestPath)) {
    return { ok: false, errors: [`Manifest AI host tidak ditemukan: ${input.manifestPath}`] };
  }
  let raw: unknown;
  try {
    raw = readJsonFile(input.manifestPath);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Manifest AI host tidak dapat dibaca: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  const shape = validateAiHostManifest(raw);
  if (!shape.ok || !shape.manifest) return { ok: false, errors: shape.errors };
  const manifest = shape.manifest;
  let observation = input.observation;
  if (observation === undefined) {
    try {
      observation = inspectAiHostDocker({
        runner: input.runner,
        imageReference: manifest.image.reference,
        imageId: manifest.image.imageId,
      });
    } catch (error) {
      return {
        ok: false,
        errors: [
          `Verifikasi identitas layanan AI host gagal: ${error instanceof Error ? error.message : String(error)}`,
        ],
      };
    }
  }
  const verified = verifyAiHostObservation(manifest, observation);
  if (!verified.ok) return { ok: false, errors: verified.errors };
  return { ok: true, errors: [], manifest, profileKey: manifest.compatibility.profileKey };
}

export function resolvePreviewHostAiReuse(input: {
  manifestPath: string;
  sourceRoot: string;
  runner?: CommandRunner | undefined;
  observation?: AiHostDockerObservation | undefined;
}): PreviewHostAiReuseDecision {
  const verified = loadVerifiedAiHostManifest({
    manifestPath: input.manifestPath,
    ...(input.runner ? { runner: input.runner } : {}),
    ...(input.observation ? { observation: input.observation } : {}),
  });
  if (!verified.ok || !verified.manifest) {
    return {
      ok: false,
      reason: `Pemakaian layanan AI host ditolak: ${verified.errors.join("; ")}`,
    };
  }
  let candidateProfile: AiHostProfile;
  try {
    candidateProfile = computeAiHostProfile(input.sourceRoot);
  } catch (error) {
    return {
      ok: false,
      reason: `Profil AI kandidat tidak dapat diverifikasi: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const candidateKey = aiHostProfileKey(candidateProfile);
  const hostKey = verified.manifest.compatibility.profileKey;
  if (candidateKey !== hostKey) {
    return {
      ok: false,
      mode: "isolated-candidate",
      reason:
        "Kandidat AI (image, skrip, konfigurasi, atau model) berbeda dari manifest layanan AI host; " +
        "pemakaian layanan host ditolak dan runtime GPU kandidat terisolasi wajib disiapkan " +
        "melalui siklus hidup supervisor",
      profileKey: candidateKey,
      hostProfileKey: hostKey,
    };
  }
  return {
    ok: true,
    mode: "host",
    profileKey: candidateKey,
    hostProfileKey: hostKey,
    manifestGeneratedAt: verified.manifest.generatedAt,
  };
}

export function resolvePreviewHostAiFromArchive(input: {
  manifestPath: string;
  archivePath: string;
  workspaceDir: string;
  runner?: CommandRunner | undefined;
  observation?: AiHostDockerObservation | undefined;
}): PreviewHostAiReuseDecision {
  if (!path.isAbsolute(input.archivePath) || !path.isAbsolute(input.workspaceDir)) {
    return { ok: false, reason: "Path arsip atau ruang profil AI kandidat tidak valid" };
  }
  const sourceRoot = path.join(input.workspaceDir, "source");
  try {
    extractPreviewSourceArchive(input.archivePath, sourceRoot, {
      includePaths: AI_HOST_PROFILE_SOURCE_FILES,
    });
    return resolvePreviewHostAiReuse({
      manifestPath: input.manifestPath,
      sourceRoot,
      ...(input.runner ? { runner: input.runner } : {}),
      ...(input.observation ? { observation: input.observation } : {}),
    });
  } catch (error) {
    return {
      ok: false,
      reason: `Profil AI kandidat dari arsip source gagal dibaca: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    rmSync(sourceRoot, { recursive: true, force: true });
  }
}

export function writeAiHostManifest(file: string, manifest: AiHostManifest): void {
  if (!path.isAbsolute(file) || /[\0\r\n]/.test(file)) {
    fail("Path keluaran manifest AI host wajib absolut");
  }
  atomicWriteJson(file, manifest, 0o600);
}

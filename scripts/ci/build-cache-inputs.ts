import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  isRecord,
  normalizeRelativePath,
  sha256File,
  sha256Text,
  stableDigest,
} from "../ephemeral-staging/util.ts";
import { resolveBaseImageReference } from "./trivy-policy.ts";

const SCHEMA_VERSION = 1;
const EXCLUDED_ARG_KEYS = new Set(["AI_PLANE_RELEASE_SHA"]);

export interface BuildCacheInputs {
  schemaVersion: 1;
  dockerfile: string;
  dockerfileSha256: string;
  target: string;
  platform: string;
  baseImage: string;
  builderVersion: string;
  args: Record<string, string>;
  lockFiles: Array<{ path: string; sha256: string }>;
  modelLockSha256: string | null;
}

export interface ResolvedBuildCacheInputs extends BuildCacheInputs {
  key: string;
}

export interface ResolveBuildCacheInputsOptions {
  root?: string | undefined;
  dockerfile: string;
  target?: string | undefined;
  platform: string;
  args?: Record<string, unknown> | undefined;
  builderVersion?: string | undefined;
}

function canonicalArgs(args: Record<string, unknown> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!args) return result;
  for (const key of Object.keys(args).sort()) {
    if (EXCLUDED_ARG_KEYS.has(key)) continue;
    const value = args[key];
    if (typeof value === "string") {
      result[key] = value;
    } else if (
      typeof value === "number" ||
      typeof value === "boolean" ||
      typeof value === "bigint"
    ) {
      result[key] = String(value);
    }
  }
  return result;
}

function validateVllmPin(options: {
  root: string;
  dockerfileSource: string;
  baseImage: string;
}): string | null {
  const mentionsVllm =
    /(?:^|\n)\s*FROM\s+vllm\/vllm-openai:/i.test(options.dockerfileSource) ||
    /vllm\/vllm-openai/i.test(options.baseImage);
  if (!mentionsVllm) return null;
  const modelLockPath = path.join(options.root, "systems", "ai-plane", "models.lock.json");
  if (!existsSync(modelLockPath)) return null;
  const modelLockSha256 = sha256File(modelLockPath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(modelLockPath, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("models.lock.json AI Plane tidak dapat dibaca");
  }
  if (!isRecord(parsed) || !isRecord(parsed["dockerImages"])) {
    throw new Error("models.lock.json AI Plane tidak memuat dockerImages");
  }
  const dockerImages = parsed["dockerImages"];
  const baseName = options.baseImage.slice(0, options.baseImage.lastIndexOf("@"));
  const expectedDigest = dockerImages[baseName];
  if (typeof expectedDigest !== "string") {
    throw new Error(`Base image vLLM tidak tercatat di models.lock.json: ${baseName}`);
  }
  const actualDigest = options.baseImage.slice(options.baseImage.lastIndexOf("@") + 1);
  if (actualDigest !== expectedDigest) {
    throw new Error("Digest base vLLM tidak cocok dengan models.lock.json");
  }
  return modelLockSha256;
}

export function resolveBuildCacheInputs(
  options: ResolveBuildCacheInputsOptions,
): ResolvedBuildCacheInputs {
  const root = path.resolve(options.root ?? process.cwd());
  const dockerfileRelative = normalizeRelativePath(options.dockerfile);
  const dockerfilePath = path.resolve(root, dockerfileRelative);
  if (!existsSync(dockerfilePath)) {
    throw new Error(`Dockerfile cache build tidak ditemukan: ${dockerfileRelative}`);
  }
  const dockerfileSource = readFileSync(dockerfilePath, "utf8");
  const targetValue = (options.target ?? "").trim().toLowerCase();
  const target = targetValue === "" || targetValue === "final" ? "final" : targetValue;
  const baseImage = resolveBaseImageReference(dockerfileSource, target === "final" ? "" : target);
  const builderVersion =
    typeof options.builderVersion === "string" && options.builderVersion.trim().length > 0
      ? options.builderVersion.trim()
      : "buildkit-local-v1";
  const modelLockSha256 = validateVllmPin({
    root,
    dockerfileSource,
    baseImage,
  });
  const lockCandidates: string[] = [];
  const dockerfileDir = path.dirname(path.join(root, dockerfileRelative));
  const localRequirements = path.join(dockerfileDir, "requirements.lock");
  if (existsSync(localRequirements)) {
    lockCandidates.push(path.relative(root, localRequirements).replace(/\\/g, "/"));
  }
  const rootPackageLock = path.join(root, "package-lock.json");
  if (existsSync(rootPackageLock)) {
    lockCandidates.push("package-lock.json");
  }
  const lockFiles = [...new Set(lockCandidates)].sort().map((lockPath) => ({
    path: normalizeRelativePath(lockPath),
    sha256: sha256File(path.join(root, lockPath)),
  }));
  const inputs: BuildCacheInputs = {
    schemaVersion: SCHEMA_VERSION,
    dockerfile: dockerfileRelative,
    dockerfileSha256: sha256Text(dockerfileSource),
    target,
    platform: options.platform,
    baseImage,
    builderVersion,
    args: canonicalArgs(options.args),
    lockFiles,
    modelLockSha256,
  };
  return {
    ...inputs,
    key: buildCacheKey(inputs),
  };
}

export function buildCacheKey(inputs: BuildCacheInputs): string {
  return stableDigest(inputs);
}

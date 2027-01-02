import path from "node:path";
import type { InstallationAsset, InstallationInventory } from "./installation-inventory.ts";
import { isRecord, normalizeCacheRootPath, pathInside } from "./util.ts";

export const CACHE_ROOT_CONFIG_FILES = [
  "preview-launcher.json",
  "preview-supervisor.json",
  "broker.json",
] as const;
export const CACHE_ROOT_SERVICE_ENV_FILE = "ai-plane-host.env";

export function cacheRootFromExistingConfig(file: string, value: unknown): string | undefined {
  if (!isRecord(value)) {
    throw new Error(`Konfigurasi ${path.basename(file)} tidak valid`);
  }
  const rawValues: unknown[] = [];
  if (Object.hasOwn(value, "cacheRoot")) rawValues.push(value["cacheRoot"]);
  if (Object.hasOwn(value, "buildCacheRoot")) rawValues.push(value["buildCacheRoot"]);
  const normalized = new Set<string>();
  for (const raw of rawValues) {
    if (raw === undefined) continue;
    if (raw === null) {
      throw new Error(`cacheRoot pada ${path.basename(file)} tidak valid`);
    }
    normalized.add(normalizeCacheRootPath(raw, `cacheRoot ${path.basename(file)}`));
  }
  if (normalized.size > 1) {
    throw new Error(`cacheRoot dan buildCacheRoot pada ${path.basename(file)} bertentangan`);
  }
  return [...normalized][0];
}

export function updateConfigCacheRoot(
  file: string,
  value: unknown,
  targetRoot: string,
): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`Konfigurasi ${path.basename(file)} tidak valid`);
  }
  const normalizedTarget = normalizeCacheRootPath(targetRoot, "targetRoot");
  const next: Record<string, unknown> = { ...value };
  let updated = false;
  for (const key of ["cacheRoot", "buildCacheRoot"] as const) {
    if (!Object.hasOwn(next, key)) continue;
    const current = next[key];
    if (current === undefined) continue;
    if (current === null) {
      throw new Error(`cacheRoot pada ${path.basename(file)} tidak valid`);
    }
    normalizeCacheRootPath(current, `cacheRoot ${path.basename(file)}`);
    next[key] = normalizedTarget;
    updated = true;
  }
  if (!updated) {
    if (!["preview-launcher.json", "preview-supervisor.json"].includes(path.basename(file))) {
      throw new Error(`cacheRoot pada ${path.basename(file)} belum ditetapkan`);
    }
    next["cacheRoot"] = normalizedTarget;
  }
  return next;
}

function parseEnvValue(raw: string, label: string): string {
  const value = raw.trim();
  if (value.length === 0) throw new Error(`GEMASTIK_CACHE_ROOT pada ${label} kosong`);
  if (value.startsWith('"')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error(`GEMASTIK_CACHE_ROOT pada ${label} tidak valid`);
    }
    if (typeof parsed !== "string") {
      throw new Error(`GEMASTIK_CACHE_ROOT pada ${label} tidak valid`);
    }
    return parsed;
  }
  if (value.startsWith("'")) {
    if (value.length < 2 || !value.endsWith("'")) {
      throw new Error(`GEMASTIK_CACHE_ROOT pada ${label} tidak valid`);
    }
    return value.slice(1, -1);
  }
  return value.split(/\s+#/, 1)[0]?.trim() ?? "";
}

function isCacheRootEnvLine(line: string): boolean {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("#")) return false;
  return /^GEMASTIK_CACHE_ROOT\s*=/.test(trimmed);
}

export function serviceCacheRootFromEnv(
  content: string,
  label = CACHE_ROOT_SERVICE_ENV_FILE,
): string | undefined {
  const matches = content.split(/\r?\n/).filter(isCacheRootEnvLine);
  if (matches.length === 0) return undefined;
  if (matches.length > 1) {
    throw new Error(`GEMASTIK_CACHE_ROOT ganda pada ${label}`);
  }
  const line = matches[0] ?? "";
  const separator = line.indexOf("=");
  if (separator < 0) throw new Error(`GEMASTIK_CACHE_ROOT pada ${label} tidak valid`);
  return normalizeCacheRootPath(
    parseEnvValue(line.slice(separator + 1), label),
    `GEMASTIK_CACHE_ROOT ${label}`,
  );
}

export function replaceServiceCacheRoot(
  content: string,
  targetRoot: string,
  label = CACHE_ROOT_SERVICE_ENV_FILE,
): string {
  const normalizedTarget = normalizeCacheRootPath(targetRoot, "targetRoot");
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  let count = 0;
  const lines = content.split(/\r?\n/).map((line) => {
    if (!isCacheRootEnvLine(line)) return line;
    count += 1;
    return `GEMASTIK_CACHE_ROOT=${JSON.stringify(normalizedTarget)}`;
  });
  if (count > 1) throw new Error(`GEMASTIK_CACHE_ROOT ganda pada ${label}`);
  if (count === 0) {
    if (lines.at(-1) === "") lines.pop();
    lines.push(`GEMASTIK_CACHE_ROOT=${JSON.stringify(normalizedTarget)}`, "");
  }
  return lines.join(newline);
}

export function isCacheRootInventoryAsset(asset: InstallationAsset): boolean {
  return (
    asset.scope === "server" &&
    asset.ownership === "project-exclusive" &&
    (asset.kind === "cache-root" || (asset.kind === "directory" && asset.name === "cache"))
  );
}

function isInsideOrEqual(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  return resolvedCandidate === resolvedRoot || pathInside(resolvedRoot, resolvedCandidate);
}

function remapLocation(location: string, sourceRoot: string, targetRoot: string): string | null {
  const resolvedLocation = path.resolve(location);
  const resolvedSource = path.resolve(sourceRoot);
  if (!isInsideOrEqual(resolvedSource, resolvedLocation)) return null;
  const relative = path.relative(resolvedSource, resolvedLocation);
  return relative.length === 0 ? targetRoot : path.join(targetRoot, relative);
}

export function remapInventoryCacheRoot(input: {
  inventory: InstallationInventory;
  sourceRoot: string;
  targetRoot: string;
  now: string;
}): InstallationInventory {
  const sourceRoot = normalizeCacheRootPath(input.sourceRoot, "sourceRoot");
  const targetRoot = normalizeCacheRootPath(input.targetRoot, "targetRoot");
  if (sourceRoot === targetRoot) throw new Error("sourceRoot dan targetRoot wajib berbeda");
  let cacheRootAssets = 0;
  const assets = input.inventory.assets.map((asset): InstallationAsset => {
    if (isCacheRootInventoryAsset(asset)) {
      const location = normalizeCacheRootPath(asset.location, `cacheRoot inventaris ${asset.name}`);
      if (location !== sourceRoot) {
        throw new Error(
          `cacheRoot inventaris (${location}) tidak cocok dengan sourceRoot (${sourceRoot})`,
        );
      }
      cacheRootAssets += 1;
    }
    if (asset.scope !== "server" || asset.ownership !== "project-exclusive") return asset;
    const location = normalizeCacheRootPath(asset.location, `lokasi aset ${asset.name}`);
    const mapped = remapLocation(location, sourceRoot, targetRoot);
    if (mapped === null) return asset;
    const id = asset.id.includes(sourceRoot)
      ? asset.id.split(sourceRoot).join(targetRoot)
      : asset.id;
    return {
      ...asset,
      id,
      location: mapped,
      updatedAt: input.now,
      lastVerifiedAt: input.now,
    };
  });
  if (cacheRootAssets === 0) {
    throw new Error("Inventaris instalasi tidak mencatat root cache aktif");
  }
  return {
    ...input.inventory,
    updatedAt: input.now,
    assets,
  };
}

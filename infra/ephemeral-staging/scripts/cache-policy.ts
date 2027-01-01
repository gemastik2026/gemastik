import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  fail,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  readJsonFile,
  requireArray,
  requireNonNegativeInteger,
  requirePositiveNumber,
  requireString,
} from "./lib/contracts.ts";

export const GIB = 1024 * 1024 * 1024;
const defaultConfigFile = fileURLToPath(new URL("../config/cache-policy.json", import.meta.url));

interface CacheConfig {
  totalQuotaGiB: number;
  classes: Record<string, number>;
  evictionStartRatio: number;
  ociPrivateQuotaGiB?: number;
  minimumFreeModelDiskGiB: number;
  minimumFreeSystemDiskGiB: number;
}

interface CacheEntry {
  key: string;
  className: string;
  sizeBytes: number;
  lastUsedAt: number;
  protected: boolean;
}

interface PlanCacheEvictionOptions {
  config: unknown;
  entries: unknown;
  protectedRefs?: unknown;
  capacity: unknown;
}

interface CacheEvictionPlan {
  allowed: boolean;
  reasons: string[];
  evictions: string[];
  evictedBytes: number;
  usageBeforeBytes: number;
  usageAfterBytes: number;
  usageByClassBefore: Record<string, number>;
  usageByClassAfter: Record<string, number>;
  quotaTotalBytes: number;
  evictionThresholdBytes: number;
  modelFreeAfterBytes: number;
  systemFreeAfterBytes: number | null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function validateCacheConfig(configInput: unknown): CacheConfig {
  const config = isRecord(configInput) ? configInput : fail("Konfigurasi cache tidak valid");
  const totalQuotaGiB = requirePositiveNumber(config["totalQuotaGiB"], "totalQuotaGiB");
  const ratio = requirePositiveNumber(config["evictionStartRatio"], "evictionStartRatio");
  if (ratio <= 0 || ratio > 1) fail("evictionStartRatio harus di antara 0 dan 1");
  const classesRaw = isRecord(config["classes"])
    ? config["classes"]
    : fail("classes wajib berupa objek");
  const classEntries: Array<[string, number]> = [];
  let classTotal = 0;
  for (const [name, value] of Object.entries(classesRaw)) {
    if (!/^[a-z][a-z0-9_-]*$/.test(name)) fail(`Nama kelas cache tidak valid: ${name}`);
    const quotaGiB = requirePositiveNumber(value, `classes.${name}`);
    classEntries.push([name, quotaGiB]);
    classTotal += quotaGiB;
  }
  if (classEntries.length === 0) fail("Kelas cache wajib diisi");
  if (Math.abs(classTotal - totalQuotaGiB) > 1e-9) {
    fail("Jumlah kuota kelas harus sama dengan totalQuotaGiB");
  }
  const classes: Record<string, number> = Object.fromEntries(classEntries);
  const ociPrivateQuotaRaw = config["ociPrivateQuotaGiB"];
  const ociPrivateQuotaGiB =
    ociPrivateQuotaRaw === undefined
      ? undefined
      : requirePositiveNumber(ociPrivateQuotaRaw, "ociPrivateQuotaGiB");
  const minimumFreeModelDiskGiB = requireNonNegativeInteger(
    config["minimumFreeModelDiskGiB"],
    "minimumFreeModelDiskGiB",
  );
  const minimumFreeSystemDiskGiB = requireNonNegativeInteger(
    config["minimumFreeSystemDiskGiB"] ?? 0,
    "minimumFreeSystemDiskGiB",
  );
  return {
    totalQuotaGiB,
    classes,
    evictionStartRatio: ratio,
    ...(ociPrivateQuotaGiB !== undefined ? { ociPrivateQuotaGiB } : {}),
    minimumFreeModelDiskGiB,
    minimumFreeSystemDiskGiB,
  };
}

function parseLastUsed(value: unknown, label: string): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return fail(`${label} tidak valid`);
}

export function planCacheEviction({
  config: configInput,
  entries: entriesInput,
  protectedRefs = [],
  capacity,
}: PlanCacheEvictionOptions): CacheEvictionPlan {
  const config = validateCacheConfig(configInput);
  const entriesRaw = requireArray(entriesInput, "entries");
  const protectedSet = new Set(
    requireArray(protectedRefs, "protectedRefs").map((entry) =>
      requireString(entry, "protectedRef"),
    ),
  );
  const totalQuotaBytes = Math.round(config.totalQuotaGiB * GIB);
  const classQuotas = new Map<string, number>();
  for (const [name, value] of Object.entries(config.classes)) {
    classQuotas.set(name, Math.round(value * GIB));
  }
  const seen = new Set<string>();
  const entries: CacheEntry[] = entriesRaw.map((entry, index) => {
    if (!isRecord(entry)) fail(`Entri cache #${String(index)} tidak valid`);
    const key = requireString(entry["key"], "entry.key");
    if (seen.has(key)) fail(`Kunci cache duplikat: ${key}`);
    seen.add(key);
    const className = requireString(entry["class"], `entry.${key}.class`);
    if (!classQuotas.has(className)) fail(`Kelas cache tidak dikenal: ${className}`);
    const sizeBytes = requireNonNegativeInteger(entry["sizeBytes"], `entry.${key}.sizeBytes`);
    const lastUsedAt = parseLastUsed(entry["lastUsedAt"], `entry.${key}.lastUsedAt`);
    const refs = isUnknownArray(entry["protectedBy"])
      ? entry["protectedBy"].map((value) => requireString(value, "protectedBy"))
      : [];
    const protectedEntry =
      entry["protected"] === true ||
      refs.some((ref) => protectedSet.has(ref)) ||
      (entry["activeRun"] !== undefined && entry["activeRun"] !== false);
    return { key, className, sizeBytes, lastUsedAt, protected: protectedEntry };
  });
  const usageBeforeMap = new Map<string, number>();
  for (const name of classQuotas.keys()) usageBeforeMap.set(name, 0);
  let totalBefore = 0;
  for (const entry of entries) {
    usageBeforeMap.set(
      entry.className,
      (usageBeforeMap.get(entry.className) ?? 0) + entry.sizeBytes,
    );
    totalBefore += entry.sizeBytes;
  }
  const evicted: string[] = [];
  let evictedBytes = 0;
  const remaining = new Map(entries.map((entry) => [entry.key, entry]));
  const totalBytes = (): number => {
    let sum = 0;
    for (const entry of remaining.values()) sum += entry.sizeBytes;
    return sum;
  };
  const classBytes = (className: string): number => {
    let sum = 0;
    for (const entry of remaining.values()) {
      if (entry.className === className) sum += entry.sizeBytes;
    }
    return sum;
  };
  const threshold = Math.round(totalQuotaBytes * config.evictionStartRatio);
  const needsEviction = (): boolean => {
    if (totalBytes() >= threshold) return true;
    for (const [name, quota] of classQuotas) {
      if (classBytes(name) > quota) return true;
    }
    return false;
  };
  for (;;) {
    if (!needsEviction()) break;
    let overClasses = [...classQuotas.keys()].filter(
      (name) => classBytes(name) > (classQuotas.get(name) ?? 0),
    );
    const overTotal = totalBytes() > totalQuotaBytes;
    let candidates = [...remaining.values()].filter((entry) => !entry.protected);
    if (overClasses.length > 0 && !overTotal && totalBytes() < threshold) {
      candidates = candidates.filter((entry) => overClasses.includes(entry.className));
    } else if (!overTotal && totalBytes() < threshold) {
      overClasses = [];
    }
    if (candidates.length === 0) break;
    candidates.sort((left, right) => {
      if (left.lastUsedAt !== right.lastUsedAt) return left.lastUsedAt - right.lastUsedAt;
      return left.key.localeCompare(right.key);
    });
    const victim = candidates[0];
    if (!victim) break;
    remaining.delete(victim.key);
    evicted.push(victim.key);
    evictedBytes += victim.sizeBytes;
  }
  const usageBeforeEntries: Array<[string, number]> = [];
  for (const [name, usage] of usageBeforeMap) usageBeforeEntries.push([name, usage]);
  const usageByClassBefore: Record<string, number> = Object.fromEntries(usageBeforeEntries);
  const usageAfterEntries: Array<[string, number]> = [];
  for (const name of classQuotas.keys()) usageAfterEntries.push([name, classBytes(name)]);
  const usageByClassAfter: Record<string, number> = Object.fromEntries(usageAfterEntries);
  const totalAfter = totalBytes();
  const reasons: string[] = [];
  for (const [name, quota] of classQuotas) {
    if (classBytes(name) > quota) reasons.push(`kuota-kelas-${name}-terlampaui`);
  }
  if (totalAfter > totalQuotaBytes) reasons.push("kuota-total-terlampaui");
  const capacityRecord = isRecord(capacity) ? capacity : fail("capacity wajib berupa objek");
  const modelDiskFreeBytes = requireNonNegativeInteger(
    capacityRecord["modelDiskFreeBytes"],
    "capacity.modelDiskFreeBytes",
  );
  const plannedTemporaryBytes = requireNonNegativeInteger(
    capacityRecord["plannedTemporaryBytes"] ?? 0,
    "capacity.plannedTemporaryBytes",
  );
  const modelFreeAfterBytes = modelDiskFreeBytes + evictedBytes - plannedTemporaryBytes;
  const minimumProductModelBytes = config.minimumFreeModelDiskGiB * GIB;
  if (modelFreeAfterBytes < minimumProductModelBytes) reasons.push("ruang-disk-model-tidak-cukup");
  let systemFreeAfterBytes: number | null = null;
  if (capacityRecord["systemDiskFreeBytes"] !== undefined) {
    const systemFree = requireNonNegativeInteger(
      capacityRecord["systemDiskFreeBytes"],
      "capacity.systemDiskFreeBytes",
    );
    const systemTemp = requireNonNegativeInteger(
      capacityRecord["plannedSystemTemporaryBytes"] ?? 0,
      "capacity.plannedSystemTemporaryBytes",
    );
    systemFreeAfterBytes = systemFree - systemTemp;
    if (systemFreeAfterBytes < config.minimumFreeSystemDiskGiB * GIB) {
      reasons.push("ruang-disk-sistem-tidak-cukup");
    }
  }
  return {
    allowed: reasons.length === 0,
    reasons,
    evictions: evicted,
    evictedBytes,
    usageBeforeBytes: totalBefore,
    usageAfterBytes: totalAfter,
    usageByClassBefore,
    usageByClassAfter,
    quotaTotalBytes: totalQuotaBytes,
    evictionThresholdBytes: threshold,
    modelFreeAfterBytes,
    systemFreeAfterBytes,
  };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const configFile = optionalArg(args, "config") ?? defaultConfigFile;
  const entriesFile = optionalArg(args, "entries");
  const capacityFile = optionalArg(args, "capacity");
  if (!entriesFile || !capacityFile) fail("Argumen --entries dan --capacity wajib diisi");
  const protectedRefsRaw = optionalArg(args, "protected-refs") ?? "";
  const result = planCacheEviction({
    config: readJsonFile(configFile, "konfigurasi cache"),
    entries: readJsonFile(entriesFile, "entri cache"),
    protectedRefs: protectedRefsRaw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
    capacity: readJsonFile(capacityFile, "kapasitas disk"),
  });
  const outputFile = optionalArg(args, "output");
  if (outputFile) {
    writeFileSync(resolve(outputFile), `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
  }
  jsonOutput(result);
  if (!result.allowed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error: unknown) {
    console.error(`[cache-policy] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

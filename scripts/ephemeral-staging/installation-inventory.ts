import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
} from "node:fs";
import path from "node:path";
import type { HostLayout } from "./host-layout.ts";
import { validateInstallationId } from "./host-layout.ts";
import { atomicWriteJson, isRecord, isUnknownArray, readJsonFile } from "./util.ts";

export const REPOSITORY = "gemastik2026/gemastik";
export const REPOSITORY_ID = 1279226035;
export const ACCEPTANCE_REPOSITORY = "gemastik2026/gemastik-ci-acceptance-public";
export const INVENTORY_SCHEMA_VERSION = 1;

export type InventoryOwnership = "project-exclusive" | "shared" | "out-of-scope" | "unknown";
export type InventoryConsumers = "nightly" | "preview" | "both" | "none";
export type InventoryScope = "server" | "docker" | "ai-plane" | "laptop" | "github" | "system";
export type InventoryAssetStatus = "active" | "retained" | "removed" | "unknown";

export interface InstallationAsset {
  id: string;
  kind: string;
  scope: InventoryScope;
  name: string;
  location: string;
  owner: string;
  ownership: InventoryOwnership;
  function: string;
  consumers: InventoryConsumers;
  label: string | null;
  installationId: string | null;
  sizeBytes: number | null;
  checksum: string | null;
  status: InventoryAssetStatus;
  state: string;
  verification: string;
  cleanupAction: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  lastVerifiedAt: string | null;
}

export interface InventoryHostIdentity {
  hostname: string;
  uid: number;
  user?: string | undefined;
}

export interface InstallationInventory {
  schemaVersion: 1;
  installationId: string;
  repository: typeof REPOSITORY;
  repositoryId: typeof REPOSITORY_ID;
  host: InventoryHostIdentity;
  createdAt: string;
  updatedAt: string;
  releaseSha: string;
  assets: InstallationAsset[];
}

export interface JournalEntry {
  schemaVersion: 1;
  installationId: string;
  planDigest?: string | undefined;
  actionId?: string | undefined;
  kind?: string | undefined;
  target?: string | undefined;
  phase: "intent" | "result" | "note";
  status?: "ok" | "noop" | "failed" | undefined;
  changed?: boolean | undefined;
  error?: string | undefined;
  message?: string | undefined;
  at: string;
}

const SENSITIVE_KEY_PATTERN =
  /(secret|token|private[-_]?key|password|passwd|authorization|cookie|credential|api[-_]?key)/i;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const MAX_SANITIZE_DEPTH = 64;

function checkSecrets(value: unknown, location: string, depth: number): void {
  if (depth > MAX_SANITIZE_DEPTH) throw new Error("Inventaris terlalu dalam untuk disanitasi");
  if (typeof value === "string") {
    if (PRIVATE_KEY_PATTERN.test(value)) {
      throw new Error(`Blok private key ditolak di ${location}`);
    }
    return;
  }
  if (isUnknownArray(value)) {
    value.forEach((item, index) => {
      checkSecrets(item, `${location}[${String(index)}]`, depth + 1);
    });
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      throw new Error(`Kunci rahasia ditolak: ${location}.${key}`);
    }
    checkSecrets(child, `${location}.${key}`, depth + 1);
  }
}

export function assertNoSecrets(value: unknown, location = "inventaris"): void {
  checkSecrets(value, location, 0);
}

const OWNERSHIP_VALUES: readonly InventoryOwnership[] = [
  "project-exclusive",
  "shared",
  "out-of-scope",
  "unknown",
];
const CONSUMER_VALUES: readonly InventoryConsumers[] = ["nightly", "preview", "both", "none"];
const SCOPE_VALUES: readonly InventoryScope[] = [
  "server",
  "docker",
  "ai-plane",
  "laptop",
  "github",
  "system",
];
const ASSET_STATUS_VALUES: readonly InventoryAssetStatus[] = [
  "active",
  "retained",
  "removed",
  "unknown",
];

function isOwnershipValue(value: unknown): value is InventoryOwnership {
  return typeof value === "string" && OWNERSHIP_VALUES.some((item) => item === value);
}

function isConsumersValue(value: unknown): value is InventoryConsumers {
  return typeof value === "string" && CONSUMER_VALUES.some((item) => item === value);
}

function isScopeValue(value: unknown): value is InventoryScope {
  return typeof value === "string" && SCOPE_VALUES.some((item) => item === value);
}

function isAssetStatusValue(value: unknown): value is InventoryAssetStatus {
  return typeof value === "string" && ASSET_STATUS_VALUES.some((item) => item === value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isInstallationAsset(value: unknown): value is InstallationAsset {
  if (!isRecord(value)) return false;
  const stringFields = [
    "id",
    "kind",
    "scope",
    "name",
    "location",
    "owner",
    "function",
    "state",
    "verification",
    "cleanupAction",
    "createdAt",
    "updatedAt",
  ] as const;
  for (const key of stringFields) {
    if (typeof value[key] !== "string") return false;
  }
  return (
    isScopeValue(value["scope"]) &&
    isOwnershipValue(value["ownership"]) &&
    isConsumersValue(value["consumers"]) &&
    isAssetStatusValue(value["status"]) &&
    isNullableString(value["label"]) &&
    isNullableString(value["installationId"]) &&
    (value["sizeBytes"] === null || typeof value["sizeBytes"] === "number") &&
    isNullableString(value["checksum"]) &&
    isNullableString(value["lastUsedAt"]) &&
    isNullableString(value["lastVerifiedAt"])
  );
}

function isInstallationInventory(value: unknown): value is InstallationInventory {
  if (!isRecord(value)) return false;
  if (value["schemaVersion"] !== INVENTORY_SCHEMA_VERSION) return false;
  if (typeof value["installationId"] !== "string") return false;
  if (value["repository"] !== REPOSITORY || value["repositoryId"] !== REPOSITORY_ID) return false;
  const host = value["host"];
  if (
    !isRecord(host) ||
    typeof host["hostname"] !== "string" ||
    typeof host["uid"] !== "number" ||
    (host["user"] !== undefined && typeof host["user"] !== "string")
  ) {
    return false;
  }
  if (
    typeof value["createdAt"] !== "string" ||
    typeof value["updatedAt"] !== "string" ||
    typeof value["releaseSha"] !== "string"
  ) {
    return false;
  }
  return Array.isArray(value["assets"]) && value["assets"].every(isInstallationAsset);
}

export function sanitizeInventory<T>(value: T): T {
  assertNoSecrets(value);
  return structuredClone(value);
}

export function validateInstallationInventory(value: unknown): InstallationInventory {
  if (!isRecord(value)) throw new Error("Inventaris instalasi rusak");
  if (value["schemaVersion"] !== INVENTORY_SCHEMA_VERSION) {
    throw new Error("Versi skema inventaris tidak didukung");
  }
  const installationId = value["installationId"];
  if (typeof installationId !== "string") throw new Error("ID instalasi tidak valid");
  validateInstallationId(installationId);
  if (value["repository"] !== REPOSITORY || value["repositoryId"] !== REPOSITORY_ID) {
    throw new Error("Identitas repositori inventaris tidak cocok");
  }
  const host = value["host"];
  if (!isRecord(host) || typeof host["hostname"] !== "string" || typeof host["uid"] !== "number") {
    throw new Error("Identitas host inventaris tidak valid");
  }
  if (
    typeof value["createdAt"] !== "string" ||
    typeof value["updatedAt"] !== "string" ||
    typeof value["releaseSha"] !== "string"
  ) {
    throw new Error("Metadata waktu atau SHA rilis tidak valid");
  }
  if (!isUnknownArray(value["assets"])) throw new Error("Daftar aset inventaris tidak valid");
  const cacheRoots = new Set<string>();
  for (const asset of value["assets"]) {
    if (!isRecord(asset)) throw new Error("Aset inventaris tidak valid");
    for (const key of ["id", "kind", "scope", "name", "location", "owner", "function"]) {
      const fieldValue = asset[key];
      if (typeof fieldValue !== "string" || fieldValue.length === 0) {
        throw new Error(`Field aset ${key} tidak valid`);
      }
    }
    if (!isOwnershipValue(asset["ownership"])) {
      throw new Error("Kepemilikan aset inventaris tidak valid");
    }
    if (!isConsumersValue(asset["consumers"])) {
      throw new Error("Konsumen aset inventaris tidak valid");
    }
    if (!isScopeValue(asset["scope"])) {
      throw new Error("Scope aset inventaris tidak valid");
    }
    if (
      asset["scope"] === "server" &&
      (asset["kind"] === "cache-root" ||
        (asset["kind"] === "directory" && asset["name"] === "cache"))
    ) {
      const location = asset["location"];
      if (
        typeof location !== "string" ||
        !path.isAbsolute(location) ||
        location.split(/[\\/]+/).includes("..") ||
        location === "/" ||
        /^[A-Za-z]:[\\/]?$/.test(location)
      ) {
        throw new Error("Lokasi root cache inventaris tidak aman");
      }
      cacheRoots.add(path.resolve(location));
    }
  }
  if (cacheRoots.size > 1) {
    throw new Error("Inventaris memuat lebih dari satu root cache aktif");
  }
  assertNoSecrets(value);
  if (!isInstallationInventory(value)) {
    throw new Error("Inventaris instalasi rusak");
  }
  return value;
}

export function createEmptyInventory(input: {
  installationId: string;
  host: InventoryHostIdentity;
  createdAt: string;
  releaseSha: string;
}): InstallationInventory {
  return {
    schemaVersion: 1,
    installationId: validateInstallationId(input.installationId),
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    host: input.host,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    releaseSha: input.releaseSha,
    assets: [],
  };
}

export function saveInstallationInventoryFile(
  file: string,
  inventory: InstallationInventory,
): void {
  const validated = validateInstallationInventory(sanitizeInventory(inventory));
  atomicWriteJson(file, validated, 0o600);
}

export function loadInstallationInventoryFile(file: string): InstallationInventory {
  if (!existsSync(file)) throw new Error(`Inventaris tidak ditemukan: ${file}`);
  return validateInstallationInventory(readJsonFile(file));
}

export function saveServerInventory(layout: HostLayout, inventory: InstallationInventory): void {
  saveInstallationInventoryFile(layout.installationFile, inventory);
}

export function loadServerInventory(layout: HostLayout): InstallationInventory | null {
  if (!existsSync(layout.installationFile)) return null;
  return loadInstallationInventoryFile(layout.installationFile);
}

export function saveLaptopInventoryCopy(
  layout: HostLayout,
  inventory: InstallationInventory,
): string {
  const target = layout.installationInventoryFile(inventory.installationId);
  saveInstallationInventoryFile(target, inventory);
  return target;
}

export function loadLaptopInventoryCopy(
  layout: HostLayout,
  installationId: string,
): InstallationInventory | null {
  const target = layout.installationInventoryFile(installationId);
  if (!existsSync(target)) return null;
  return loadInstallationInventoryFile(target);
}

export function appendJournalEntry(
  layout: HostLayout,
  installationId: string,
  entry: JournalEntry,
): string {
  const validatedId = validateInstallationId(installationId);
  if (entry.installationId !== validatedId) throw new Error("ID instalasi jurnal tidak cocok");
  assertNoSecrets(entry, "jurnal");
  const file = layout.journalFile(installationId);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const line =
    JSON.stringify({
      ...entry,
      schemaVersion: 1,
      installationId: validatedId,
    }) + "\n";
  const fd = openSync(file, "a", 0o600);
  try {
    appendFileSync(fd, line, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return file;
}

function isJournalEntry(value: unknown): value is JournalEntry {
  if (!isRecord(value)) return false;
  if (value["schemaVersion"] !== 1) return false;
  if (typeof value["installationId"] !== "string" || typeof value["at"] !== "string") return false;
  const phase = value["phase"];
  if (phase !== "intent" && phase !== "result" && phase !== "note") return false;
  for (const key of ["planDigest", "actionId", "kind", "target", "error", "message"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "string") return false;
  }
  const status = value["status"];
  if (status !== undefined && status !== "ok" && status !== "noop" && status !== "failed") {
    return false;
  }
  if (value["changed"] !== undefined && typeof value["changed"] !== "boolean") return false;
  return true;
}

export function readJournal(layout: HostLayout, installationId: string): JournalEntry[] {
  const file = layout.journalFile(installationId);
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, "utf8");
  const entries: JournalEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    const parsed: unknown = JSON.parse(line);
    if (!isJournalEntry(parsed)) {
      throw new Error("Baris jurnal tidak valid");
    }
    entries.push(parsed);
  }
  return entries;
}

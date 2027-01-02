import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import process from "node:process";

const LOCK_WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));
const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const DEFAULT_LOCK_STALE_MS = 10 * 60 * 1000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isAsciiAlnum(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

export function isValidHostname(
  value: string,
  options: { minLabels?: number; requireAlphaTld?: boolean } = {},
): boolean {
  if (value.length === 0 || value.length > 253) return false;
  const labels = value.split(".");
  if (labels.length < (options.minLabels ?? 2)) return false;
  for (let index = 0; index < labels.length; index += 1) {
    const label = labels[index];
    if (label === undefined || label.length === 0 || label.length > 63) return false;
    const first = label.charCodeAt(0);
    const last = label.charCodeAt(label.length - 1);
    if (!isAsciiAlnum(first) || !isAsciiAlnum(last)) return false;
    for (let offset = 0; offset < label.length; offset += 1) {
      const code = label.charCodeAt(offset);
      if (!isAsciiAlnum(code) && code !== 45) return false;
    }
    if (options.requireAlphaTld === true && index === labels.length - 1) {
      if (label.length < 2) return false;
      for (let offset = 0; offset < label.length; offset += 1) {
        const code = label.charCodeAt(offset);
        if (code < 97 || code > 122) return false;
      }
    }
  }
  return true;
}

export function sha256Text(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function sha256File(file: string): string {
  const hash = createHash("sha256");
  const fd = openSync(file, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const bytes = readSync(fd, buffer, 0, buffer.length, null);
      if (bytes <= 0) break;
      hash.update(buffer.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    return `[${items.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (!isRecord(value)) return JSON.stringify(value);
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((key) => value[key] !== undefined)
    .map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key]))
    .join(",")}}`;
}

export function stableDigest(value: unknown): string {
  return sha256Text(canonicalJson(value));
}

export function ensureDir(directory: string, mode = 0o755): void {
  mkdirSync(directory, { recursive: true, mode });
}

export function atomicWriteFile(
  file: string,
  content: string | Buffer,
  options: { mode?: number | undefined } = {},
): void {
  ensureDir(path.dirname(file));
  const temporary = `${file}.tmp-${String(process.pid)}-${randomBytes(6).toString("hex")}`;
  const fd = openSync(temporary, "w", options.mode ?? 0o644);
  try {
    writeFileSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function atomicWriteJson(file: string, value: unknown, mode = 0o600): void {
  atomicWriteFile(file, JSON.stringify(value, null, 2) + "\n", { mode });
}

export function readJsonFile(file: string): unknown {
  const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}

export function readRegularUtf8File(file: string): string {
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const nonBlock = typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0;
  const fd = openSync(file, constants.O_RDONLY | noFollow | nonBlock);
  try {
    const opened = fstatSync(fd);
    const named = noFollow === 0 ? lstatSync(file) : opened;
    if (
      !opened.isFile() ||
      !named.isFile() ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino
    ) {
      throw new Error(`Berkas reguler tanpa symlink diwajibkan: ${file}`);
    }
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function pathInside(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function safeJoin(root: string, ...parts: string[]): string {
  const candidate = path.resolve(root, ...parts);
  if (!pathInside(root, candidate)) {
    throw new Error(`Path keluar dari ruang yang diizinkan: ${path.join(...parts)}`);
  }
  return candidate;
}

export const MODEL_STORAGE_MOUNT = "/mnt/model-storage";

export function canonicalServerCacheRoot(uid: number): string {
  if (!Number.isSafeInteger(uid) || uid <= 0) {
    throw new Error("UID untuk root cache kanonis tidak valid");
  }
  return path.resolve(MODEL_STORAGE_MOUNT, `gemastik-${String(uid)}`, "cache");
}

export function normalizeCacheRootPath(value: unknown, label = "cacheRoot"): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    /[\0\r\n]/.test(value) ||
    !path.isAbsolute(value)
  ) {
    throw new Error(`${label} wajib path absolut`);
  }
  if (value.split(/[\\/]+/).includes("..")) {
    throw new Error(`${label} tidak boleh mengandung segmen ..`);
  }
  return path.resolve(value);
}

function posixPathForCheck(value: string): string {
  return value.replace(/\\/g, "/");
}

function isUnderModelStorage(pathValue: string): boolean {
  const normalized = posixPathForCheck(pathValue);
  return (
    normalized === MODEL_STORAGE_MOUNT ||
    normalized.startsWith(`${MODEL_STORAGE_MOUNT}/`) ||
    /^[A-Za-z]:\/mnt\/model-storage(\/|$)/.test(normalized)
  );
}

export interface CacheRootPolicyOptions {
  home?: string | undefined;
  installRoot?: string | undefined;
  uid?: number | null | undefined;
  allowedDefaultRoot?: string | undefined;
  forbiddenPaths?: readonly string[] | undefined;
}

export function validateCacheRootPolicy(
  value: unknown,
  options: CacheRootPolicyOptions = {},
): string {
  const cacheRoot = normalizeCacheRootPath(value, "cacheRoot");
  const home = options.home ? path.resolve(options.home) : undefined;
  const installRoot = options.installRoot ? path.resolve(options.installRoot) : undefined;
  const allowedDefault = options.allowedDefaultRoot
    ? path.resolve(options.allowedDefaultRoot)
    : undefined;
  if (
    !posixPathForCheck(cacheRoot)
      .replace(/^[A-Za-z]:/, "")
      .startsWith("/")
  ) {
    throw new Error("cacheRoot wajib path absolut");
  }
  const rootOnly = posixPathForCheck(cacheRoot);
  if (rootOnly === "/" || /^[A-Za-z]:\/$/.test(rootOnly)) {
    throw new Error("cacheRoot tidak boleh menunjuk root filesystem");
  }
  const isDefault = allowedDefault !== undefined && cacheRoot === allowedDefault;
  if (!isDefault) {
    if (home !== undefined && (cacheRoot === home || pathInside(cacheRoot, home))) {
      throw new Error("cacheRoot tidak boleh memuat atau sama dengan home");
    }
    if (
      installRoot !== undefined &&
      (cacheRoot === installRoot || pathInside(cacheRoot, installRoot))
    ) {
      throw new Error("cacheRoot tidak boleh memuat atau sama dengan root instalasi");
    }
  }
  const expectedUid = options.uid === undefined || options.uid === null ? null : options.uid;
  if (isUnderModelStorage(cacheRoot)) {
    const normalized = posixPathForCheck(cacheRoot).replace(/^[A-Za-z]:/, "");
    if (normalized === MODEL_STORAGE_MOUNT) {
      throw new Error("cacheRoot wajib subdirektori proyek, bukan mount model-storage");
    }
    const pattern = /^\/mnt\/model-storage\/gemastik-([1-9][0-9]*)\/cache$/;
    const match = pattern.exec(normalized);
    if (!match) {
      throw new Error(
        "cacheRoot pada model-storage wajib kanonis /mnt/model-storage/gemastik-<uid>/cache",
      );
    }
    if (expectedUid !== null && Number(match[1]) !== expectedUid) {
      throw new Error(
        `cacheRoot kanonis untuk UID ${String(expectedUid)} wajib /mnt/model-storage/gemastik-${String(expectedUid)}/cache`,
      );
    }
  }
  for (const forbiddenValue of options.forbiddenPaths ?? []) {
    const forbidden = path.resolve(forbiddenValue);
    if (cacheRoot === forbidden || pathInside(forbidden, cacheRoot)) {
      throw new Error(`cacheRoot berada pada path terlarang: ${forbidden}`);
    }
  }
  return cacheRoot;
}

export function validateTrustedCacheRootFilesystem(
  value: unknown,
  options: {
    uid?: number | null | undefined;
    platform?: NodeJS.Platform | undefined;
  } = {},
): string {
  const cacheRoot = normalizeCacheRootPath(value, "cacheRoot");
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return cacheRoot;
  const uid =
    typeof process.getuid === "function"
      ? process.getuid()
      : options.uid === undefined || options.uid === null
        ? null
        : options.uid;
  if (uid === null) throw new Error("UID pengguna diperlukan untuk memverifikasi cacheRoot");
  const parsed = path.parse(cacheRoot);
  const relative = path.relative(parsed.root, cacheRoot);
  const parts = relative.split(path.sep).filter((part) => part.length > 0);
  if (parts.length === 0) throw new Error("cacheRoot tidak boleh menunjuk root filesystem");
  let current = parsed.root;
  let foundTarget = false;
  let lastExisting: string | null = null;
  let lastExistingPrivate = false;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index] ?? "");
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "ENOENT"
      ) {
        break;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`cacheRoot tidak boleh melalui symlink: ${current}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`cacheRoot komponen wajib direktori: ${current}`);
    }
    lastExisting = current;
    lastExistingPrivate = stat.uid === uid && (stat.mode & 0o022) === 0;
    const isTarget = index === parts.length - 1;
    if (isTarget) {
      foundTarget = true;
      if (stat.uid !== uid) throw new Error(`cacheRoot wajib dimiliki UID ${String(uid)}`);
      if ((stat.mode & 0o022) !== 0) {
        throw new Error("cacheRoot tidak boleh dapat ditulis grup atau pengguna lain");
      }
      continue;
    }
    const mode = stat.mode & 0o7777;
    const sticky = (mode & 0o1000) !== 0;
    if ((mode & 0o022) !== 0 && !sticky) {
      throw new Error(`Induk cacheRoot dapat ditulis grup atau pengguna lain: ${current}`);
    }
    if (stat.uid !== 0 && stat.uid !== uid) {
      throw new Error(`Induk cacheRoot dimiliki pengguna lain: ${current}`);
    }
  }
  if (foundTarget && path.dirname(cacheRoot) === cacheRoot) {
    throw new Error("cacheRoot tidak valid");
  }
  if (!foundTarget && !lastExistingPrivate) {
    throw new Error(
      `Induk terdekat cacheRoot wajib direktori privat milik UID ${String(uid)}: ${lastExisting ?? path.dirname(cacheRoot)}`,
    );
  }
  const parent = path.dirname(cacheRoot);
  if (existsSync(parent)) {
    let parentStat: ReturnType<typeof lstatSync>;
    try {
      parentStat = lstatSync(parent);
    } catch {
      throw new Error(`Induk cacheRoot tidak dapat diperiksa: ${parent}`);
    }
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw new Error(`Induk cacheRoot wajib direktori reguler tanpa symlink: ${parent}`);
    }
    if (parentStat.uid !== uid) {
      throw new Error(`Induk cacheRoot wajib dimiliki UID ${String(uid)}: ${parent}`);
    }
    if ((parentStat.mode & 0o022) !== 0) {
      throw new Error(
        `Induk cacheRoot tidak boleh dapat ditulis grup atau pengguna lain: ${parent}`,
      );
    }
  }
  return cacheRoot;
}

export function nearestExistingAncestor(target: string): string {
  let current = path.resolve(target);
  for (;;) {
    if (existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

export function normalizeRelativePath(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/^\.\//, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`Path relatif tidak aman: ${value}`);
  }
  return normalized;
}

export function treeSize(directory: string): number {
  if (!existsSync(directory)) return 0;
  const stat = statSync(directory);
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  for (const entry of readdirSorted(directory)) {
    total += treeSize(path.join(directory, entry));
  }
  return total;
}

export function readdirSorted(directory: string): string[] {
  if (!statSync(directory).isDirectory()) return [];
  return [...readdirSync(directory)].sort();
}

export function removeDirectory(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
}

export function movePath(source: string, destination: string): void {
  ensureDir(path.dirname(destination));
  try {
    renameSync(source, destination);
  } catch {
    if (!existsSync(source)) return;
    if (statSync(source).isDirectory()) {
      cpSync(source, destination, { recursive: true, force: true });
      rmSync(source, { recursive: true, force: true });
    } else {
      ensureDir(path.dirname(destination));
      copyFileSync(source, destination);
      rmSync(source, { force: true });
    }
  }
}

export function sleepSync(milliseconds: number): void {
  if (milliseconds <= 0) return;
  Atomics.wait(LOCK_WAIT_CELL, 0, 0, milliseconds);
}

interface LockPayload {
  pid: number;
  owner: string;
  acquiredAt: string;
  expiresAt: string;
}

export interface FileLockOptions {
  owner?: string | undefined;
  timeoutMs?: number | undefined;
  staleMs?: number | undefined;
  now?: (() => number) | undefined;
}

export function withFileLock<T>(
  lockFile: string,
  callback: () => T,
  options: FileLockOptions = {},
): T {
  ensureDir(path.dirname(lockFile));
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_MS;
  const now = options.now ?? (() => Date.now());
  const owner = options.owner ?? `pid-${String(process.pid)}`;
  const deadline = now() + timeoutMs;
  let fd: number | undefined;
  for (;;) {
    try {
      fd = openSync(lockFile, "wx", 0o600);
      const payload: LockPayload = {
        pid: process.pid,
        owner,
        acquiredAt: new Date(now()).toISOString(),
        expiresAt: new Date(now() + staleMs).toISOString(),
      };
      writeFileSync(fd, JSON.stringify(payload));
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      break;
    } catch {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          void 0;
        }
        fd = undefined;
      }
      if (existsSync(lockFile) && isStaleLock(lockFile, staleMs, now)) {
        rmSync(lockFile, { force: true });
        continue;
      }
      if (now() >= deadline) {
        throw new Error(`Gagal memperoleh kunci ${lockFile} sebelum batas waktu`);
      }
      sleepSync(50);
    }
  }
  try {
    return callback();
  } finally {
    rmSync(lockFile, { force: true });
  }
}

function isStaleLock(lockFile: string, staleMs: number, now: () => number): boolean {
  try {
    const parsed: unknown = JSON.parse(readFileSync(lockFile, "utf8"));
    if (!isRecord(parsed)) return false;
    const expiresAt = parsed["expiresAt"];
    const acquiredAt = parsed["acquiredAt"];
    if (typeof expiresAt === "string") {
      const expiry = Date.parse(expiresAt);
      if (!Number.isNaN(expiry)) return expiry <= now();
    }
    if (typeof acquiredAt === "string") {
      const acquired = Date.parse(acquiredAt);
      if (!Number.isNaN(acquired)) return acquired + staleMs <= now();
    }
    return statSync(lockFile).mtimeMs + staleMs <= now();
  } catch {
    try {
      return statSync(lockFile).mtimeMs + staleMs <= now();
    } catch {
      return false;
    }
  }
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

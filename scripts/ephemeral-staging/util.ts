import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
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

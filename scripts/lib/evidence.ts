import { isAbsolute, relative, resolve, sep } from "node:path";

const MAX_DEPTH = 12;
const MAX_ITEMS = 500;
const MAX_STRING = 20_000;

function sanitizeString(value: string): string {
  let sanitized = "";
  for (const character of value) {
    const code = character.charCodeAt(0);
    const allowedControl = code === 9 || code === 10 || code === 13;
    sanitized += (code < 32 && !allowedControl) || code === 127 ? " " : character;
  }
  return sanitized.slice(0, MAX_STRING);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]";
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return sanitizeString(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (typeof value === "bigint") return value.toString();
  if (depth >= MAX_DEPTH) return "[dipotong]";
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value.slice(0, MAX_ITEMS);
    return items.map((item) => sanitizeValue(item, depth + 1));
  }
  if (value instanceof Date) return value.toISOString();
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, MAX_ITEMS)) {
      output[sanitizeString(key)] = sanitizeValue(item, depth + 1);
    }
    return output;
  }
  if (value === undefined) return "undefined";
  if (typeof value === "symbol" || typeof value === "function") return value.toString();
  return JSON.stringify(value);
}

export function sanitizeEvidence(value: string): string;
export function sanitizeEvidence(value: unknown): unknown;
export function sanitizeEvidence(value: unknown): unknown {
  return sanitizeValue(structuredClone(value), 0);
}

export function resolveEvidencePath(root: string, candidate: string, label = "path"): string {
  if (!candidate) throw new Error(`${label} wajib diisi`);
  const evidenceRoot = resolve(root, "evidence");
  const target = resolve(root, candidate);
  const relativePath = relative(evidenceRoot, target);
  if (
    !relativePath ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`${label} harus berada di dalam ${evidenceRoot}`);
  }
  return target;
}

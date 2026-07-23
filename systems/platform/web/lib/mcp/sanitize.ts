const sensitiveKey = /nik|authorization|cookie|password|token|secret|credential|document|file|binary|base64|raw|payload|content|prompt|transcript/i;
const bearerValue = /\bbearer\s+[a-z0-9._~+\/-]+=*/gi;
const jwtValue = /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b/gi;
const assignedSecretValue = /\b(?:authorization|password|token|secret|credential)\s*[:=]\s*[^\s,;]+/gi;
const nikPattern = /\b\d{16}\b/g;
const pdfPattern = /%PDF-/gi;
const systemPromptPattern = /SYSTEM-PROMPT-/gi;
const transcriptPattern = /TRANSCRIPT-/gi;
const MAX_DEPTH = 8, MAX_ARRAY = 50, MAX_KEYS = 100, MAX_STRING = 2000, MAX_KEY = 200, MAX_BYTES = 32 * 1024;
type JsonSafe = null | boolean | number | string | JsonSafe[] | { [key: string]: JsonSafe };

const forbiddenValue = /(^|\D)\d{16}(\D|$)|\bbearer\s+|\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b|%PDF-|SYSTEM-PROMPT-|TRANSCRIPT-/i;

function cleanString(value: string) {
  return value
    .replace(bearerValue, "[REDACTED]")
    .replace(jwtValue, "[REDACTED]")
    .replace(assignedSecretValue, "[REDACTED]")
    .replace(nikPattern, "[REDACTED]")
    .replace(pdfPattern, "[REDACTED]")
    .replace(systemPromptPattern, "[REDACTED]")
    .replace(transcriptPattern, "[REDACTED]")
    .slice(0, MAX_STRING);
}

function clean(value: unknown, depth: number, seen: WeakSet<object>): JsonSafe {
  if (value === null) return null;
  if (typeof value === "string") return cleanString(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "undefined" || typeof value === "function" || typeof value === "symbol") return "[UNSERIALIZABLE]";
  if (depth >= MAX_DEPTH) return "[DEPTH_LIMIT]";
  if (typeof value !== "object") return cleanString(String(value));
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY).map((entry) => clean(entry, depth + 1, seen));
  const result: { [key: string]: JsonSafe } = {};
  for (const rawKey of Object.keys(value as Record<string, unknown>).slice(0, MAX_KEYS)) { const key = rawKey.slice(0, MAX_KEY); result[key] = sensitiveKey.test(key) ? "[REDACTED]" : clean((value as Record<string, unknown>)[rawKey], depth + 1, seen); }
  return result;
}

export function sanitizeTrace(input: unknown): JsonSafe {
  const output = clean(input, 0, new WeakSet());
  const serialized = JSON.stringify(output);
  if (new TextEncoder().encode(serialized).byteLength <= MAX_BYTES) return output;
  return { trace: "[TRUNCATED]" };
}

export function assertNoSensitiveValue(value: unknown): void {
  if (typeof value === "string" && forbiddenValue.test(value)) throw new Error("SENSITIVE_VALUE");
  if (Array.isArray(value)) return value.forEach(assertNoSensitiveValue);
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (sensitiveKey.test(key)) throw new Error("SENSITIVE_VALUE");
      assertNoSensitiveValue(nested);
    }
  }
}

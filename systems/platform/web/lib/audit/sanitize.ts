import { isRecord } from "@/lib/validation";

const forbiddenKey =
  /nik|authorization|cookie|password|token|secret|credential|api[_-]?key|private[_-]?key|document|file|binary|base64|raw|payload|content|prompt|transcript|evaluation|signed[_-]?url|external[_-]?error/i;
const forbiddenValue =
  /(^|\D)\d{16}(\D|$)|\bbearer\s+|\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b|\b(?:sk|ghp|glpat)-[a-z0-9_-]{16,}\b|%PDF-|SYSTEM-PROMPT-|TRANSCRIPT-/i;

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (isRecord(value)) {
    return sanitizeAuditMetadata(value);
  }
  if (typeof value === "string") {
    if (forbiddenValue.test(value)) return "[REDACTED]";
    return value.slice(0, 300);
  }
  return value;
}

export function sanitizeAuditMetadata(input: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(input)
      .filter(([key]) => !forbiddenKey.test(key))
      .map(([key, value]) => [key, sanitizeValue(value)]),
  );
}

export function assertNoSensitiveValue(value: unknown): void {
  if (typeof value === "string" && forbiddenValue.test(value)) throw new Error("SENSITIVE_VALUE");
  if (Array.isArray(value)) {
    value.forEach(assertNoSensitiveValue);
    return;
  }
  if (isRecord(value)) {
    for (const [key, nested] of Object.entries(value)) {
      if (forbiddenKey.test(key)) throw new Error("SENSITIVE_VALUE");
      assertNoSensitiveValue(nested);
    }
  }
}

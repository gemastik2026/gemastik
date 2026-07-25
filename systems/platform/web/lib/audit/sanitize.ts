const forbiddenKey = /nik|authorization|cookie|password|token|secret|credential|document|file|binary|base64|raw|payload|content|prompt|transcript|evaluation/i;
const forbiddenValue = /(^|\D)\d{16}(\D|$)|\bbearer\s+|\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b|%PDF-|SYSTEM-PROMPT-|TRANSCRIPT-/i;

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (typeof value === "object" && value !== null) {
    return sanitizeAuditMetadata(value as Record<string, unknown>);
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
  if (Array.isArray(value)) return value.forEach(assertNoSensitiveValue);
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (forbiddenKey.test(key)) throw new Error("SENSITIVE_VALUE");
      assertNoSensitiveValue(nested);
    }
  }
}

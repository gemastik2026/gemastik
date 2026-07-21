const forbiddenKey = /nik|authorization|cookie|password|token|secret|credential|document|file|binary|base64|raw|payload|content|prompt|transcript/i;
const forbiddenValue = /(^|\D)\d{16}(\D|$)|\bbearer\s+|\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b|%PDF-|SYSTEM-PROMPT-|TRANSCRIPT-/i;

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

export function sanitizeRuntimeEvent<T>(event: T): T {
  assertNoSensitiveValue(event);
  return event;
}

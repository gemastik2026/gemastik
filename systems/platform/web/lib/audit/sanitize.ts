const forbiddenKey =
  /nik|authorization|cookie|password|token|secret|credential|api[_-]?key|private[_-]?key|document|file|binary|base64|raw|payload|content|prompt|transcript|evaluation|signed[_-]?url|external[_-]?error/i;
const forbiddenValue =
  /(^|\D)\d{16}(\D|$)|\bbearer\s+|\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b|\b(?:sk|ghp|glpat)-[a-z0-9_-]{16,}\b|%PDF-|SYSTEM-PROMPT-|TRANSCRIPT-/i;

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
  if (Array.isArray(value)) {
    value.forEach(assertNoSensitiveValue);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (forbiddenKey.test(key)) throw new Error("SENSITIVE_VALUE");
      assertNoSensitiveValue(nested);
    }
  }
}

/** Reduces an arbitrary failure to a stable uppercase snake-code, or to a
 * fixed generic code when the source does not conform. Used before a failure
 * object is emitted so log/audit payloads never carry raw upstream text. */
export function stableFailureCode(code: string | undefined): string | undefined {
  if (typeof code !== "string" || code.length === 0) return undefined;
  return /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : "UNKNOWN_TELEMETRY_FAILURE";
}

/** Escapes a cell for CSV/text export: prefix leading spreadsheet-formula
 * characters with an apostrophe and quote-wrap embedded delimiters. */
export function escapeCsvText(value: string): string {
  let cell = value;
  if (/^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`;
  if (/[",\n\r]/.test(cell)) cell = `"${cell.replaceAll('"', '""')}"`;
  return cell;
}

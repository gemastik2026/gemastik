const forbidden = /password|token|credential|authorization|cookie|file|payload|content|prompt/i;

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (typeof value === "object" && value !== null) {
    return sanitizeAuditMetadata(value as Record<string, unknown>);
  }
  return typeof value === "string" ? value.slice(0, 300) : value;
}

export function sanitizeAuditMetadata(input: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(input)
      .filter(([key]) => !forbidden.test(key))
      .map(([key, value]) => [key, sanitizeValue(value)]),
  );
}

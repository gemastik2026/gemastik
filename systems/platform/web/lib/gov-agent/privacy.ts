import "server-only";

const NIK_RE = /\b(\d{16})\b/g;
const EMAIL_RE = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g;
const PHONE_RE = /(\+62\d{8,15}|\b08\d{8,15}\b)/g;

const SENSITIVE_STRING_PATTERNS: RegExp[] = [
  /\b\d{16}\b/g,
  /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g,
  /\+62\d{8,15}|\b08\d{8,15}\b/g,
  /Bearer\s+\S+/gi,
  /eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g,
  /%PDF-/g,
];

const FORBIDDEN_KEYS = new Set([
  "value", "ciphertext", "prompt", "content", "document", "payload",
  "nik", "email", "phone", "credential", "token", "cookie",
]);

const ALLOWLISTED_KEYS = new Set(["sensitiveRefs", "maskedValue", "content"]);

const LLAMAINDEX_STRUCTURAL_KEYS = new Set(["queue", "state", "version", "input", "output"]);

type FieldKey = "nik" | "email" | "phone";

function hasSensitivePattern(s: string): boolean {
  for (const re of SENSITIVE_STRING_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(s)) return true;
  }
  return false;
}

function scanStringsOnly(value: unknown): void {
  if (typeof value === "string") {
    if (hasSensitivePattern(value)) throw new Error("UNSAFE_DURABLE_PAYLOAD");
    return;
  }
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value) scanStringsOnly(item);
    return;
  }
  for (const val of Object.values(value as Record<string, unknown>)) {
    scanStringsOnly(val);
  }
}

function checkValue(
  value: unknown,
  path: string,
  allowedKeyOverride: Set<string> | null,
): void {
  if (typeof value === "string") {
    if (hasSensitivePattern(value)) {
      throw new Error("UNSAFE_DURABLE_PAYLOAD");
    }
    return;
  }

  if (typeof value !== "object" || value === null) return;

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      checkValue(value[i], `${path}[${i}]`, allowedKeyOverride);
    }
    return;
  }

  const allowedKeys = allowedKeyOverride ?? ALLOWLISTED_KEYS;

  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const childPath = path ? `${path}.${key}` : key;

    if (FORBIDDEN_KEYS.has(key) && !allowedKeys.has(key)) {
      throw new Error("UNSAFE_DURABLE_PAYLOAD");
    }

    if (allowedKeys.has(key)) {
      scanStringsOnly(val);
    } else {
      checkValue(val, childPath, allowedKeyOverride);
    }
  }
}

export function redactCitizenText(text: string): {
  sanitized: string;
  extracted: Array<{ fieldKey: FieldKey; value: string; marker: string }>;
} {
  const patterns: Array<{ fieldKey: FieldKey; re: RegExp }> = [
    { fieldKey: "nik", re: NIK_RE },
    { fieldKey: "email", re: EMAIL_RE },
    { fieldKey: "phone", re: PHONE_RE },
  ];

  const ranges: Array<{ start: number; end: number; fieldKey: FieldKey; value: string }> = [];
  const counts: Record<string, number> = {};

  for (const { fieldKey, re } of patterns) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const value = match[1] ?? match[0];
      const start = match.index;
      const end = start + value.length;
      const overlaps = ranges.some((r) => start < r.end && end > r.start);
      if (!overlaps) {
        ranges.push({ start, end, fieldKey, value });
      }
    }
  }

  ranges.sort((a, b) => a.start - b.start);

  const extracted: Array<{ fieldKey: FieldKey; value: string; marker: string }> = [];
  let sanitized = text;
  let offset = 0;

  for (const { start, end, fieldKey, value } of ranges) {
    counts[fieldKey] = (counts[fieldKey] ?? 0) + 1;
    const marker = `[REDACTED:${fieldKey}:${counts[fieldKey]}]`;
    const adjustedIndex = start + offset;
    sanitized =
      sanitized.slice(0, adjustedIndex) +
      marker +
      sanitized.slice(adjustedIndex + value.length);
    offset += marker.length - value.length;
    extracted.push({ fieldKey, value, marker });
  }

  return { sanitized, extracted };
}

export function assertSafePayload(value: unknown): void {
  checkValue(value, "", null);
}

export function assertSafeWorkflowEngineSnapshot(value: unknown): void {
  checkValue(value, "", LLAMAINDEX_STRUCTURAL_KEYS);
}

export function safeEventMetadata(
  value: unknown,
): Record<string, string | number | boolean | null> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};

  const result: Record<string, string | number | boolean | null> = {};

  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean" ||
      val === null
    ) {
      result[key] = val;
    }
  }

  return result;
}

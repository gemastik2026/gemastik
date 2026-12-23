const MAX_DEPTH = 12;
const MAX_ITEMS = 500;
const MAX_STRING = 20_000;

function sanitizeValue(value, depth) {
  if (typeof value === "string") {
    let sanitized = "";
    for (const character of value) {
      const code = character.charCodeAt(0);
      const allowedControl = code === 9 || code === 10 || code === 13;
      sanitized += (code < 32 && !allowedControl) || code === 127 ? " " : character;
    }
    return sanitized.slice(0, MAX_STRING);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (typeof value === "bigint") return value.toString();
  if (depth >= MAX_DEPTH) return "[dipotong]";
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ITEMS).map((item) => sanitizeValue(item, depth + 1));
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const output = {};
    for (const [key, item] of Object.entries(value).slice(0, MAX_ITEMS)) {
      output[sanitizeValue(key, 0)] = sanitizeValue(item, depth + 1);
    }
    return output;
  }
  return String(value);
}

export function sanitizeEvidence(value) {
  return sanitizeValue(structuredClone(value), 0);
}

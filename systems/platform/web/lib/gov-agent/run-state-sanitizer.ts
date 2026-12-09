import "server-only";

type StringifiableRunState = {
  toString(): string;
};

const PROCESSED_IMAGE_TEXT = "[Gambar lampiran telah diproses pada giliran sebelumnya.]";

function hasForbiddenBinary(value: unknown, parentKey = ""): boolean {
  if (typeof value === "string") {
    if (/^data:image\/[^;,]+;base64,/i.test(value)) return true;
    if (/(?:base64|dataurl|image_url)/i.test(parentKey)) return true;
    if (
      /^data:(?:application\/pdf|application\/octet-stream|text\/(?:plain|markdown));base64,/i.test(
        value,
      )
    )
      return true;
    return false;
  }
  if (Array.isArray(value)) return value.some((item) => hasForbiddenBinary(item, parentKey));
  if (value && typeof value === "object") {
    return Object.entries(value).some(([key, item]) => hasForbiddenBinary(item, key));
  }
  return false;
}

function replaceImages(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(replaceImages);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (record.type === "input_image") {
    return { type: "input_text", text: PROCESSED_IMAGE_TEXT };
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [key, replaceImages(item)]),
  );
}

export function serializeRunStateWithoutBinary(state: StringifiableRunState): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(state.toString());
  } catch {
    throw new Error("RUN_STATE_SERIALIZATION_FAILED");
  }
  const sanitized = replaceImages(parsed);
  const serialized = JSON.stringify(sanitized);
  if (hasForbiddenBinary(sanitized)) {
    throw new Error("RUN_STATE_BINARY_REJECTED");
  }
  return serialized;
}

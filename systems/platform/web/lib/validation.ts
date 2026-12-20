export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function recordOf(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Nilai bukan objek");
  return value;
}

export function arrayOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Nilai bukan array");
  return value;
}

export function recordArrayOf(value: unknown): Record<string, unknown>[] {
  return arrayOf(value).map(recordOf);
}

export function firstRecord(value: unknown): Record<string, unknown> {
  const first = recordArrayOf(value)[0];
  if (!first) throw new Error("Data pertama tidak tersedia");
  return first;
}

export function textOf(value: unknown): string {
  if (typeof value !== "string") throw new Error("Nilai bukan teks");
  return value;
}

export function nullableTextOf(value: unknown): string | null {
  return value === null || value === undefined ? null : textOf(value);
}

export function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Nilai bukan angka");
  return value;
}

export function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

export function optionalRecordOf(value: unknown): Record<string, unknown> | undefined {
  return value === null || value === undefined ? undefined : recordOf(value);
}

export function nullableRecordOf(value: unknown): Record<string, unknown> | null | undefined {
  return value === null || value === undefined ? value : recordOf(value);
}

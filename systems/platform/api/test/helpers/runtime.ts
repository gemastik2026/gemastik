import { recordOf } from "../../src/common/value";

export function instantiate<T>(type: new (...args: never[]) => T, args: unknown[]): T {
  const instance: unknown = Reflect.construct(type, args);
  if (!(instance instanceof type)) throw new Error("Konstruksi layanan gagal");
  return instance;
}

export function maybeValue<T>(value: T): T | undefined {
  return value;
}

export function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

export function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  return value;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function stringsOf(value: unknown): string[] {
  if (!isUnknownArray(value)) throw new Error("Nilai bukan array teks");
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new Error("Nilai bukan teks");
    result.push(item);
  }
  return result;
}

export function recordsOf(value: unknown): Record<string, unknown>[] {
  if (!isUnknownArray(value)) throw new Error("Nilai bukan array objek");
  return value.map((item) => recordOf(item));
}

import { vi } from "vitest";
import type { z } from "zod";

export function stubFetch(implementation: (url: string, init?: RequestInit) => Promise<unknown>) {
  const fetchMock = vi.fn(implementation);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

export function mockFetch(implementation: (url: string, init?: RequestInit) => Promise<Response>) {
  return vi.fn<typeof fetch>((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return implementation(url, init);
  });
}

export function requireUint8Array(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new Error("Data biner tidak tersedia");
  return value;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export function parseJsonValue(body: BodyInit | null | undefined): unknown {
  if (typeof body !== "string") {
    throw new Error("Badan permintaan harus berupa string JSON");
  }
  const parsed: unknown = JSON.parse(body);
  return parsed;
}

export function parseJson<T>(body: BodyInit | null | undefined, schema: z.ZodType<T>): T {
  return schema.parse(parseJsonValue(body));
}

export function headerValue(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get(name);
  if (Array.isArray(headers)) {
    const matched = headers.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return matched ? matched[1] : null;
  }
  const matched = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return matched ? matched[1] : null;
}

export function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

export function requiredFetchCall(
  calls: ReadonlyArray<readonly [input: string | URL | Request, init?: RequestInit | undefined]>,
  index = 0,
): [string, RequestInit] {
  const call = requiredValue(calls[index]);
  const input = call[0];
  return [
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    requiredValue(call[1]),
  ];
}

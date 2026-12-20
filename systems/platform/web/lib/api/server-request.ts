import "server-only";

import { cookies } from "next/headers";

export type ApiResponse<T> = {
  status: number;
  ok: boolean;
  data: T | null;
  error: string | null;
};

export function apiInternalUrl(): string {
  return (
    process.env["API_INTERNAL_URL"] ??
    process.env["NEXT_PUBLIC_API_URL"] ??
    "http://127.0.0.1:4000"
  ).replace(/\/+$/, "");
}

type CookieOptions = {
  path?: string | undefined;
  domain?: string | undefined;
  maxAge?: number | undefined;
  expires?: Date | undefined;
  httpOnly?: boolean | undefined;
  secure?: boolean | undefined;
  sameSite?: "lax" | "strict" | "none" | undefined;
};

function parseSetCookie(
  header: string,
): { name: string; value: string; options: CookieOptions } | null {
  const [pair, ...attributes] = header.split(";").map((part) => part.trim());
  const separator = requiredValue(pair).indexOf("=");
  if (!pair || separator <= 0) return null;

  const name = pair.slice(0, separator).trim();
  const value = pair.slice(separator + 1).trim();
  const options: CookieOptions = {};
  for (const attribute of attributes) {
    const [rawKey, ...rawValue] = attribute.split("=");
    const key = requiredValue(rawKey).toLowerCase();
    const attrValue = rawValue.join("=").trim();
    if (key === "path" && attrValue) options.path = attrValue;
    else if (key === "domain" && attrValue) options.domain = attrValue;
    else if (key === "max-age" && attrValue) {
      const maxAge = Number(attrValue);
      if (Number.isFinite(maxAge)) options.maxAge = maxAge;
    } else if (key === "expires" && attrValue) {
      const expires = new Date(attrValue);
      if (!Number.isNaN(expires.getTime())) options.expires = expires;
    } else if (key === "httponly") options.httpOnly = true;
    else if (key === "secure") options.secure = true;
    else if (key === "samesite" && attrValue) {
      const sameSite = attrValue.toLowerCase();
      if (sameSite === "lax" || sameSite === "strict" || sameSite === "none") {
        options.sameSite = sameSite;
      }
    }
  }
  return { name, value, options };
}

async function copySetCookies(response: Response): Promise<void> {
  const headers = response.headers as { getSetCookie?: (() => string[]) | undefined };
  const rawSetCookie = response.headers.get("set-cookie");
  const setCookies =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : rawSetCookie
        ? [rawSetCookie]
        : [];
  if (requiredValue(setCookies).length === 0) return;
  try {
    const store = await cookies();
    for (const header of requiredValue(setCookies)) {
      const parsed = parseSetCookie(header);
      if (!parsed) continue;
      store.set(parsed.name, parsed.value, parsed.options);
    }
  } catch {}
}

export async function apiServerFetch(
  path: string,
  init: { method?: string | undefined; headers?: Record<string, string> | undefined } = {},
): Promise<Response> {
  const store = await cookies();
  const cookieHeader = store
    .getAll()
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
  return fetch(`${apiInternalUrl()}${path}`, {
    method: init.method ?? "GET",
    headers: {
      accept: "application/json, application/zip, application/octet-stream",
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
      ...requiredValue_(init.headers),
    },
    cache: "no-store",
  });
}

export async function apiServerRequest<T>(
  path: string,
  init: {
    method?: string | undefined;
    body?: unknown | undefined;
    headers?: Record<string, string> | undefined;
    forwardCookies?: boolean | undefined;
  } = {},
): Promise<ApiResponse<T>> {
  const store = await cookies();
  const cookieHeader = store
    .getAll()
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  const headers: Record<string, string> = {
    accept: "application/json",
    origin: process.env["APP_URL"] ?? "http://localhost:3000",
    ...(init.body === undefined || isFormData ? {} : { "content-type": "application/json" }),
    ...(init.forwardCookies === false || !cookieHeader ? {} : { cookie: cookieHeader }),
    ...requiredValue_(init.headers),
  };

  let response: Response;
  try {
    response = await fetch(`${apiInternalUrl()}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      body:
        init.body === undefined || isFormData
          ? isFormData
            ? (init.body as BodyInit)
            : null
          : JSON.stringify(init.body),
      cache: "no-store",
    });
  } catch {
    return { status: 503, ok: false, data: null, error: "API_UNAVAILABLE" };
  }

  await copySetCookies(response);

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  const error =
    data && typeof data === "object" && "error" in data
      ? String(data.error)
      : response.ok
        ? null
        : "REQUEST_FAILED";

  return {
    status: response.status,
    ok: response.ok,
    data: (data as T | null) ?? null,
    error,
  };
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

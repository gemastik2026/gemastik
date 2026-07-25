import "server-only";

import { createHmac, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";

function hmacKey(): Buffer {
  const env = serverEnv();
  return Buffer.from(env.GOV_AGENT_COOKIE_HASH_KEY, "base64");
}

function hmac(value: string): string {
  return createHmac("sha256", hmacKey()).update(value).digest("hex");
}

export function getBindingCookie(request: NextRequest): string | null {
  const cookie = request.cookies.get("__Host-gov-agent");
  if (!cookie || !cookie.value) return null;
  return hmac(cookie.value);
}

export function generateBindingToken(): { token: string; hash: string } {
  const token = randomUUID();
  return { token, hash: hmac(token) };
}

export function setBindingCookie(response: NextResponse): string {
  const { token, hash } = generateBindingToken();
  response.cookies.set("__Host-gov-agent", token, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 86400,
  });
  return hash;
}

export function applyBindingCookie(response: NextResponse, token: string): string {
  const hash = hmac(token);
  response.cookies.set("__Host-gov-agent", token, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 86400,
  });
  return hash;
}

export function refreshBindingCookie(response: NextResponse, request: NextRequest): void {
  const cookie = request.cookies.get("__Host-gov-agent");
  if (!cookie?.value) return;
  response.cookies.set("__Host-gov-agent", cookie.value, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 86400,
  });
}

export function clearBindingCookie(response: NextResponse): void {
  response.cookies.delete("__Host-gov-agent");
}

export function checkOrigin(request: NextRequest): void {
  const env = serverEnv();
  const origin = request.headers.get("origin");
  if (!origin) {
    throw new Error("ORIGIN_REJECTED");
  }
  try {
    const allowedOrigin = new URL(env.APP_URL).origin;
    const requestOrigin = new URL(origin).origin;
    if (requestOrigin !== allowedOrigin) {
      throw new Error("ORIGIN_REJECTED");
    }
  } catch {
    throw new Error("ORIGIN_REJECTED");
  }
}

export function getClientIp(request: NextRequest): string | null {
  const env = serverEnv();
  const header = env.GOV_AGENT_TRUSTED_IP_HEADER;
  return request.headers.get(header) ?? null;
}

export async function parseRequestBody<T = unknown>(
  request: NextRequest,
): Promise<T> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new Error("INVALID_CONTENT_TYPE");
  }

  const text = await request.text();
  if (text.length > 16_384) {
    throw new Error("REQUEST_TOO_LARGE");
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error("INVALID_JSON");
  }
}

import { NextResponse, type NextRequest } from "next/server";

function isProtectedPath(pathname: string) {
  return (
    pathname === "/platform" ||
    pathname.startsWith("/platform/") ||
    pathname === "/workspace" ||
    pathname.startsWith("/workspace/")
  );
}

function apiInternalUrl() {
  return (
    process.env["API_INTERNAL_URL"] ??
    process.env["NEXT_PUBLIC_API_URL"] ??
    "http://127.0.0.1:4000"
  ).replace(/\/+$/, "");
}

function applySetCookies(response: NextResponse, upstream: Response) {
  const headers = upstream.headers as { getSetCookie?: (() => string[]) | undefined };
  const rawSetCookie = upstream.headers.get("set-cookie");
  const setCookies =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : rawSetCookie
        ? [rawSetCookie]
        : [];
  for (const header of requiredValue(setCookies)) {
    const [pair] = header.split(";");
    const separator = requiredValue(pair).indexOf("=");
    if (separator <= 0) continue;
    const name = requiredValue(pair).slice(0, separator).trim();
    const value = requiredValue(pair)
      .slice(separator + 1)
      .trim();
    response.cookies.set(name, value, { path: "/" });
  }
}

export async function updateSession(request: NextRequest) {
  const response = NextResponse.next({ request });
  if (!isProtectedPath(request.nextUrl.pathname)) return response;

  const cookie = request.headers.get("cookie");
  if (!cookie) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${apiInternalUrl()}/api/auth/session`, {
      method: "GET",
      headers: { accept: "application/json", cookie },
      cache: "no-store",
    });
  } catch {
    return NextResponse.redirect(new URL("/login?error=service-unavailable", request.url));
  }

  if (!upstream.ok) {
    const redirect = NextResponse.redirect(new URL("/login", request.url));
    applySetCookies(redirect, upstream);
    return redirect;
  }

  applySetCookies(response, upstream);
  return response;
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

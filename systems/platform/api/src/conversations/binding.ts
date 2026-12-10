import { createHmac, randomUUID } from "node:crypto";

export type BindingCookieOptions = {
  name: string;
  secure: boolean;
  maxAgeSeconds: number;
};

export function hmacBinding(token: string, keyBase64: string): string {
  return createHmac("sha256", Buffer.from(keyBase64, "base64")).update(token).digest("hex");
}

export function generateBindingToken(keyBase64: string): { token: string; hash: string } {
  const token = randomUUID();
  return { token, hash: hmacBinding(token, keyBase64) };
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

export function cookieAttributes(options: BindingCookieOptions) {
  if (options.name.startsWith("__Host-") && !options.secure) {
    throw new Error("__Host- cookies require the Secure attribute");
  }
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: options.secure,
    path: "/",
    maxAge: options.maxAgeSeconds * 1000,
  };
}

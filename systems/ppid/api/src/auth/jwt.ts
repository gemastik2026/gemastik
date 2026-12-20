import { createHmac, timingSafeEqual } from "node:crypto";

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

export type JwtPayload = {
  sub: string;
  exp: number;
};

export function createAccessToken(
  subject: string,
  secret: string,
  expiresInMinutes: number,
): string {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({
      sub: subject,
      exp: Math.floor(Date.now() / 1000) + expiresInMinutes * 60,
    }),
  );
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

export function verifyAccessToken(token: string, secret: string): JwtPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  const provided = Buffer.from(requiredValue(signature), "base64url");
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

  try {
    const decoded = JSON.parse(
      Buffer.from(requiredValue(payload), "base64url").toString("utf8"),
    ) as unknown;
    if (typeof decoded !== "object" || decoded === null) return null;
    const record = decoded as Record<string, unknown>;
    if (typeof record["sub"] !== "string" || record["sub"].length === 0) return null;
    if (typeof record["exp"] !== "number" || record["exp"] <= Math.floor(Date.now() / 1000))
      return null;
    return { sub: record["sub"], exp: record["exp"] };
  } catch {
    return null;
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

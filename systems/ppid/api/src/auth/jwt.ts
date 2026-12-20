import { createHmac, timingSafeEqual } from "node:crypto";
import { isRecord } from "../common/value";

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
  const header = parts[0];
  const payload = parts[1];
  const signature = parts[2];
  if (
    parts.length !== 3 ||
    header === undefined ||
    payload === undefined ||
    signature === undefined
  )
    return null;
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  const provided = Buffer.from(signature, "base64url");
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!isRecord(decoded)) return null;
    if (typeof decoded["sub"] !== "string" || decoded["sub"].length === 0) return null;
    if (typeof decoded["exp"] !== "number" || decoded["exp"] <= Math.floor(Date.now() / 1000))
      return null;
    return { sub: decoded["sub"], exp: decoded["exp"] };
  } catch {
    return null;
  }
}

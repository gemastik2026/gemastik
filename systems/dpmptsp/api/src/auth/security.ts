import { createHash, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

export function constantTimeEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function hashPassword(password: string): string {
  if (!password || Buffer.byteLength(password, "utf8") > 72) {
    throw new Error("Password harus 1-72 byte");
  }
  return bcrypt.hashSync(password, 12);
}

export function verifyPassword(password: string, hashedPassword: string): boolean {
  try {
    return bcrypt.compareSync(password, hashedPassword);
  } catch {
    return false;
  }
}

export function createAccessToken(subject: string, secret: string, expireMinutes: number): string {
  return jwt.sign({ sub: subject }, secret, {
    algorithm: "HS256",
    expiresIn: Math.trunc(expireMinutes * 60),
  });
}

export function readAccessToken(secret: string, token: string): string | null {
  try {
    const payload = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (typeof payload !== "object") return null;
    const subject = (payload as { sub?: unknown | undefined }).sub;
    return typeof subject === "string" && subject ? subject : null;
  } catch {
    return null;
  }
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

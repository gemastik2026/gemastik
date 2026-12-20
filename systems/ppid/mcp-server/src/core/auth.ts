import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
const fingerprint = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);

export function createAuthMiddleware(tokens: readonly string[]): RequestHandler {
  const expected = tokens.map(digest);
  return (request, response, next) => {
    const header = request.headers.authorization ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const candidate = digest(provided);
    let authenticated = false;
    for (const value of expected)
      authenticated = timingSafeEqual(candidate, value) || authenticated;
    if (!provided || !authenticated) {
      response.status(401).json({ error: "Unauthorized" });
      return;
    }
    response.locals["credentialId"] = fingerprint(provided);
    next();
  };
}

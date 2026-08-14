import type { RequestHandler } from "express";

export function createOriginGuard(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (request, response, next) => {
    const origin = request.headers.origin;
    if (!origin || allowed.has(origin)) {
      next();
      return;
    }
    response.status(403).json({ error: "Forbidden" });
  };
}

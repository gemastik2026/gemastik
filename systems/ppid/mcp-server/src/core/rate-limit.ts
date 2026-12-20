import type { RequestHandler } from "express";

export function createRateLimitMiddleware(options: {
  limitPerMinute: number;
  now?: () => number | undefined;
}): RequestHandler {
  const now = options.now ?? Date.now;
  const windows = new Map<string, { startedAt: number; count: number }>();
  return (_request, response, next) => {
    const key = String(response.locals["credentialId"] ?? "");
    const current = now();
    const previous = windows.get(key);
    const bucket =
      !previous || requiredValue(current) - previous.startedAt >= 60_000
        ? { startedAt: current, count: 0 }
        : previous;
    bucket.count += 1;
    windows.set(key, bucket);
    if (bucket.count > options.limitPerMinute) {
      response.status(429).json({ error: "Rate limit exceeded" });
      return;
    }
    next();
  };
}

function requiredValue<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

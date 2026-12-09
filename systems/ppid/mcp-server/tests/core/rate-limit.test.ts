import { expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { createRateLimitMiddleware } from "../../src/core/rate-limit.js";

function request(credentialId: string) {
  const locals: Record<string, unknown> = { credentialId };
  const response = {
    locals,
    statusCode: 200,
    payload: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.payload = payload;
      return this;
    },
  };
  const next = vi.fn();
  return {
    req: { headers: {} } as Request,
    res: response as unknown as Response,
    next,
    body: () => response.payload,
    status: () => response.statusCode,
  };
}

it("allows requests within the limit", () => {
  const now = 1_000_000;
  const middleware = createRateLimitMiddleware({ limitPerMinute: 3, now: () => now });
  for (let i = 0; i < 3; i++) {
    const { req, res, next } = request("cred-1");
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    next.mockClear();
  }
});

it("blocks the 61st request in the same window", () => {
  const now = 1_000_000;
  const middleware = createRateLimitMiddleware({ limitPerMinute: 60, now: () => now });
  for (let i = 0; i < 60; i++) {
    const { req, res, next } = request("cred-1");
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    next.mockClear();
  }
  const { req, res, next, body, status } = request("cred-1");
  middleware(req, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(status()).toBe(429);
  expect(body()).toEqual({ error: "Rate limit exceeded" });
});

it("gives two credentials independent counters", () => {
  const now = 1_000_000;
  const middleware = createRateLimitMiddleware({ limitPerMinute: 2, now: () => now });
  for (let i = 0; i < 2; i++) {
    const { req, res, next } = request("cred-1");
    middleware(req, res, next);
    expect(next).toHaveBeenCalled();
    next.mockClear();
  }
  const blocked = request("cred-1");
  middleware(blocked.req, blocked.res, blocked.next);
  expect(blocked.next).not.toHaveBeenCalled();
  expect(blocked.status()).toBe(429);

  const allowed = request("cred-2");
  middleware(allowed.req, allowed.res, allowed.next);
  expect(allowed.next).toHaveBeenCalled();
  expect(allowed.status()).toBe(200);
});

it("resets the window after 60 seconds", () => {
  let now = 1_000_000;
  const middleware = createRateLimitMiddleware({ limitPerMinute: 1, now: () => now });
  const { req: r1, res: res1, next: n1 } = request("cred-1");
  middleware(r1, res1, n1);
  expect(n1).toHaveBeenCalled();

  now += 60_001;
  const { req: r2, res: res2, next: n2 } = request("cred-1");
  middleware(r2, res2, n2);
  expect(n2).toHaveBeenCalled();
});

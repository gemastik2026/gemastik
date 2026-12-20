import { expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { createAuthMiddleware } from "../../src/core/auth.js";

const activeToken = "a".repeat(32);
const nextToken = "b".repeat(32);

function request(authorization?: string) {
  const locals: Record<string, unknown> = {};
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
    req: { headers: authorization ? { authorization } : {} } as Request,
    res: response as unknown as Response,
    next,
    locals: () => locals,
    body: () => response.payload,
    status: () => response.statusCode,
  };
}

it.each([activeToken, nextToken])("accepts configured overlap token", (candidate) => {
  const { req, res, next, locals } = request(`Bearer ${candidate}`);
  createAuthMiddleware([activeToken, nextToken])(req, res, next);
  expect(next).toHaveBeenCalledOnce();
  expect(locals()["credentialId"]).toMatch(/^[a-f0-9]{16}$/);
});

it.each([undefined, "Basic abc", `Bearer ${"z".repeat(32)}`])(
  "returns the same generic 401 for %s",
  (authorization) => {
    const { req, res, next, body, status } = request(authorization);
    createAuthMiddleware([activeToken, nextToken])(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(status()).toBe(401);
    expect(body()).toEqual({ error: "Unauthorized" });
  },
);

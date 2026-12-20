import { expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { createOriginGuard } from "../../src/core/origin.js";

function request(origin?: string) {
  const headers: Record<string, string | string[] | undefined> = {};
  if (origin !== undefined) headers["origin"] = origin;
  const response = {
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
    req: { headers } as Request,
    res: response as unknown as Response,
    next,
    body: () => response.payload,
    status: () => response.statusCode,
  };
}

it("allows requests without an Origin header", () => {
  const { req, res, next } = request();
  createOriginGuard(["https://app.example.com"])(req, res, next);
  expect(next).toHaveBeenCalled();
});

it("allows requests from an allowlisted origin", () => {
  const { req, res, next } = request("https://app.example.com");
  createOriginGuard(["https://app.example.com"])(req, res, next);
  expect(next).toHaveBeenCalled();
});

it("blocks requests from a non-allowlisted origin", () => {
  const { req, res, next, body, status } = request("https://evil.com");
  createOriginGuard(["https://app.example.com"])(req, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(status()).toBe(403);
  expect(body()).toEqual({ error: "Forbidden" });
});

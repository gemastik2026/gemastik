import { describe, expect, it } from "vitest";
import type { Request, Response, NextFunction } from "express";
import { createAuthMiddleware } from "../../src/core/auth.js";

function createMockReqRes(token?: string, headerName = "authorization") {
  const headers: Record<string, string | string[] | undefined> = {};
  if (token !== undefined) {
    headers[headerName] = token;
  }
  const res = {
    _statusCode: 200,
    _body: null as unknown,
    status(code: number) {
      this._statusCode = code;
      return this;
    },
    json(data: unknown) {
      this._body = data;
      return this;
    },
  };
  return {
    req: { headers } as unknown as Request,
    res: res as unknown as Response,
    _statusCode: () => (res as unknown as { _statusCode: number })._statusCode,
    _body: () => (res as unknown as { _body: unknown })._body,
  };
}

describe("createAuthMiddleware", () => {
  const internalToken = "x".repeat(32);
  const middleware = createAuthMiddleware(internalToken);

  it("passes valid bearer token to next()", () => {
    const { req, res } = createMockReqRes(`Bearer ${internalToken}`);
    let nextCalled = false;
    const next: NextFunction = () => {
      nextCalled = true;
    };
    middleware(req, res, next);
    expect(nextCalled).toBe(true);
  });

  it("returns 401 for missing authorization header", () => {
    const { req, res, _statusCode, _body } = createMockReqRes();
    let nextCalled = false;
    const next: NextFunction = () => {
      nextCalled = true;
    };
    middleware(req, res, next);
    expect(nextCalled).toBe(false);
    expect(_statusCode()).toBe(401);
    expect(_body()).toEqual({ error: "Unauthorized" });
  });

  it("returns 401 for wrong token", () => {
    const { req, res, _statusCode } = createMockReqRes(`Bearer ${"y".repeat(32)}`);
    let nextCalled = false;
    const next: NextFunction = () => {
      nextCalled = true;
    };
    middleware(req, res, next);
    expect(nextCalled).toBe(false);
    expect(_statusCode()).toBe(401);
  });

  it("returns 401 for token without Bearer prefix", () => {
    const { req, res, _statusCode } = createMockReqRes(internalToken);
    let nextCalled = false;
    const next: NextFunction = () => {
      nextCalled = true;
    };
    middleware(req, res, next);
    expect(nextCalled).toBe(false);
    expect(_statusCode()).toBe(401);
  });

  it("returns 401 for empty bearer token", () => {
    const { req, res, _statusCode } = createMockReqRes("Bearer ");
    let nextCalled = false;
    const next: NextFunction = () => {
      nextCalled = true;
    };
    middleware(req, res, next);
    expect(nextCalled).toBe(false);
    expect(_statusCode()).toBe(401);
  });

  it("handles whitespace around token value", () => {
    const { req, res } = createMockReqRes(`Bearer  ${internalToken}  `);
    let nextCalled = false;
    const next: NextFunction = () => {
      nextCalled = true;
    };
    middleware(req, res, next);
    expect(nextCalled).toBe(true);
  });
});

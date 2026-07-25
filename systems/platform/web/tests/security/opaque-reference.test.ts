import { describe, expect, it } from "vitest";
import { createOpaqueReference, consumeOpaqueReference } from "@/lib/gov-agent/attachments/opaque-reference";

describe("OpaqueReference", () => {
  it("creates and consumes a valid token", async () => {
    const secret = Buffer.from("a".repeat(64), "hex");
    const token = await createOpaqueReference({
      attachmentId: "att-1",
      operation: "register:complaint",
      audience: "internal-adapter",
      hmacSecret: secret,
    });

    expect(token).toBeDefined();
    expect(token.refId).toMatch(/^[0-9a-f-]+$/);
    expect(token.token).toBeTruthy();
    expect(token.expiresAt).toBeTruthy();

    const consumed = await consumeOpaqueReference({
      token: token.token,
      expectedAudience: "internal-adapter",
      hmacSecret: secret,
    });

    expect(consumed).toBeDefined();
    expect(consumed!.attachmentId).toBe("att-1");
    expect(consumed!.operation).toBe("register:complaint");
  });

  it("rejects token with wrong audience", async () => {
    const secret = Buffer.from("a".repeat(64), "hex");
    const token = await createOpaqueReference({
      attachmentId: "att-1",
      operation: "register:complaint",
      audience: "internal-adapter",
      hmacSecret: secret,
    });

    const consumed = await consumeOpaqueReference({
      token: token.token,
      expectedAudience: "other-adapter",
      hmacSecret: secret,
    });

    expect(consumed).toBeNull();
  });

  it("rejects token with wrong HMAC secret", async () => {
    const secret = Buffer.from("a".repeat(64), "hex");
    const wrong = Buffer.from("b".repeat(64), "hex");

    const token = await createOpaqueReference({
      attachmentId: "att-1",
      operation: "register:complaint",
      audience: "internal-adapter",
      hmacSecret: secret,
    });

    const consumed = await consumeOpaqueReference({
      token: token.token,
      expectedAudience: "internal-adapter",
      hmacSecret: wrong,
    });

    expect(consumed).toBeNull();
  });

  it("rejects expired token", async () => {
    const secret = Buffer.from("a".repeat(64), "hex");
    const token = await createOpaqueReference({
      attachmentId: "att-1",
      operation: "register:complaint",
      audience: "internal-adapter",
      hmacSecret: secret,
      nowOverride: new Date(Date.now() - 6 * 60 * 1000),
    });

    const consumed = await consumeOpaqueReference({
      token: token.token,
      expectedAudience: "internal-adapter",
      hmacSecret: secret,
    });

    expect(consumed).toBeNull();
  });

  it("rejects already-consumed token (use limit 1)", async () => {
    const secret = Buffer.from("a".repeat(64), "hex");
    const token = await createOpaqueReference({
      attachmentId: "att-1",
      operation: "register:complaint",
      audience: "internal-adapter",
      hmacSecret: secret,
    });

    const first = await consumeOpaqueReference({
      token: token.token,
      expectedAudience: "internal-adapter",
      hmacSecret: secret,
    });
    expect(first).toBeDefined();

    const second = await consumeOpaqueReference({
      token: token.token,
      expectedAudience: "internal-adapter",
      hmacSecret: secret,
    });
    expect(second).toBeNull();
  });

  it("rejects malformed token", async () => {
    const secret = Buffer.from("a".repeat(64), "hex");
    const consumed = await consumeOpaqueReference({
      token: "not-a-valid-token-format",
      expectedAudience: "internal-adapter",
      hmacSecret: secret,
    });
    expect(consumed).toBeNull();
  });

  it("token expiry is 5 minutes by default", async () => {
    const secret = Buffer.from("a".repeat(64), "hex");
    const before = Date.now();
    const token = await createOpaqueReference({
      attachmentId: "att-1",
      operation: "register:complaint",
      audience: "internal-adapter",
      hmacSecret: secret,
    });
    const after = Date.now();

    const expiry = new Date(token.expiresAt).getTime();
    expect(expiry - before).toBeGreaterThanOrEqual(4 * 60 * 1000);
    expect(expiry - after).toBeLessThanOrEqual(6 * 60 * 1000);
  });
});

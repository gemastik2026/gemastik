import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("server-only", () => ({}));

const mockKey = Buffer.from("a".repeat(32)).toString("base64");

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "a".repeat(40),
    SUPABASE_SECRET_KEY: "a".repeat(40),
    APP_URL: "http://localhost:3000",
    GOV_AGENT_INSTITUTION_SLUG: "test",
    GOV_AGENT_AGENT_NAME: "test",
    MCP_CREDENTIAL_KEY_BASE64: Buffer.from("b".repeat(32)).toString("base64"),
    GOV_AGENT_COOKIE_HASH_KEY: mockKey,
    GOV_AGENT_TRUSTED_IP_HEADER: "x-real-ip",
  }),
}));

function hmac(value: string): string {
  return createHmac("sha256", Buffer.from(mockKey, "base64")).update(value).digest("hex");
}

// ---------------------------------------------------------------------------
// http.ts helpers
// ---------------------------------------------------------------------------
describe("http.ts helpers", () => {
  describe("getBindingCookie", () => {
    it("returns null when no __Host-gov-agent cookie", async () => {
      const { getBindingCookie } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost");
      expect(getBindingCookie(req)).toBeNull();
    });

    it("returns HMAC-SHA256 hex of cookie value", async () => {
      const { getBindingCookie } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost", {
        headers: { cookie: "__Host-gov-agent=test-binding-token" },
      });
      expect(getBindingCookie(req)).toBe(hmac("test-binding-token"));
    });

    it("returns null for empty cookie value", async () => {
      const { getBindingCookie } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost", {
        headers: { cookie: "__Host-gov-agent=" },
      });
      expect(getBindingCookie(req)).toBeNull();
    });
  });

  describe("setBindingCookie", () => {
    it("sets __Host-gov-agent cookie on the response", async () => {
      const { setBindingCookie } = await import("@/lib/gov-agent/http");
      const res = NextResponse.json({});
      setBindingCookie(res);
      const cookie = res.cookies.get("__Host-gov-agent");
      expect(cookie).toBeDefined();
      expect(cookie!.name).toBe("__Host-gov-agent");
      expect(cookie!.value.length).toBeGreaterThan(0);
    });

    it("returns a 64-char hex HMAC-SHA256 binding hash", async () => {
      const { setBindingCookie } = await import("@/lib/gov-agent/http");
      const res = NextResponse.json({});
      const hash = setBindingCookie(res);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it("sets cookie with secure + httpOnly + sameSite lax + path / + maxAge 86400", async () => {
      const { setBindingCookie } = await import("@/lib/gov-agent/http");
      const res = NextResponse.json({});
      setBindingCookie(res);
      const cookie = res.cookies.get("__Host-gov-agent");
      expect(cookie).toBeDefined();
      expect(cookie!.httpOnly).toBe(true);
      expect(cookie!.secure).toBe(true);
      expect(cookie!.sameSite).toBe("lax");
      expect(cookie!.path).toBe("/");
      expect(cookie!.maxAge).toBe(86400);
    });
  });

  describe("clearBindingCookie", () => {
    it("clears __Host-gov-agent cookie", async () => {
      const { clearBindingCookie } = await import("@/lib/gov-agent/http");
      const res = NextResponse.json({});
      res.cookies.set("__Host-gov-agent", "something");
      clearBindingCookie(res);
      const cookie = res.cookies.get("__Host-gov-agent");
      expect(cookie!.value).toBe("");
      expect(cookie!.expires).toBeDefined();
      const expires =
        cookie!.expires instanceof Date ? cookie!.expires : new Date(cookie!.expires!);
      expect(expires.getTime()).toBeLessThan(Date.now());
    });
  });

  describe("checkOrigin", () => {
    it("passes when Origin matches APP_URL origin", async () => {
      const { checkOrigin } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost", {
        headers: { origin: "http://localhost:3000" },
      });
      expect(() => {
        checkOrigin(req);
      }).not.toThrow();
    });

    it("throws when Origin does not match APP_URL origin", async () => {
      const { checkOrigin } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost", {
        headers: { origin: "https://evil.com" },
      });
      expect(() => {
        checkOrigin(req);
      }).toThrow("ORIGIN_REJECTED");
    });

    it("throws when Origin is missing in non-test", async () => {
      const { checkOrigin } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost");
      expect(() => {
        checkOrigin(req);
      }).toThrow("ORIGIN_REJECTED");
    });
  });

  describe("getClientIp", () => {
    it("reads IP from GOV_AGENT_TRUSTED_IP_HEADER", async () => {
      const { getClientIp } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost", {
        headers: { "x-real-ip": "192.168.1.1" },
      });
      expect(getClientIp(req)).toBe("192.168.1.1");
    });

    it("returns null when trusted header is not present", async () => {
      const { getClientIp } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost");
      expect(getClientIp(req)).toBeNull();
    });
  });

  describe("parseRequestBody", () => {
    it("parses valid JSON body", async () => {
      const { parseRequestBody } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ foo: "bar" }),
      });
      await expect(parseRequestBody(req)).resolves.toEqual({ foo: "bar" });
    });

    it("rejects non-JSON content-type", async () => {
      const { parseRequestBody } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "hello",
      });
      await expect(parseRequestBody(req)).rejects.toThrow("INVALID_CONTENT_TYPE");
    });

    it("rejects body over 16 KiB", async () => {
      const { parseRequestBody } = await import("@/lib/gov-agent/http");
      const large = "x".repeat(16385);
      const req = new NextRequest("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: large }),
      });
      await expect(parseRequestBody(req)).rejects.toThrow("REQUEST_TOO_LARGE");
    });

    it("rejects invalid JSON", async () => {
      const { parseRequestBody } = await import("@/lib/gov-agent/http");
      const req = new NextRequest("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{invalid json}",
      });
      await expect(parseRequestBody(req)).rejects.toThrow("INVALID_JSON");
    });
  });
});

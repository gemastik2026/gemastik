import { describe, expect, it } from "vitest";
import { type AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/server";
import { createPpidMcpRuntime } from "../../src/core/runtime.js";
import { createLogger } from "../../src/core/log.js";

describe("createPpidMcpRuntime", () => {
  const logger = createLogger("error");
  const token = "x".repeat(32);

  function createRuntime(overrides: Partial<Parameters<typeof createPpidMcpRuntime>[0]> = {}) {
    return createPpidMcpRuntime({
      createServer: () => {
        try {
          const server = new McpServer({ name: "runtime-test", version: "1.0.0" });
          server.registerTool("greet", { description: "A greeting tool" }, () => ({
            content: [{ type: "text" as const, text: "hello" }],
          }));
          return Promise.resolve(server);
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      },
      readiness: () => Promise.resolve(true),
      accessTokens: [token],
      rateLimitPerMinute: 1000,
      allowedOrigins: [],
      logger,
      ...overrides,
    });
  }

  it("serves healthz", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ status: "ok" });
    } finally {
      await runtime.close();
    }
  });

  it("serves readyz when upstream is ready", async () => {
    const runtime = createRuntime({ readiness: () => Promise.resolve(true) });
    const server = await runtime.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/readyz`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ status: "ready" });
    } finally {
      await runtime.close();
    }
  });

  it("serves readyz 503 when upstream is unavailable", async () => {
    const runtime = createRuntime({ readiness: () => Promise.resolve(false) });
    const server = await runtime.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/readyz`);
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toEqual({ status: "unavailable" });
    } finally {
      await runtime.close();
    }
  });

  it("keeps liveness healthy while readiness reports upstream unavailable", async () => {
    const runtime = createRuntime({ readiness: () => Promise.resolve(false) });
    const server = await runtime.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      await expect(fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.status)).resolves.toBe(
        200,
      );
      await expect(fetch(`http://127.0.0.1:${port}/readyz`).then((r) => r.status)).resolves.toBe(
        503,
      );
    } finally {
      await runtime.close();
    }
  });

  it("returns 401 for unauthenticated mcp request", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(401);
    } finally {
      await runtime.close();
    }
  });

  it("accepts valid auth token on mcp request", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    } finally {
      await runtime.close();
    }
  });

  it("returns 404 for unknown mcp subpath", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp/unknown`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(404);
    } finally {
      await runtime.close();
    }
  });

  it("returns 400 for non-initialize first request", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
      });
      expect(res.status).toBe(400);
    } finally {
      await runtime.close();
    }
  });

  it("gracefully shuts down", async () => {
    const runtime = createRuntime();
    const httpServer = await runtime.listen(0);
    const port = (httpServer.address() as AddressInfo).port;

    const fetchPromise = fetch(`http://127.0.0.1:${port}/healthz`);
    const res = await fetchPromise;
    expect(res.status).toBe(200);

    await runtime.close(1000);

    try {
      await fetch(`http://127.0.0.1:${port}/healthz`, {
        signal: AbortSignal.timeout(500),
      });
    } catch {}
  });
});

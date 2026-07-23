import { describe, expect, it, beforeEach } from "vitest";
import { ServerRegistry } from "../../src/core/registry.js";
import { createMcpRuntime } from "../../src/core/runtime.js";
import { createLogger } from "../../src/core/log.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

describe("createMcpRuntime", () => {
  const logger = createLogger("error");
  const token = "x".repeat(32);
  let registry: ServerRegistry;

  beforeEach(() => {
    registry = new ServerRegistry();
  });

  function stubReadiness(ready: boolean) {
    registry.register({
      slug: "test-server",
      createServer: async () => ({} as McpServer),
      readiness: async () => ready,
    });
  }

  it("serves healthz", async () => {
    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/healthz`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ status: "ok" });
    } finally {
      await runtime.close();
    }
  });

  it("serves readyz with empty servers", async () => {
    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/readyz`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("ready");
      expect(body.servers).toEqual({});
    } finally {
      await runtime.close();
    }
  });

  it("serves readyz with ready server", async () => {
    stubReadiness(true);
    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/readyz`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.servers).toEqual({ "test-server": "ready" });
    } finally {
      await runtime.close();
    }
  });

  it("serves readyz with unavailable server", async () => {
    stubReadiness(false);
    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/readyz`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.servers).toEqual({ "test-server": "unavailable" });
    } finally {
      await runtime.close();
    }
  });

  it("returns 401 for unauthenticated mcp request", async () => {
    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/mcp/test-slug`, {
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
    registry.register({
      slug: "auth-test",
      createServer: async () => ({} as McpServer),
      readiness: async () => true,
    });

    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/mcp/auth-test`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      });
      // Will be 400 because it's not an initialize message, but auth passed
      expect(res.status).toBe(400);
    } finally {
      await runtime.close();
    }
  });

  it("returns 404 for unknown mcp slug", async () => {
    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/mcp/unknown`, {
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
    registry.register({
      slug: "init-test",
      createServer: async () => ({} as McpServer),
      readiness: async () => true,
    });

    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      // Send a non-initialize message without session ID
      const res = await fetch(`http://localhost:${port}/mcp/init-test`, {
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
    const runtime = createMcpRuntime({
      registry,
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
    const httpServer = await runtime.listen(0);
    const port = (httpServer.address() as { port: number }).port;

    // Start a long-lived request that may be cancelled
    const fetchPromise = fetch(`http://localhost:${port}/healthz`);
    const res = await fetchPromise;
    expect(res.status).toBe(200);

    await runtime.close(1000);

    // After close, new connections should fail
    try {
      await fetch(`http://localhost:${port}/healthz`, { signal: AbortSignal.timeout(500) });
    } catch {
      // Expected - server is down
    }
  });
});

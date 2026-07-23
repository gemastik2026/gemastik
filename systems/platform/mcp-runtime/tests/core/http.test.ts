import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ServerRegistry } from "../../src/core/registry.js";
import { createMcpRuntime } from "../../src/core/runtime.js";
import { createLogger } from "../../src/core/log.js";

describe("MCP HTTP endpoints", () => {
  const token = "x".repeat(32);
  const logger = createLogger("error");

  function createRuntime() {
    return createMcpRuntime({
      registry: new ServerRegistry(),
      internalToken: token,
      requestTimeoutMs: 30000,
      logger,
    });
  }

  it("healthz returns 200 and ok status", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/healthz`);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-powered-by")).toBeNull();
      const body = await res.json();
      expect(body).toEqual({ status: "ok" });
    } finally {
      await runtime.close();
    }
  });

  it("readyz returns 200 with server statuses", async () => {
    const registry = new ServerRegistry();
    registry.register({
      slug: "svc-a",
      createServer: async () => ({} as McpServer),
      readiness: async () => true,
    });
    registry.register({
      slug: "svc-b",
      createServer: async () => ({} as McpServer),
      readiness: async () => false,
    });
    registry.register({
      slug: "svc-c",
      createServer: async () => ({} as McpServer),
      readiness: async () => {
        throw new Error("boom");
      },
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
      const res = await fetch(`http://localhost:${port}/readyz`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("ready");
      expect(body.servers).toEqual({
        "svc-a": "ready",
        "svc-b": "unavailable",
        "svc-c": "unavailable",
      });
    } finally {
      await runtime.close();
    }
  });

  it("mcp POST requires auth", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/mcp/any`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      expect(res.status).toBe(401);
    } finally {
      await runtime.close();
    }
  });

  it("mcp POST with wrong auth returns 401", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/mcp/any`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer wrong-token-that-is-at-least-32chars!",
        },
      });
      expect(res.status).toBe(401);
    } finally {
      await runtime.close();
    }
  });

  it("mcp POST to unknown slug returns 404", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://localhost:${port}/mcp/nonexistent`, {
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

  it("mcp POST without session id and non-initialize returns 400", async () => {
    const registry = new ServerRegistry();
    registry.register({
      slug: "test-tool",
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
      const res = await fetch(`http://localhost:${port}/mcp/test-tool`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("First request must be initialize");
    } finally {
      await runtime.close();
    }
  });

  it("mcp POST with fake session id returns 404", async () => {
    const registry = new ServerRegistry();
    registry.register({
      slug: "test-tool",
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
      const res = await fetch(`http://localhost:${port}/mcp/test-tool`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "mcp-session-id": "00000000-0000-0000-0000-000000000000",
        },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(404);
    } finally {
      await runtime.close();
    }
  });
});

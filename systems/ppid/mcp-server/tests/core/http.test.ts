import { describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { createPpidMcpRuntime } from "../../src/core/runtime.js";
import { createLogger } from "../../src/core/log.js";

function listeningPort(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Server tidak memiliki port");
  }
  return String(address.port);
}

async function responseJson(response: Response): Promise<unknown> {
  return z.unknown().parse(JSON.parse(await response.text()));
}

describe("MCP HTTP endpoints", () => {
  const token = "x".repeat(32);
  const logger = createLogger("error");
  const greeting = { type: "text", text: "hello" } satisfies { type: "text"; text: string };

  function createRuntime(overrides: Partial<Parameters<typeof createPpidMcpRuntime>[0]> = {}) {
    return createPpidMcpRuntime({
      createServer: () =>
        Promise.resolve().then(() => {
          const server = new McpServer({ name: "runtime-test", version: "1.0.0" });
          server.registerTool("greet", { description: "A greeting tool" }, () => ({
            content: [greeting],
          }));
          return server;
        }),
      readiness: () => Promise.resolve(true),
      accessTokens: [token],
      rateLimitPerMinute: 1000,
      allowedOrigins: [],
      logger,
      ...overrides,
    });
  }

  it("healthz returns 200 and ok status", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = listeningPort(server);

    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-powered-by")).toBeNull();
      const body = z.object({ status: z.string() }).parse(await responseJson(res));
      expect(body).toEqual({ status: "ok" });
    } finally {
      await runtime.close();
    }
  });

  it("initializes, pings, and lists tools at canonical /mcp", async () => {
    const runtime = createRuntime();
    const httpServer = await runtime.listen(0);
    const port = listeningPort(httpServer);
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: "runtime-test", version: "1.0.0" });
    try {
      await client.connect(transport);
      await expect(client.ping()).resolves.toEqual({});
      const listed = await client.listTools();
      expect(Array.isArray(listed.tools)).toBe(true);
    } finally {
      await client.close();
      await runtime.close();
    }
  });

  it("does not retain /mcp/ppid", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = listeningPort(server);

    try {
      const response = await fetch(`http://127.0.0.1:${port}/mcp/ppid`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      });
      expect(response.status).toBe(404);
    } finally {
      await runtime.close();
    }
  });

  it("mcp POST requires auth", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = listeningPort(server);

    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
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
    const port = listeningPort(server);

    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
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

  it("mcp POST without session id and non-initialize returns 400", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = listeningPort(server);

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
      const body = z.object({ error: z.string() }).parse(await responseJson(res));
      expect(body.error).toBe("First request must be initialize");
    } finally {
      await runtime.close();
    }
  });

  it("mcp POST with fake session id returns 404", async () => {
    const runtime = createRuntime();
    const server = await runtime.listen(0);
    const port = listeningPort(server);

    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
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

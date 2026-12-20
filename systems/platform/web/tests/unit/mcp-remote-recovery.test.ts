import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { describe, expect, it, vi, beforeAll, afterAll } from "vitest";
import { z } from "zod";
import express from "express";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { checkMcpConnection, callMcpTool } from "@/lib/mcp/gateway";
import type { McpConnectionSecret } from "@/lib/mcp/types";

beforeAll(() => {
  vi.stubEnv("NODE_ENV", "development");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

async function startMcpServer(port?: number) {
  const app = express();
  app.use(express.json());
  const sessions = new Map<
    string,
    { server: McpServer; transport: NodeStreamableHTTPServerTransport }
  >();

  app.all("/mcp", async (req, res) => {
    const sessionHeader = req.headers["mcp-session-id"];
    const sessionId = typeof sessionHeader === "string" ? sessionHeader : undefined;
    const active = sessionId ? sessions.get(sessionId) : undefined;
    if (active) {
      await active.transport.handleRequest(req, res, req.body);
      return;
    }
    if (sessionId) {
      res.sendStatus(404);
      return;
    }
    if (req.method !== "POST" || !hasInitializeMethod(req.body)) {
      res.sendStatus(400);
      return;
    }

    const server = new McpServer({ name: "test", version: "1.0.0" });
    server.registerTool(
      "test_tool",
      {
        description: "A test tool",
        inputSchema: z.object({}),
      },
      () => Promise.resolve({ content: [{ type: "text", text: "OK" }] }),
    );
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      enableJsonResponse: true,
      onsessionclosed: async (id) => {
        const active = sessions.get(id);
        sessions.delete(id);
        await active?.server.close();
      },
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    if (transport.sessionId) sessions.set(transport.sessionId, { server, transport });
  });

  const httpServer = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(port ?? 0, "127.0.0.1", () => {
      resolve(s);
    });
    s.once("error", reject);
  });
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("no address");

  return {
    port: address.port,
    close: async () => {
      for (const [, session] of sessions) {
        await session.server.close().catch(() => {});
      }
      sessions.clear();
      await new Promise<void>((res) =>
        httpServer.close(() => {
          res();
        }),
      );
    },
  };
}

function hasInitializeMethod(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  return "method" in value && value.method === "initialize";
}

function makeConnection(endpoint: string, id = "test-1"): McpConnectionSecret {
  return {
    ownerScope: "institution",
    id,
    institutionId: "test-inst",
    endpoint,
    referenceAdapter: true,
    authType: "none",
    encryptedCredential: null,
    credentialIv: null,
    credentialTag: null,
  };
}

describe("MCP remote recovery", () => {
  it("recovers from an endpoint outage without restart", async () => {
    const ppid = await startMcpServer();
    const ppidConnection = makeConnection(`http://127.0.0.1:${String(ppid.port)}/mcp`);

    expect((await checkMcpConnection(ppidConnection)).status).toBe("healthy");

    const other = await startMcpServer();
    const otherConnection = makeConnection(`http://127.0.0.1:${String(other.port)}/mcp`, "test-2");

    expect((await checkMcpConnection(otherConnection)).status).toBe("healthy");
    const otherToolResult = await callMcpTool(otherConnection, "test_tool", {}, false);
    expect(otherToolResult.status).toBe("success");

    await ppid.close();
    expect((await checkMcpConnection(ppidConnection)).status).toBe("unhealthy");
    expect((await checkMcpConnection(otherConnection)).status).toBe("healthy");

    const toolResult = await callMcpTool(ppidConnection, "test_tool", {}, false);
    expect(toolResult.status).toBe("error");
    expect(toolResult.error).toBe("MCP request failed");
    expect(toolResult.error).not.toMatch(/record.*(not found|tidak ditemukan)/i);

    const ppid2 = await startMcpServer(ppid.port);
    expect(ppid2.port).toBe(ppid.port);
    expect((await checkMcpConnection(ppidConnection)).status).toBe("healthy");

    await ppid2.close();
    await other.close();
  });
});

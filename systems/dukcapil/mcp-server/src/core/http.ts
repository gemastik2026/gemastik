import { Router, json } from "express";
import { type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { randomUUID } from "node:crypto";
import type { Logger } from "./log.js";

type Session = {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  abortController: AbortController;
  inFlight: number;
};
export function createMcpHttpHandler(options: {
  createServer(): Promise<McpServer>;
  logger: Logger;
}) {
  const sessions = new Map<string, Session>();
  const router = Router();
  let accepting = true;
  router.use(json({ limit: "24mb" }));
  router.post("/", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (sessionId) {
      const stored = sessions.get(sessionId);
      if (!stored) {
        res.status(404).json({ error: "Session not found" });
        return;
      }
      stored.inFlight++;
      try {
        await stored.transport.handleRequest(req, res, req.body);
      } catch {
        options.logger({ event: "sessionError", sessionIdHash: sessionId.slice(0, 8) });
      } finally {
        stored.inFlight--;
      }
      return;
    }
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || body.jsonrpc !== "2.0" || body.method !== "initialize") {
      res.status(400).json({ error: "First request must be initialize" });
      return;
    }
    if (!accepting) {
      res.status(503).json({ error: "Service shutting down" });
      return;
    }
    let server: McpServer;
    try {
      server = await options.createServer();
    } catch {
      res.status(500).json({ error: "Failed to create server" });
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      await server.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
      res.status(500).json({ error: "Failed to handle request" });
      return;
    }
    const newSessionId = transport.sessionId;
    if (newSessionId) {
      const session: Session = {
        server,
        transport,
        abortController: new AbortController(),
        inFlight: 0,
      };
      sessions.set(newSessionId, session);
      transport.onclose = () => {
        sessions.delete(newSessionId);
        options.logger({ event: "sessionClosed", sessionIdHash: newSessionId.slice(0, 8) });
      };
      options.logger({ event: "sessionOpened", sessionIdHash: newSessionId.slice(0, 8) });
    }
  });
  router.get("/", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const stored = sessionId ? sessions.get(sessionId) : undefined;
    if (!sessionId || !stored) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    stored.inFlight++;
    try {
      await stored.transport.handleRequest(req, res, req.body);
    } catch {
      options.logger({ event: "sessionError", sessionIdHash: sessionId.slice(0, 8) });
    } finally {
      stored.inFlight--;
    }
  });
  router.delete("/", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const stored = sessionId ? sessions.get(sessionId) : undefined;
    if (!sessionId || !stored) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    try {
      await stored.transport.handleRequest(req, res, req.body);
    } catch {
      options.logger({ event: "sessionError", sessionIdHash: sessionId.slice(0, 8) });
    }
  });
  return {
    router,
    sessionCount: () => sessions.size,
    async drain(graceMs: number) {
      accepting = false;
      const deadline = Date.now() + graceMs;
      while (
        [...sessions.values()].some((session) => session.inFlight > 0) &&
        Date.now() < deadline
      )
        await new Promise((resolve) => setTimeout(resolve, 25));
      await Promise.all(
        [...sessions.values()].map(async (session) => {
          session.abortController.abort();
          await session.transport.close().catch(() => undefined);
          await session.server.close().catch(() => undefined);
        }),
      );
      sessions.clear();
    },
  };
}

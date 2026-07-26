import { Router, json } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "./log.js";

type Session = {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  abortController: AbortController;
  inFlight: number;
};

export type McpHttpHandlerOptions = {
  createServer(): Promise<McpServer>;
  logger: Logger;
};

export type McpHttpHandler = {
  router: Router;
  drain(graceMs: number): Promise<void>;
  sessionCount(): number;
};

export function createMcpHttpHandler(options: McpHttpHandlerOptions): McpHttpHandler {
  const sessions = new Map<string, Session>();
  const router = Router();
  let accepting = true;

  // The create-information-request tool can carry a required KTP and an
  // optional TOR as base64. Their decoded limits are 5 MiB and 10 MiB, so the
  // JSON transport needs room for base64 expansion and the ordinary form
  // fields. Validation in the tool and PPID API still enforces the per-file
  // limits.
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
        await stored.transport.handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, req.body);
      } catch {
        options.logger({
          event: "sessionError",
          sessionIdHash: sessionId.slice(0, 8),
        });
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

    const ac = new AbortController();
    let server: McpServer;
    try {
      server = await options.createServer();
    } catch {
      res.status(500).json({ error: "Failed to create server" });
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
    });

    try {
      await server.connect(transport);
    } catch {
      await server.close();
      res.status(500).json({ error: "Failed to connect transport" });
      return;
    }

    try {
      await transport.handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, body);
    } catch {
      await server.close();
      await transport.close();
      res.status(500).json({ error: "Failed to handle request" });
      return;
    }

    if (transport.sessionId) {
      const session: Session = { server, transport, abortController: ac, inFlight: 0 };
      sessions.set(transport.sessionId, session);
      transport.onclose = () => {
        sessions.delete(transport.sessionId!);
        options.logger({
          event: "sessionClosed",
          sessionIdHash: transport.sessionId!.slice(0, 8),
        });
      };
      options.logger({
        event: "sessionOpened",
        sessionIdHash: transport.sessionId.slice(0, 8),
      });
    }
  });

  router.get("/", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    const stored = sessions.get(sessionId);
    if (!stored) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    stored.inFlight++;
    try {
      await stored.transport.handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, req.body);
    } catch {
      options.logger({
        event: "sessionError",
        sessionIdHash: sessionId.slice(0, 8),
      });
    } finally {
      stored.inFlight--;
    }
  });

  router.delete("/", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    const stored = sessions.get(sessionId);
    if (!stored) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    stored.inFlight++;
    try {
      await stored.transport.handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, req.body);
    } catch {
      options.logger({
        event: "sessionError",
        sessionIdHash: sessionId.slice(0, 8),
      });
    } finally {
      stored.inFlight--;
    }
  });

  async function drain(graceMs: number): Promise<void> {
    accepting = false;
    const deadline = Date.now() + graceMs;
    while (
      [...sessions.values()].some((session) => session.inFlight > 0) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await Promise.all(
      [...sessions.values()].map(async (session) => {
        session.abortController.abort();
        await session.transport.close().catch(() => undefined);
        await session.server.close().catch(() => undefined);
      }),
    );
    sessions.clear();
  }

  function sessionCount(): number {
    return sessions.size;
  }

  return { router, drain, sessionCount };
}

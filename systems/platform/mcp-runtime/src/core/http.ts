import { Router, json } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { randomUUID } from "node:crypto";
import type { ServerRegistry } from "./registry.js";
import type { Logger } from "./log.js";

type SessionStore = Record<
  string,
  {
    server: McpServer;
    transport: StreamableHTTPServerTransport;
    abortController: AbortController;
  }
>;

export type McpHttpOptions = {
  registry: ServerRegistry;
  logger: Logger;
};

export function createMcpHttpApp(options: McpHttpOptions): Router {
  const sessions: SessionStore = {};
  const router = Router();

  router.use(json({ limit: "1mb" }));

  router.post("/:slug", async (req, res) => {
    const slug = req.params["slug"] as string;
    const registration = options.registry.get(slug);
    if (!registration) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId) {
      const stored = sessions[sessionId];
      if (!stored) {
        res.status(404).json({ error: "Session not found" });
        return;
      }
      try {
        await stored.transport.handleRequest(req, res, req.body);
      } catch {
        options.logger({
          event: "sessionError",
          serverSlug: slug,
          sessionIdHash: sessionId.slice(0, 8),
        });
      }
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    if (!body || body.jsonrpc !== "2.0" || body.method !== "initialize") {
      res.status(400).json({ error: "First request must be initialize" });
      return;
    }

    const ac = new AbortController();
    let server: McpServer;
    try {
      server = await registration.createServer({ signal: ac.signal });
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
      await transport.handleRequest(req, res, body);
    } catch {
      await server.close();
      await transport.close();
      res.status(500).json({ error: "Failed to handle request" });
      return;
    }

    if (transport.sessionId) {
      sessions[transport.sessionId] = { server, transport, abortController: ac };
      transport.onclose = () => {
        delete sessions[transport.sessionId!];
      };
    }
  });

  return router;
}

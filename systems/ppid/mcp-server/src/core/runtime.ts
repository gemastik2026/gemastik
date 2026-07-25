import express from "express";
import type { Server } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createAuthMiddleware } from "./auth.js";
import { createOriginGuard } from "./origin.js";
import { createRateLimitMiddleware } from "./rate-limit.js";
import { createMcpHttpHandler } from "./http.js";
import type { Logger } from "./log.js";

export type PpidMcpRuntimeOptions = {
  createServer(): Promise<McpServer>;
  readiness(signal: AbortSignal): Promise<boolean>;
  accessTokens: readonly string[];
  rateLimitPerMinute: number;
  allowedOrigins: readonly string[];
  logger: Logger;
};

export function createPpidMcpRuntime(options: PpidMcpRuntimeOptions) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));

  app.get("/readyz", async (_req, res) => {
    const ac = new AbortController();
    const timeout = setTimeout(() => ac.abort(), 5000);
    try {
      const ready = await options.readiness(ac.signal);
      if (!ready) {
        res.status(503).json({ status: "unavailable" });
        return;
      }
      res.json({ status: "ready" });
    } finally {
      clearTimeout(timeout);
    }
  });

  const mcp = createMcpHttpHandler({
    createServer: options.createServer,
    logger: options.logger,
  });

  app.use(
    "/mcp",
    createOriginGuard(options.allowedOrigins),
    createAuthMiddleware(options.accessTokens),
    createRateLimitMiddleware({ limitPerMinute: options.rateLimitPerMinute }),
    mcp.router,
  );

  let httpServer: Server | null = null;

  return {
    app,
    listen(port: number): Promise<Server> {
      return new Promise((resolve) => {
        httpServer = app.listen(port, "0.0.0.0", () => resolve(httpServer!));
      });
    },
    async close(graceMs = 10000): Promise<void> {
      if (!httpServer) return;

      const drainPromise = mcp.drain(graceMs);

      await new Promise<void>((resolve) => {
        httpServer!.close(() => resolve());
        setTimeout(() => {
          httpServer!.closeAllConnections?.();
          resolve();
        }, graceMs);
      });

      await drainPromise;
    },
  };
}

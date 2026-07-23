import express from "express";
import type { Server } from "node:http";
import { createAuthMiddleware } from "./auth.js";
import type { Logger } from "./log.js";
import type { ServerRegistry } from "./registry.js";
import { createMcpHttpApp } from "./http.js";

export type RuntimeOptions = {
  registry: ServerRegistry;
  internalToken: string;
  requestTimeoutMs: number;
  logger: Logger;
};

export function createMcpRuntime(options: RuntimeOptions) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));
  app.get("/readyz", async (_req, res) => {
    const servers: Record<string, string> = {};
    for (const reg of options.registry.list()) {
      try {
        const ac = new AbortController();
        const timeout = setTimeout(() => ac.abort(), 5000);
        servers[reg.slug] = (await reg.readiness(ac.signal)) ? "ready" : "unavailable";
        clearTimeout(timeout);
      } catch {
        servers[reg.slug] = "unavailable";
      }
    }
    res.json({ status: "ready", servers });
  });

  const auth = createAuthMiddleware(options.internalToken);
  const mcpApp = createMcpHttpApp(options);
  app.use("/mcp", auth, mcpApp);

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
      return new Promise((resolve) => {
        httpServer!.close(() => resolve());
        setTimeout(() => {
          httpServer!.closeAllConnections?.();
          resolve();
        }, graceMs);
      });
    },
  };
}

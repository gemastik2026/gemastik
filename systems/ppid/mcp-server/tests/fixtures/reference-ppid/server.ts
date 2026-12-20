import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import path from "node:path";
import express, { type Request, type Response } from "express";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";

import { createPpidRepository } from "./repository.js";
import { registerPpidTools, type FaultConfig } from "./tools.js";

type Session = {
  server: McpServer;
  transport: NodeStreamableHTTPServerTransport;
};

type PpidServerOptions = {
  dataFile?: string | undefined;
  allowedOrigins?: Set<string> | undefined;
  faults?: FaultConfig | undefined;
};

function configuredOrigins() {
  return new Set(
    (process.env["PPID_ALLOWED_ORIGINS"] ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}

export function createPpidServer(options: PpidServerOptions = {}) {
  const app = express();
  const sessions = new Map<string, Session>();
  const repository = createPpidRepository(
    options.dataFile ?? path.resolve(".ppid-adapter-data.json"),
  );
  const allowedOrigins = options.allowedOrigins ?? configuredOrigins();
  let httpServer: Server | undefined;

  app.use((_, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  const requestIsAllowed = (request: Request, response: Response) => {
    const localPort = request.socket.localPort;
    if (localPort === undefined) {
      response.sendStatus(403);
      return false;
    }
    const port = String(localPort);
    const host = request.get("host");
    const loopbackHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!host || !loopbackHosts.has(host)) {
      response.sendStatus(403);
      return false;
    }

    const origin = request.get("origin");
    if (origin) {
      if (!allowedOrigins.has(origin)) {
        response.sendStatus(403);
        return false;
      }
      return true;
    }

    if (host !== `127.0.0.1:${port}`) {
      response.sendStatus(403);
      return false;
    }
    return true;
  };

  app.use("/mcp", (request, response, next) => {
    if (requestIsAllowed(request, response)) next();
  });
  app.use(express.json({ limit: "1mb" }));

  const createSession = async () => {
    const server = new McpServer({ name: "ppid-reference-adapter", version: "1.0.0" });
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      enableJsonResponse: true,
      onsessionclosed: async (sessionId) => {
        const active = sessions.get(sessionId);
        sessions.delete(sessionId);
        await active?.server.close();
      },
    });
    registerPpidTools(server, repository, options.faults);
    await server.connect(transport);
    return { server, transport };
  };

  app.all("/mcp", async (request, response) => {
    const sessionId = request.get("mcp-session-id");
    const active = sessionId ? sessions.get(sessionId) : undefined;
    if (active) {
      await active.transport.handleRequest(request, response, request.body);
      return;
    }
    if (sessionId) {
      response.sendStatus(404);
      return;
    }
    const body: unknown = request.body;
    if (
      request.method !== "POST" ||
      typeof body !== "object" ||
      body === null ||
      !("method" in body) ||
      body["method"] !== "initialize"
    ) {
      response.sendStatus(400);
      return;
    }

    const session = await createSession();
    await session.transport.handleRequest(request, response, request.body);
    if (session.transport.sessionId) sessions.set(session.transport.sessionId, session);
  });

  return {
    app,
    listen: (port: number) =>
      new Promise<Server>((resolve, reject) => {
        const server = app.listen(port, "127.0.0.1", () => {
          httpServer = server;
          const address = server.address();
          if (address && typeof address !== "string")
            console.info(`PPID adapter listening on 127.0.0.1:${String(address.port)}`);
          resolve(server);
        });
        server.once("error", reject);
      }),
    close: async () => {
      await Promise.all(
        [...sessions.values()].map(async (session) => {
          await session.server.close();
        }),
      );
      sessions.clear();
      const activeServer = httpServer;
      if (activeServer)
        await new Promise<void>((resolve, reject) => {
          activeServer.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
    },
  };
}

async function startFromCommandLine() {
  const port = Number.parseInt(
    process.env["PPID_ADAPTER_PORT"] ?? process.env["PPID_PORT"] ?? "3100",
    10,
  );
  const configuredDataFile = process.env["PPID_ADAPTER_DATA_FILE"]?.trim();
  const adapter = createPpidServer({
    dataFile: configuredDataFile ? path.resolve(configuredDataFile) : undefined,
  });
  await adapter.listen(port);
  const shutdown = async () => {
    console.info("PPID adapter shutting down");
    await adapter.close();
    process.exit(0);
  };
  const handleSignal = () => {
    void shutdown();
  };
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);
}

if (process.argv[1]?.endsWith("adapters/ppid/server.ts")) {
  void startFromCommandLine();
}

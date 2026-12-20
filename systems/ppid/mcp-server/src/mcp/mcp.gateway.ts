import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PpidMcpConfig } from "../core/config.js";
import { PPID_MCP_SERVER_FACTORY } from "./mcp.providers.js";

type Session = {
  server: McpServer;
  transport: NodeStreamableHTTPServerTransport;
  inFlight: number;
};

function headerValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

@Injectable()
export class McpGateway implements OnApplicationShutdown {
  private readonly sessions = new Map<string, Session>();
  private readonly logger = new Logger(McpGateway.name);
  private readonly graceMs: number;
  private accepting = true;

  constructor(
    @Inject(PPID_MCP_SERVER_FACTORY)
    private readonly createServer: () => Promise<McpServer>,
    configService: ConfigService,
  ) {
    this.graceMs = configService.getOrThrow<PpidMcpConfig>("app").shutdownGraceMs;
  }

  async handlePost(request: Request, response: Response, body: unknown): Promise<void> {
    const sessionId = headerValue(request.headers["mcp-session-id"]);

    if (sessionId) {
      const stored = this.sessions.get(sessionId);
      if (!stored) {
        response.status(404).json({ error: "Session not found" });
        return;
      }
      await this.dispatch(stored, request, response, body);
      return;
    }

    const parsedBody = z.record(z.string(), z.unknown()).safeParse(body);
    if (
      !parsedBody.success ||
      parsedBody.data["jsonrpc"] !== "2.0" ||
      parsedBody.data["method"] !== "initialize"
    ) {
      response.status(400).json({ error: "First request must be initialize" });
      return;
    }
    if (!this.accepting) {
      response.status(503).json({ error: "Service shutting down" });
      return;
    }

    let server: McpServer;
    try {
      server = await this.createServer();
    } catch {
      response.status(500).json({ error: "Failed to create server" });
      return;
    }

    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
    });

    try {
      await server.connect(transport);
    } catch {
      await server.close().catch(() => undefined);
      response.status(500).json({ error: "Failed to connect transport" });
      return;
    }

    try {
      await transport.handleRequest(request, response, body);
    } catch {
      await server.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
      if (!response.headersSent) response.status(500).json({ error: "Failed to handle request" });
      return;
    }

    const newSessionId = transport.sessionId;
    if (newSessionId) {
      this.sessions.set(newSessionId, { server, transport, inFlight: 0 });
      transport.onclose = () => {
        this.sessions.delete(newSessionId);
      };
    }
  }

  async handleExisting(request: Request, response: Response, body: unknown): Promise<void> {
    const sessionId = headerValue(request.headers["mcp-session-id"]);
    if (!sessionId) {
      response.status(404).json({ error: "Session not found" });
      return;
    }
    const stored = this.sessions.get(sessionId);
    if (!stored) {
      response.status(404).json({ error: "Session not found" });
      return;
    }
    await this.dispatch(stored, request, response, body);
  }

  private async dispatch(
    session: Session,
    request: Request,
    response: Response,
    body: unknown,
  ): Promise<void> {
    session.inFlight++;
    try {
      await session.transport.handleRequest(request, response, body);
    } catch {
      this.logger.warn("MCP session request failed");
    } finally {
      session.inFlight--;
    }
  }

  async drain(graceMs = this.graceMs): Promise<void> {
    this.accepting = false;
    const deadline = Date.now() + graceMs;
    while (
      [...this.sessions.values()].some((session) => session.inFlight > 0) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await Promise.all(
      [...this.sessions.values()].map(async (session) => {
        await session.transport.close().catch(() => undefined);
        await session.server.close().catch(() => undefined);
      }),
    );
    this.sessions.clear();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.drain(this.graceMs);
  }

  sessionCount(): number {
    return this.sessions.size;
  }
}

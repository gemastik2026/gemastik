import { z } from "zod";
import { Inject, Injectable, OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import type { InstitutionMcpConfig } from "../core/config";
import { McpToolRegistry } from "./mcp-tool-registry.service";
import { MCP_LOGGER, type McpLogger } from "./tokens";

type Session = {
  server: McpServer;
  transport: NodeStreamableHTTPServerTransport;
  inFlight: number;
};

@Injectable()
export class McpSessionService implements OnApplicationShutdown {
  private readonly sessions = new Map<string, Session>();
  private readonly graceMs: number;
  private accepting = true;

  constructor(
    private readonly registry: McpToolRegistry,
    @Inject(MCP_LOGGER) private readonly logger: McpLogger,
    configService: ConfigService,
  ) {
    this.graceMs = configService.getOrThrow<InstitutionMcpConfig>("mcp").shutdownGraceMs;
  }

  sessionCount(): number {
    return this.sessions.size;
  }

  async handlePost(request: Request, response: Response): Promise<void> {
    const sessionId = request.header("mcp-session-id");
    if (sessionId) {
      await this.handleSessionRequest(sessionId, request, response);
      return;
    }

    const parsedBody = z.record(z.string(), z.unknown()).safeParse(request.body);
    const body = parsedBody.success ? parsedBody.data : undefined;
    if (!body || body["jsonrpc"] !== "2.0" || body["method"] !== "initialize") {
      this.send(response, 400, { error: "First request must be initialize" });
      return;
    }
    if (!this.accepting) {
      this.send(response, 503, { error: "Service shutting down" });
      return;
    }

    let server: McpServer;
    try {
      server = this.registry.createServer();
    } catch {
      this.send(response, 500, { error: "Failed to create server" });
      return;
    }
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response, body);
    } catch {
      await server.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
      if (!response.headersSent) {
        this.send(response, 500, { error: "Failed to handle request" });
      }
      return;
    }

    const newSessionId = transport.sessionId;
    if (newSessionId) {
      this.sessions.set(newSessionId, { server, transport, inFlight: 0 });
      transport.onclose = () => {
        this.sessions.delete(newSessionId);
        this.logger({ event: "sessionClosed", sessionIdHash: newSessionId.slice(0, 8) });
      };
      this.logger({ event: "sessionOpened", sessionIdHash: newSessionId.slice(0, 8) });
    }
  }

  async handleSession(request: Request, response: Response): Promise<void> {
    const sessionId = request.header("mcp-session-id");
    if (!sessionId) {
      this.send(response, 404, { error: "Session not found" });
      return;
    }
    await this.handleSessionRequest(sessionId, request, response);
  }

  private async handleSessionRequest(
    sessionId: string,
    request: Request,
    response: Response,
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      this.send(response, 404, { error: "Session not found" });
      return;
    }
    session.inFlight += 1;
    try {
      await session.transport.handleRequest(request, response, request.body);
    } catch {
      this.logger({ event: "sessionError", sessionIdHash: sessionId.slice(0, 8) });
    } finally {
      session.inFlight -= 1;
    }
  }

  private send(response: Response, status: number, body: unknown): void {
    if (response.headersSent) return;
    response.status(status).json(body);
  }

  async onApplicationShutdown(): Promise<void> {
    this.accepting = false;
    this.logger({ event: "shutdown" });
    const deadline = Date.now() + this.graceMs;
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
}

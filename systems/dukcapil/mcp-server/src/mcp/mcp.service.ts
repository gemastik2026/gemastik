import { z } from "zod";
import { randomUUID } from "node:crypto";
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Request, Response } from "express";
import type { InstitutionMcpConfig } from "../config/configuration";
import { InstitutionApiClient } from "../institution/client";
import { DUKCAPIL_CONFIG, createInstitutionMcpServer } from "../institution/server";
import { McpLogger } from "../logging/mcp-logger";

interface Session {
  server: McpServer;
  transport: NodeStreamableHTTPServerTransport;
  abortController: AbortController;
  inFlight: number;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

@Injectable()
export class McpService implements OnModuleDestroy {
  private readonly sessions = new Map<string, Session>();
  private readonly config: InstitutionMcpConfig;
  private accepting = true;

  constructor(
    configService: ConfigService,
    private readonly client: InstitutionApiClient,
    private readonly logger: McpLogger,
  ) {
    this.config = configService.getOrThrow<InstitutionMcpConfig>("app");
  }

  async onModuleDestroy(): Promise<void> {
    this.logger.log({ event: "shutdown" });
    await this.drain(this.config.shutdownGraceMs);
  }

  async handlePost(request: Request, response: Response, body: unknown): Promise<void> {
    const sessionId = headerValue(request.headers["mcp-session-id"]);
    if (sessionId) {
      const stored = this.sessions.get(sessionId);
      if (!stored) {
        response.status(404).json({ error: "Session not found" });
        return;
      }
      stored.inFlight += 1;
      try {
        await stored.transport.handleRequest(request, response, body);
      } catch {
        this.logger.log({ event: "sessionError", sessionIdHash: sessionId.slice(0, 8) });
      } finally {
        stored.inFlight -= 1;
      }
      return;
    }

    const parsedBody = z.record(z.string(), z.unknown()).safeParse(body);
    const candidate = parsedBody.success ? parsedBody.data : undefined;
    if (!candidate || candidate["jsonrpc"] !== "2.0" || candidate["method"] !== "initialize") {
      response.status(400).json({ error: "First request must be initialize" });
      return;
    }
    if (!this.accepting) {
      response.status(503).json({ error: "Service shutting down" });
      return;
    }

    let server: McpServer;
    try {
      server = createInstitutionMcpServer(this.client, DUKCAPIL_CONFIG);
    } catch {
      response.status(500).json({ error: "Failed to create server" });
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
        response.status(500).json({ error: "Failed to handle request" });
      }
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
      this.sessions.set(newSessionId, session);
      transport.onclose = () => {
        this.sessions.delete(newSessionId);
        this.logger.log({ event: "sessionClosed", sessionIdHash: newSessionId.slice(0, 8) });
      };
      this.logger.log({ event: "sessionOpened", sessionIdHash: newSessionId.slice(0, 8) });
    }
  }

  async handleGet(request: Request, response: Response, body: unknown): Promise<void> {
    const sessionId = headerValue(request.headers["mcp-session-id"]);
    const stored = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!sessionId || !stored) {
      response.status(404).json({ error: "Session not found" });
      return;
    }
    stored.inFlight += 1;
    try {
      await stored.transport.handleRequest(request, response, body);
    } catch {
      this.logger.log({ event: "sessionError", sessionIdHash: sessionId.slice(0, 8) });
    } finally {
      stored.inFlight -= 1;
    }
  }

  async handleDelete(request: Request, response: Response, body: unknown): Promise<void> {
    const sessionId = headerValue(request.headers["mcp-session-id"]);
    const stored = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!sessionId || !stored) {
      response.status(404).json({ error: "Session not found" });
      return;
    }
    try {
      await stored.transport.handleRequest(request, response, body);
    } catch {
      this.logger.log({ event: "sessionError", sessionIdHash: sessionId.slice(0, 8) });
    }
  }

  async drain(graceMs: number): Promise<void> {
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
        session.abortController.abort();
        await session.transport.close().catch(() => undefined);
        await session.server.close().catch(() => undefined);
      }),
    );
    this.sessions.clear();
  }
}

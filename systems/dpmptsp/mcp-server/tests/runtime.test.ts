import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import express from "express";
import { Server } from "node:net";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AppModule } from "../src/app.module";
import type { InstitutionClient } from "../src/institution/server";
import { INSTITUTION_CLIENT } from "../src/mcp/tokens";

const TOKEN = "a".repeat(32);
const NEXT_TOKEN = "b".repeat(32);
const ORIGIN = "https://allowed.example";

function httpServer(app: INestApplication): Server {
  const candidate: unknown = app.getHttpServer();
  if (!(candidate instanceof Server)) throw new Error("Server HTTP tidak tersedia");
  return candidate;
}

function portOf(server: Server): number {
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("Alamat server tidak tersedia");
  }
  return address.port;
}

function mockClient(overrides: Partial<InstitutionClient> = {}): InstitutionClient {
  return {
    ready: vi.fn().mockResolvedValue(true),
    reconcile: vi.fn().mockResolvedValue({ found: false, status: "unknown", ticket_number: null }),
    listServices: vi.fn().mockResolvedValue([
      { code: "research_clearance", name: "Rekomendasi Penelitian" },
      { code: "advertisement_permit", name: "Iklan" },
      { code: "health_worker_permit", name: "Nakes" },
    ]),
    getRequirements: vi.fn().mockResolvedValue({ code: "research_clearance" }),
    validate: vi
      .fn()
      .mockResolvedValue({ valid: true, missing_fields: [], missing_documents: [], issues: [] }),
    submit: vi.fn().mockResolvedValue({ status: "submitted", ticket_number: "DPM-2026-0001" }),
    status: vi.fn().mockResolvedValue({
      items: [],
      page: 1,
      page_size: 1,
      total_items: 0,
      total_pages: 0,
    }),
    ...overrides,
  };
}

async function createRuntime(
  client: InstitutionClient,
  overrides: Record<string, string | undefined> = {},
): Promise<INestApplication> {
  const env: Record<string, string | undefined> = {
    DPMPTSP_MCP_PORT: "8201",
    DPMPTSP_MCP_ACCESS_TOKEN: TOKEN,
    DPMPTSP_MCP_ACCESS_TOKEN_NEXT: NEXT_TOKEN,
    DPMPTSP_MCP_REQUEST_TIMEOUT_MS: "30000",
    DPMPTSP_MCP_SHUTDOWN_GRACE_MS: "1000",
    DPMPTSP_MCP_RATE_LIMIT_PER_MINUTE: "60",
    DPMPTSP_MCP_ALLOWED_ORIGINS: ORIGIN,
    DPMPTSP_API_INTERNAL_URL: "http://dpmptsp-api:8000",
    DPMPTSP_INTEGRATION_TOKEN: "c".repeat(32),
    DPMPTSP_MCP_LOG_LEVEL: "error",
    ...overrides,
  };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(INSTITUTION_CLIENT)
    .useValue(client)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
    bodyParser: false,
  });
  app.use(express.json({ limit: "24mb" }));
  await app.init();
  return app;
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "runtime-test", version: "1.0.0" },
  },
};

describe("DPMPTSP MCP NestJS runtime", () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    if (app) await app.close();
    app = undefined;
  });

  it("serves health and readiness from the API client", async () => {
    app = await createRuntime(mockClient());
    expect((await request(httpServer(app)).get("/healthz")).body).toEqual({ status: "ok" });
    expect((await request(httpServer(app)).get("/readyz")).body).toEqual({ status: "ready" });

    await app.close();
    app = await createRuntime(mockClient({ ready: vi.fn().mockResolvedValue(false) }));
    const unavailable = await request(httpServer(app)).get("/readyz");
    expect(unavailable.status).toBe(503);
    expect(unavailable.body).toEqual({ status: "unavailable" });
  });

  it("enforces bearer rotation, origin, and session boundaries", async () => {
    app = await createRuntime(mockClient());
    const server = httpServer(app);

    const unauthenticated = await request(server).post("/mcp").send(INITIALIZE);
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).toEqual({ error: "Unauthorized" });

    const forbidden = await request(server)
      .post("/mcp")
      .set("Authorization", `Bearer ${TOKEN}`)
      .set("Origin", "https://evil.example")
      .send(INITIALIZE);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({ error: "Forbidden" });

    const rotated = await request(server)
      .post("/mcp")
      .set("Authorization", `Bearer ${NEXT_TOKEN}`)
      .set("Origin", ORIGIN)
      .send({});
    expect(rotated.status).toBe(400);
    expect(rotated.body).toEqual({ error: "First request must be initialize" });

    const unknownSession = await request(server)
      .get("/mcp")
      .set("Authorization", `Bearer ${TOKEN}`)
      .set("mcp-session-id", "missing-session");
    expect(unknownSession.status).toBe(404);
    expect(unknownSession.body).toEqual({ error: "Session not found" });
  });

  it("rate limits each bearer credential", async () => {
    app = await createRuntime(mockClient(), { DPMPTSP_MCP_RATE_LIMIT_PER_MINUTE: "2" });
    const server = httpServer(app);
    for (let index = 0; index < 2; index += 1) {
      const response = await request(server)
        .post("/mcp")
        .set("Authorization", `Bearer ${TOKEN}`)
        .set("Origin", ORIGIN)
        .send({});
      expect(response.status).toBe(400);
    }
    const limited = await request(server)
      .post("/mcp")
      .set("Authorization", `Bearer ${TOKEN}`)
      .set("Origin", ORIGIN)
      .send({});
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: "Rate limit exceeded" });
  });

  it("serves Streamable HTTP tool calls over the Nest controller", async () => {
    const client = mockClient();
    app = await createRuntime(client);
    await app.listen(0, "127.0.0.1");
    const port = portOf(httpServer(app));
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } },
    );
    const mcpClient = new Client({ name: "dpmptsp-runtime", version: "1.0.0" });
    try {
      await mcpClient.connect(transport);
      const listed = await mcpClient.listTools();
      expect(listed.tools).toHaveLength(16);
      const result = await mcpClient.callTool({
        name: "dpmptsp.list_services",
        arguments: {},
      });
      expect(result.isError).not.toBe(true);
      const structured = z.object({ data: z.array(z.unknown()) }).parse(result.structuredContent);
      expect(structured.data).toHaveLength(3);
    } finally {
      await mcpClient.close();
    }
  });
});

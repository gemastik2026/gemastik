import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Server } from "node:net";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { InstitutionApiClient } from "../src/institution/client";
import type { InstitutionClient } from "../src/institution/server";

const ACCESS_TOKEN = "a".repeat(40);
const NEXT_TOKEN = "b".repeat(40);
const INTEGRATION_TOKEN = "c".repeat(40);
const ALLOWED_ORIGIN = "https://allowed.example";

interface TestContext {
  app: INestApplication;
  close(): Promise<void>;
}

function httpServer(app: INestApplication): Server {
  const candidate: unknown = app.getHttpServer();
  if (!(candidate instanceof Server)) throw new Error("Server HTTP tidak tersedia");
  return candidate;
}

function setEnvironment(rateLimit = 60): void {
  process.env["DUKCAPIL_MCP_PORT"] = "8101";
  process.env["DUKCAPIL_MCP_ACCESS_TOKEN"] = ACCESS_TOKEN;
  process.env["DUKCAPIL_MCP_ACCESS_TOKEN_NEXT"] = NEXT_TOKEN;
  process.env["DUKCAPIL_MCP_REQUEST_TIMEOUT_MS"] = "30000";
  process.env["DUKCAPIL_MCP_SHUTDOWN_GRACE_MS"] = "1000";
  process.env["DUKCAPIL_MCP_RATE_LIMIT_PER_MINUTE"] = String(rateLimit);
  process.env["DUKCAPIL_MCP_ALLOWED_ORIGINS"] = ALLOWED_ORIGIN;
  process.env["DUKCAPIL_API_INTERNAL_URL"] = "http://dukcapil.test";
  process.env["DUKCAPIL_INTEGRATION_TOKEN"] = INTEGRATION_TOKEN;
}

function mockClient(ready: boolean, overrides: Partial<InstitutionClient> = {}): InstitutionClient {
  return {
    ready: () => Promise.resolve(ready),
    listServices: () => Promise.resolve([{ code: "birth_certificate", name: "Akta Kelahiran" }]),
    getRequirements: () =>
      Promise.resolve({ code: "birth_certificate", fields: [], documents: [] }),
    validate: () =>
      Promise.resolve({ valid: true, missing_fields: [], missing_documents: [], issues: [] }),
    submit: () => Promise.resolve({ status: "submitted", ticket_number: "DKP-2026-0001" }),
    reconcile: () => Promise.resolve({ found: false, status: "unknown", ticket_number: null }),
    status: () =>
      Promise.resolve({
        items: [],
        page: 1,
        page_size: 5,
        total_items: 0,
        total_pages: 0,
      }),
    ...overrides,
  };
}

async function createContext(
  options: { rateLimit?: number | undefined; ready?: boolean | undefined } = {},
): Promise<TestContext> {
  setEnvironment(options.rateLimit ?? 60);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(InstitutionApiClient)
    .useValue(mockClient(options.ready ?? true))
    .compile();
  const app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
  configureApp(app);
  await app.init();
  return { app, close: () => app.close() };
}

const contexts: TestContext[] = [];

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()?.close();
});

describe("Dukcapil MCP HTTP runtime", () => {
  it("exposes liveness and readiness probes", async () => {
    const context = await createContext({ ready: true });
    contexts.push(context);
    const server = httpServer(context.app);
    const health = await request(server).get("/healthz");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: "ok" });
    const ready = await request(server).get("/readyz");
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({ status: "ready" });

    const unavailable = await createContext({ ready: false });
    contexts.push(unavailable);
    const notReady = await request(httpServer(unavailable.app)).get("/readyz");
    expect(notReady.status).toBe(503);
    expect(notReady.body).toEqual({ status: "unavailable" });
  });

  it("accepts rotating bearer tokens and rejects missing or wrong tokens", async () => {
    const context = await createContext();
    contexts.push(context);
    const server = httpServer(context.app);

    expect((await request(server).post("/mcp").send({})).status).toBe(401);
    const wrong = await request(server)
      .post("/mcp")
      .set("Authorization", "Bearer wrong-token")
      .send({});
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: "Unauthorized" });

    const next = await request(server)
      .post("/mcp")
      .set("Authorization", `Bearer ${NEXT_TOKEN}`)
      .send({});
    expect(next.status).toBe(400);
    expect(next.body).toEqual({ error: "First request must be initialize" });
  });

  it("rejects an untrusted origin while allowing a configured origin", async () => {
    const context = await createContext();
    contexts.push(context);
    const server = httpServer(context.app);
    const foreign = await request(server)
      .post("/mcp")
      .set("Authorization", `Bearer ${ACCESS_TOKEN}`)
      .set("Origin", "https://evil.example")
      .send({});
    expect(foreign.status).toBe(403);
    expect(foreign.body).toEqual({ error: "Forbidden" });

    const allowed = await request(server)
      .post("/mcp")
      .set("Authorization", `Bearer ${ACCESS_TOKEN}`)
      .set("Origin", ALLOWED_ORIGIN)
      .send({});
    expect(allowed.status).toBe(400);
  });

  it("limits requests per credential and reports the MCP error shape", async () => {
    const context = await createContext({ rateLimit: 2 });
    contexts.push(context);
    const server = httpServer(context.app);
    const call = () =>
      request(server).post("/mcp").set("Authorization", `Bearer ${ACCESS_TOKEN}`).send({});
    expect((await call()).status).toBe(400);
    expect((await call()).status).toBe(400);
    const limited = await call();
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: "Rate limit exceeded" });
  });

  it("returns 404 for unknown sessions on POST, GET, and DELETE", async () => {
    const context = await createContext();
    contexts.push(context);
    const server = httpServer(context.app);
    const post = await request(server)
      .post("/mcp")
      .set("Authorization", `Bearer ${ACCESS_TOKEN}`)
      .set("Mcp-Session-Id", "missing-session")
      .send({});
    expect(post.status).toBe(404);
    expect(post.body).toEqual({ error: "Session not found" });
    expect(
      (await request(server).get("/mcp").set("Authorization", `Bearer ${ACCESS_TOKEN}`)).status,
    ).toBe(404);
    expect(
      (
        await request(server)
          .delete("/mcp")
          .set("Authorization", `Bearer ${ACCESS_TOKEN}`)
          .set("Mcp-Session-Id", "missing-session")
      ).status,
    ).toBe(404);
  });

  it("serves the contract tools over a real Streamable HTTP session", async () => {
    const context = await createContext();
    contexts.push(context);
    await context.app.listen(0, "127.0.0.1");
    const url = new URL(`${await context.app.getUrl()}/mcp`);
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${ACCESS_TOKEN}` } },
    });
    const client = new Client({ name: "dukcapil-runtime-test", version: "1.0.0" });
    try {
      await client.connect(transport);
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "dukcapil.get_application_status",
        "dukcapil.get_requirements",
        "dukcapil.list_services",
        "dukcapil.open_birth_certificate",
        "dukcapil.open_e_ktp",
        "dukcapil.open_migration",
        "dukcapil.open_status",
        "dukcapil.reconcile_birth_certificate",
        "dukcapil.reconcile_e_ktp",
        "dukcapil.reconcile_migration",
        "dukcapil.submit_birth_certificate",
        "dukcapil.submit_e_ktp",
        "dukcapil.submit_migration",
        "dukcapil.validate_birth_certificate",
        "dukcapil.validate_e_ktp",
        "dukcapil.validate_migration",
      ]);
      const result = await client.callTool({
        name: "dukcapil.list_services",
        arguments: {},
      });
      expect(result.isError).not.toBe(true);
      const structured = z.object({ data: z.array(z.unknown()) }).parse(result.structuredContent);
      expect(structured.data).toHaveLength(1);
    } finally {
      await client.close();
    }
  });
});

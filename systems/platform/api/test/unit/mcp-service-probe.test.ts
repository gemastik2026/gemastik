import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  classifyServiceProbeError,
  probeServiceEndpoint,
  type McpConnectionSecret,
} from "../../src/mcp/mcp.gateway";

type ProbeServerOptions = {
  tools?: string[] | undefined;
  resources?: Array<{ uri: string; text: string; mimeType?: string | undefined }> | undefined;
  unauthorized?: boolean | undefined;
  delayMs?: number | undefined;
};

type Session = {
  server: McpServer;
  transport: NodeStreamableHTTPServerTransport;
};

async function startProbeServer(options: ProbeServerOptions = {}) {
  const app = express();
  const sessions = new Map<string, Session>();
  app.use(express.json({ limit: "1mb" }));
  app.use((_request, response, next) => {
    if (options.unauthorized) {
      response.sendStatus(401);
      return;
    }
    if (options.delayMs) {
      setTimeout(() => {
        next();
      }, options.delayMs);
      return;
    }
    next();
  });

  const createSession = async () => {
    const server = new McpServer({ name: "probe-fixture", version: "1.0.0" });
    for (const name of options.tools ?? ["service.read"]) {
      server.registerTool(name, { description: name, inputSchema: z.object({}) }, () =>
        Promise.resolve({
          content: [{ type: "text" as const, text: "ok" }],
        }),
      );
    }
    for (const resource of options.resources ?? []) {
      server.registerResource(
        resource.uri,
        resource.uri,
        {
          mimeType: resource.mimeType ?? "text/html;profile=mcp-app",
          title: resource.uri,
        },
        () =>
          Promise.resolve({
            contents: [
              {
                uri: resource.uri,
                mimeType: resource.mimeType ?? "text/html;profile=mcp-app",
                text: resource.text,
              },
            ],
          }),
      );
    }
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      enableJsonResponse: true,
      onsessionclosed: async (sessionId) => {
        const active = sessions.get(sessionId);
        sessions.delete(sessionId);
        await active?.server.close();
      },
    });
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
    if (request.method !== "POST" || request.body?.method !== "initialize") {
      response.sendStatus(400);
      return;
    }
    const session = await createSession();
    await session.transport.handleRequest(request, response, request.body);
    if (session.transport.sessionId) sessions.set(session.transport.sessionId, session);
  });

  const server: Server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, "127.0.0.1", () => {
      resolve(listening);
    });
    listening.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture did not bind");
  return {
    url: `http://127.0.0.1:${String(address.port)}/mcp`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      await Promise.all([...sessions.values()].map((session) => session.server.close()));
      sessions.clear();
    },
  };
}

function connection(endpoint: string, referenceAdapter = true): McpConnectionSecret {
  return {
    id: "connection-probe",
    endpoint,
    referenceAdapter,
    authType: "none",
    encryptedCredential: null,
    credentialIv: null,
    credentialTag: null,
  };
}

const key = Buffer.alloc(32, 1);
const restores: Array<() => void> = [];

beforeEach(() => {
  const nodeEnv = process.env["NODE_ENV"];
  const aggregate = process.env["PLATFORM_MCP_AGGREGATE_DEV"];
  process.env["NODE_ENV"] = "development";
  process.env["PLATFORM_MCP_AGGREGATE_DEV"] = "true";
  restores.push(() => {
    if (nodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = nodeEnv;
    if (aggregate === undefined) delete process.env["PLATFORM_MCP_AGGREGATE_DEV"];
    else process.env["PLATFORM_MCP_AGGREGATE_DEV"] = aggregate;
  });
});

afterEach(() => {
  while (restores.length > 0) restores.pop()?.();
});

describe("direct MCP service probe", () => {
  it("succeeds when the published toolset and UI resource are readable", async () => {
    const server = await startProbeServer({
      tools: ["service.read", "service.submit"],
      resources: [
        {
          uri: "ui://fixture/form.html",
          text: "<!doctype html><html><body>form</body></html>",
        },
      ],
    });
    try {
      const result = await probeServiceEndpoint(connection(server.url), key, {
        requiredTools: ["service.read", "service.submit"],
        uiResourceUri: "ui://fixture/form.html",
      });
      expect(result).toEqual({ ok: true });
    } finally {
      await server.close();
    }
  });

  it("classifies a publication change when a destination tool disappears", async () => {
    const server = await startProbeServer({ tools: ["service.read"] });
    try {
      const result = await probeServiceEndpoint(connection(server.url), key, {
        requiredTools: ["service.read", "service.submit"],
        uiResourceUri: null,
      });
      expect(result).toMatchObject({
        ok: false,
        reason: "publication_changed",
        stage: "tools_list",
        retryable: false,
        technicalCode: "TOOL_NOT_PUBLISHED",
      });
    } finally {
      await server.close();
    }
  });

  it("classifies empty or unlisted UI resources as invalid resources", async () => {
    const empty = await startProbeServer({
      tools: ["service.read"],
      resources: [{ uri: "ui://fixture/form.html", text: "   " }],
    });
    try {
      const result = await probeServiceEndpoint(connection(empty.url), key, {
        requiredTools: ["service.read"],
        uiResourceUri: "ui://fixture/form.html",
      });
      expect(result).toMatchObject({
        ok: false,
        reason: "invalid_resource",
        stage: "resource_read",
        retryable: false,
        technicalCode: "RESOURCE_EMPTY",
      });
    } finally {
      await empty.close();
    }

    const missing = await startProbeServer({ tools: ["service.read"] });
    try {
      const result = await probeServiceEndpoint(connection(missing.url), key, {
        requiredTools: ["service.read"],
        uiResourceUri: "ui://fixture/missing.html",
      });
      expect(result).toMatchObject({
        ok: false,
        reason: "invalid_resource",
        stage: "resources_list",
        retryable: false,
        technicalCode: "RESOURCE_NOT_LISTED",
      });
    } finally {
      await missing.close();
    }
  });

  it("classifies permission denial as non-retryable", async () => {
    const server = await startProbeServer({ unauthorized: true });
    try {
      const result = await probeServiceEndpoint(connection(server.url), key, {
        requiredTools: ["service.read"],
        uiResourceUri: null,
      });
      expect(result).toMatchObject({
        ok: false,
        reason: "permission",
        stage: "connection",
        retryable: false,
      });
    } finally {
      await server.close();
    }
  });

  it("classifies DNS, refused, and timeout failures as retryable network failures", async () => {
    const dns = await probeServiceEndpoint(
      connection("https://nonexistent-host-xyz.invalid/mcp", false),
      key,
      { requiredTools: ["service.read"], uiResourceUri: null },
      {
        timeoutMs: 500,
        dnsLookup: () => {
          try {
            throw Object.assign(new Error("getaddrinfo ENOTFOUND nonexistent-host-xyz.invalid"), {
              code: "ENOTFOUND",
            });
          } catch (__error) {
            return Promise.reject(
              __error instanceof Error
                ? __error
                : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
            );
          }
        },
      },
    );
    expect(dns).toMatchObject({
      ok: false,
      reason: "network",
      stage: "connection",
      retryable: true,
      technicalCode: "MCP_DNS",
    });

    const refusedServer = await startProbeServer();
    const refusedUrl = refusedServer.url;
    await refusedServer.close();
    const refused = await probeServiceEndpoint(connection(refusedUrl), key, {
      requiredTools: ["service.read"],
      uiResourceUri: null,
    });
    expect(refused).toMatchObject({
      ok: false,
      reason: "network",
      stage: "connection",
      retryable: true,
    });

    const slow = await startProbeServer({ delayMs: 2_000 });
    try {
      const timeout = await probeServiceEndpoint(
        connection(slow.url),
        key,
        { requiredTools: ["service.read"], uiResourceUri: null },
        { timeoutMs: 150 },
      );
      expect(timeout).toMatchObject({
        ok: false,
        reason: "timeout",
        stage: "connection",
        retryable: true,
      });
    } finally {
      await slow.close();
    }
  });

  it("classifies provider error chains without exposing messages", () => {
    const cause = Object.assign(new Error("fetch failed"), { code: "ENOTFOUND" });
    const wrapped = Object.assign(new Error("probe failed"), { cause });
    expect(classifyServiceProbeError(wrapped, "connection")).toEqual({
      reason: "network",
      stage: "connection",
      retryable: true,
      technicalCode: "ENOTFOUND",
    });
    expect(
      classifyServiceProbeError({ status: 403, code: "CLIENT_HTTP_AUTHENTICATION" }, "connection"),
    ).toEqual({
      reason: "permission",
      stage: "connection",
      retryable: false,
      technicalCode: "CLIENT_HTTP_AUTHENTICATION",
    });
  });
});

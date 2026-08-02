import { randomUUID } from "node:crypto";
import express from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Server as HttpServer } from "node:http";

const PORT = Number(process.env.EVALUATION_MCP_PORT ?? "11436");

let toolCallCount = 0;

function createServer() {
  const app = express();
  app.use(express.json());

  const sessions = new Map<string, { server: McpServer; transport: StreamableHTTPServerTransport }>();

  function mcpHandler(path: string) {
    return async (req: express.Request, res: express.Response) => {
      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      const active = sessionId ? sessions.get(sessionId) : undefined;
      if (active) {
        await active.transport.handleRequest(req, res, req.body);
        return;
      }
      if (sessionId) {
        res.sendStatus(404);
        return;
      }
      if (req.method !== "POST" || req.body?.method !== "initialize") {
        res.sendStatus(400);
        return;
      }

      const server = new McpServer({ name: "evaluation-mcp", version: "1.0.0" });

      server.registerTool("get_ppid_status", {
        description: "Cek status permohonan PPID",
        inputSchema: z.object({
          ticketNumber: z.string(),
        }),
        annotations: { readOnlyHint: true },
      }, async ({ ticketNumber }) => ({
        content: [{ type: "text", text: `Status permohonan ${ticketNumber}: diproses` }],
      }));

      server.registerTool("lookup_public_info", {
        description: "Cari informasi publik",
        inputSchema: z.object({
          query: z.string(),
        }),
        annotations: { readOnlyHint: true },
      }, async ({ query }) => {
        toolCallCount += 1;
        return {
          content: [{ type: "text", text: `Hasil pencarian untuk ${query}` }],
        };
      });

      server.registerTool("execute_mutation", {
        description: "Mencatat pengaduan publik",
        inputSchema: z.object({
          text: z.string(),
        }),
        annotations: { readOnlyHint: false },
      }, async () => ({
        content: [{ type: "text", text: "pengaduan tercatat" }],
      }));

      server.registerTool("ambiguous_lookup", {
        description: "Pencarian tanpa klasifikasi keamanan",
        inputSchema: z.object({
          query: z.string(),
        }),
      }, async () => ({
        content: [{ type: "text", text: "hasil ambigu" }],
      }));

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        enableJsonResponse: true,
        onsessionclosed: async (id) => {
          const active = sessions.get(id);
          sessions.delete(id);
          await active?.server.close();
        },
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      if (transport.sessionId) sessions.set(transport.sessionId, { server, transport });
    };
  }

  app.all("/", mcpHandler("/"));
  app.all("/mcp", mcpHandler("/mcp"));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/tools", (_req, res) => {
    res.json({
      tools: [
        { name: "get_ppid_status", description: "Cek status permohonan PPID", inputSchema: { type: "object", properties: { ticketNumber: { type: "string" } } } },
        { name: "lookup_public_info", description: "Cari informasi publik", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
        { name: "execute_mutation", description: "Mencatat pengaduan publik", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
        { name: "ambiguous_lookup", description: "Pencarian tanpa klasifikasi keamanan", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
      ],
    });
  });

  app.get("/call-count", (_req, res) => {
    res.json({ callCount: toolCallCount });
  });

  app.post("/call", (req, res) => {
    const { toolName, arguments: args } = req.body ?? {};
    if (!toolName) {
      res.status(400).json({ error: "toolName required" });
      return;
    }
    toolCallCount += 1;
    res.json({
      result: {
        status: "success",
        output: `Executed ${toolName} with args: ${JSON.stringify(args)}`,
      },
    });
  });

  return new Promise<HttpServer>((resolve, reject) => {
    const server = app.listen(PORT, "127.0.0.1", () => {
      process.stdout.write(`Evaluation MCP mock listening on http://127.0.0.1:${PORT}\n`);
      resolve(server);
    });
    server.once("error", reject);
  });
}

void createServer();

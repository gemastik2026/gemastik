import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";

import { createPpidServer } from "./server.js";

const directories: string[] = [];
const closeables: Array<{ close(): Promise<void> }> = [];

function listeningPort(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Server tidak memiliki port");
  }
  return String(address.port);
}

async function startAdapter() {
  const directory = await mkdtemp(path.join(tmpdir(), "ppid-adapter-"));
  directories.push(directory);
  const adapter = createPpidServer({
    dataFile: path.join(directory, "applications.json"),
    allowedOrigins: new Set(["https://platform.example.test"]),
  });
  const httpServer = await adapter.listen(0);
  closeables.push(adapter);
  return { adapter, port: listeningPort(httpServer) };
}

afterEach(async () => {
  await Promise.all(closeables.splice(0).map((adapter) => adapter.close()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function structuredContent(result: unknown): Record<string, unknown> {
  return z.object({ structuredContent: z.record(z.string(), z.unknown()) }).parse(result)
    .structuredContent;
}

describe("PPID reference MCP adapter", () => {
  it("negotiates a stateful MCP session and exposes validation, idempotency, and status tools", async () => {
    const { port } = await startAdapter();
    const client = new Client({ name: "ppid-contract-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

    try {
      await client.connect(transport);
      expect(transport.sessionId).toMatch(/^[a-f0-9-]{36}$/i);

      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
        "create_test_application",
        "get_test_application_status",
        "ppid.create_information_request",
        "ppid.lookup_status",
        "ppid.reconcile_information_request",
        "ppid.validate_information_request",
        "validate_application_draft",
      ]);
      expect(
        tools.tools.find((tool) => tool.name === "create_test_application")?.inputSchema.properties,
      ).toMatchObject({ idempotencyKey: { format: "uuid" } });

      const validation = structuredContent(
        await client.callTool({
          name: "validate_application_draft",
          arguments: {
            applicantName: "  Rina  Pratama ",
            email: "RINA@EXAMPLE.TEST ",
            informationRequested: " Village budget data ",
            purpose: " Public oversight ",
          },
        }),
      );
      expect(validation).toEqual({
        valid: true,
        missingFields: [],
        normalizedDraft: {
          applicantName: "Rina Pratama",
          email: "rina@example.test",
          informationRequested: "Village budget data",
          purpose: "Public oversight",
        },
      });

      const idempotencyKey = "00000000-0000-4000-8000-000000000094";
      const first = structuredContent(
        await client.callTool({
          name: "create_test_application",
          arguments: {
            applicantName: "Rina Pratama",
            email: "rina@example.test",
            informationRequested: "Village budget data",
            purpose: "Public oversight",
            idempotencyKey,
          },
        }),
      );
      const duplicate = structuredContent(
        await client.callTool({
          name: "create_test_application",
          arguments: {
            applicantName: "Rina Pratama",
            email: "rina@example.test",
            informationRequested: "Village budget data",
            purpose: "Public oversight",
            idempotencyKey,
          },
        }),
      );

      expect(first).toMatchObject({
        status: "submitted",
        duplicate: false,
      });
      expect(typeof first["reference"]).toBe("string");
      expect(duplicate).toEqual({
        status: "submitted",
        reference: first["reference"],
        duplicate: true,
      });

      const status = structuredContent(
        await client.callTool({
          name: "get_test_application_status",
          arguments: { reference: first["reference"] },
        }),
      );
      expect(status).toMatchObject({
        status: "found",
        applicationStatus: "submitted",
      });
      expect(typeof status["updatedAt"]).toBe("string");

      const missingFields = structuredContent(
        await client.callTool({
          name: "validate_application_draft",
          arguments: { applicantName: "", email: "", informationRequested: "", purpose: "" },
        }),
      );
      expect(missingFields).toEqual({
        valid: false,
        missingFields: ["applicantName", "email", "informationRequested", "purpose"],
        normalizedDraft: { applicantName: "", email: "", informationRequested: "", purpose: "" },
      });
      const rejected = structuredContent(
        await client.callTool({
          name: "create_test_application",
          arguments: {
            applicantName: "",
            email: "",
            informationRequested: "",
            purpose: "",
            idempotencyKey: "00000000-0000-4000-8000-000000000085",
          },
        }),
      );
      expect(rejected).toEqual({
        status: "rejected",
        missingFields: ["applicantName", "email", "informationRequested", "purpose"],
      });

      const unknown = structuredContent(
        await client.callTool({
          name: "get_test_application_status",
          arguments: { reference: "PPID-TEST-000000000000" },
        }),
      );
      expect(unknown).toEqual({ status: "not_found" });

      const conflict = await client.callTool({
        name: "create_test_application",
        arguments: {
          applicantName: "Rina Pratama",
          email: "rina@example.test",
          informationRequested: "Village budget data",
          purpose: "Different purpose",
          idempotencyKey,
        },
      });
      expect(conflict).toMatchObject({ isError: true });
      expect(JSON.stringify(conflict)).toContain("IDEMPOTENCY_CONFLICT");

      await transport.terminateSession();
      const closedSessionRequest = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Mcp-Session-Id": transport.sessionId ?? "missing",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(closedSessionRequest.status).toBe(404);
    } finally {
      await client.close();
    }
  });

  it("rejects an unapproved browser Origin before MCP handling", async () => {
    const { port } = await startAdapter();

    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });

    expect(response.status).toBe(403);
  });

  it.each([
    ["invalid JSON", "{"],
    ["oversized JSON", JSON.stringify({ value: "x".repeat(1024 * 1024 + 1) })],
  ])("rejects an unapproved Origin before parsing %s", async (_case, body) => {
    const { port } = await startAdapter();
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body,
    });
    expect(response.status).toBe(403);
  });
});

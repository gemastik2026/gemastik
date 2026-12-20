import { describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { createPpidMcpRuntime } from "../../src/core/runtime.js";
import { createLogger } from "../../src/core/log.js";
import { PpidError } from "../../src/ppid/errors.js";
import { PpidClient } from "../../src/ppid/client.js";

const activeToken = "a".repeat(32);
const nextToken = "b".repeat(32);

function listeningPort(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Server tidak memiliki port");
  }
  return String(address.port);
}

async function responseJson(response: Response): Promise<unknown> {
  return z.unknown().parse(JSON.parse(await response.text()));
}

function requirePpidError(error: unknown): PpidError {
  expect(error).toBeInstanceOf(PpidError);
  if (!(error instanceof PpidError)) {
    throw new Error("Kesalahan bukan PpidError");
  }
  return error;
}

function createRuntime(logger = createLogger("error")) {
  const greeting = { type: "text", text: "hello" } satisfies { type: "text"; text: string };
  return createPpidMcpRuntime({
    createServer: () =>
      Promise.resolve().then(() => {
        const server = new McpServer({ name: "security-test", version: "1.0.0" });
        server.registerTool("greet", { description: "A test tool" }, () => ({
          content: [greeting],
        }));
        return server;
      }),
    readiness: () => Promise.resolve(true),
    accessTokens: [activeToken, nextToken],
    rateLimitPerMinute: 60,
    allowedOrigins: ["https://app.example.com"],
    logger,
  });
}

describe("PPID MCP security boundary", () => {
  describe("token authentication", () => {
    it("returns identical 401 body for missing and wrong token", async () => {
      const runtime = createRuntime();
      const server = await runtime.listen(0);
      const port = listeningPort(server);

      try {
        const missingTokenRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }),
        });
        const wrongTokenRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
          },
          body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }),
        });

        expect(missingTokenRes.status).toBe(401);
        expect(wrongTokenRes.status).toBe(401);
        const missingBody = await responseJson(missingTokenRes);
        const wrongBody = await responseJson(wrongTokenRes);
        expect(missingBody).toEqual(wrongBody);
        expect(missingBody).toEqual({ error: "Unauthorized" });
      } finally {
        await runtime.close();
      }
    });

    it("accepts active and next token", async () => {
      const runtime = createRuntime();
      const server = await runtime.listen(0);
      const port = listeningPort(server);

      for (const token of [activeToken, nextToken]) {
        const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }),
        });
        expect(res.status).not.toBe(401);
      }

      await runtime.close();
    });
  });

  describe("origin guard", () => {
    it("rejects disallowed Origin before MCP initialize", async () => {
      const runtime = createRuntime();
      const server = await runtime.listen(0);
      const port = listeningPort(server);

      try {
        const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${activeToken}`,
            Origin: "https://evil.com",
          },
          body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }),
        });

        expect(res.status).toBe(403);
        const body = await responseJson(res);
        expect(body).toEqual({ error: "Forbidden" });
      } finally {
        await runtime.close();
      }
    });
  });

  describe("rate limiting", () => {
    it("rejects the 61st per-credential call", async () => {
      const logger = createLogger("error");
      const runtime = createRuntime(logger);
      const server = await runtime.listen(0);
      const port = listeningPort(server);

      try {
        for (let i = 0; i < 60; i++) {
          const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${activeToken}`,
            },
            body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }),
          });
          if (i < 59) await res.body?.cancel();
        }

        const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${activeToken}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }),
        });

        expect(res.status).toBe(429);
        const body = await responseJson(res);
        expect(body).toEqual({ error: "Rate limit exceeded" });
      } finally {
        await runtime.close();
      }
    });
  });

  describe("upstream contract safety", () => {
    it("mutation timeout makes one upstream call and returns MUTATION_RESULT_UNKNOWN", async () => {
      const client = new PpidClient({
        baseUrl: "http://localhost:8000",
        token: "test-token".repeat(4),
      });
      const fetchMock = vi.fn().mockRejectedValueOnce(new DOMException("timed out", "AbortError"));
      vi.stubGlobal("fetch", fetchMock);

      const signal = new AbortController().signal;
      await expect(
        client.create(
          {
            nama_lengkap: "Test User",
            nik: "1234567890123456",
            alamat: "Jl. Test",
            pekerjaan: "Test",
            no_telpon: "081234567890",
            email: "test@example.com",
            rincian_informasi: "Test info",
            tujuan_penggunaan: "Test purpose",
            cara_memperoleh: "salinan",
            cara_mendapatkan_salinan: "email",
            idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
          },
          signal,
        ),
      ).rejects.toMatchObject({
        code: "MUTATION_RESULT_UNKNOWN",
        retryable: false,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      vi.restoreAllMocks();
    });

    it("malformed upstream output returns UPSTREAM_CONTRACT_INVALID and no raw body", async () => {
      const client = new PpidClient({
        baseUrl: "http://localhost:8000",
        token: "test-token".repeat(4),
      });
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: () => Promise.resolve("{not-json"),
      });
      vi.stubGlobal("fetch", fetchMock);

      const signal = new AbortController().signal;
      let error: unknown;
      try {
        await client.validate(
          {
            nama_lengkap: "Test User",
            nik: "1234567890123456",
            alamat: "Jl. Test",
            pekerjaan: "Test",
            no_telpon: "081234567890",
            email: "test@example.com",
            rincian_informasi: "Test info",
            tujuan_penggunaan: "Test purpose",
            cara_memperoleh: "salinan",
            cara_mendapatkan_salinan: "email",
          },
          signal,
        );
      } catch (err) {
        error = err;
      }

      const ppidError = requirePpidError(error);
      expect(ppidError.code).toBe("UPSTREAM_CONTRACT_INVALID");
      expect(ppidError.message).not.toContain("{not-json");

      vi.restoreAllMocks();
    });
  });

  describe("log safety", () => {
    it("logs and snapshots contain no NIK or token", () =>
      Promise.resolve().then(() => {
        const logs: string[] = [];
        const logger = createLogger("info");
        const origLog = console.log;
        console.log = (...args: unknown[]) => {
          logs.push(args.map(String).join(" "));
        };

        try {
          logger({ event: "started" });
          logger({ event: "toolCall", toolName: "greet", durationMs: 100, outcome: "success" });
          logger({ event: "sessionOpened", sessionIdHash: "abc12345" });
          logger({ event: "sessionError", sessionIdHash: "def56789", errorCode: "TIMEOUT" });

          for (const line of logs) {
            expect(line).not.toMatch(/\b\d{16}\b/);
            expect(line).not.toMatch(/bearer|authorization|credential|token|password|secret/i);
          }
        } finally {
          console.log = origLog;
        }
        return;
      }));
  });
});

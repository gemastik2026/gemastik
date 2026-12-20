import { expect, it } from "vitest";
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { z } from "zod";
import { createAuthMiddleware } from "../../src/core/auth.js";

const activeToken = "a".repeat(32);
const nextToken = "b".repeat(32);

function listeningPort(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Server tidak memiliki port");
  }
  return String(address.port);
}

async function startServer(middleware: RequestHandler) {
  const app = express();
  app.use(middleware);
  app.use((_request, response) => {
    response.json({ credentialId: z.string().parse(response.locals["credentialId"]) });
  });
  const server = await new Promise<Server>((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => {
      resolve(instance);
    });
  });
  return {
    url: `http://127.0.0.1:${listeningPort(server)}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

async function responseJson(response: Response): Promise<unknown> {
  return z.unknown().parse(JSON.parse(await response.text()));
}

it.each([activeToken, nextToken])("accepts configured overlap token %#", async (candidate) => {
  const server = await startServer(createAuthMiddleware([activeToken, nextToken]));
  try {
    const response = await fetch(server.url, {
      headers: { authorization: `Bearer ${candidate}` },
    });
    expect(response.status).toBe(200);
    const body = z.object({ credentialId: z.string() }).parse(await responseJson(response));
    expect(body.credentialId).toMatch(/^[a-f0-9]{16}$/);
  } finally {
    await server.close();
  }
});

it.each([undefined, "Basic abc", `Bearer ${"z".repeat(32)}`])(
  "returns the same generic 401 for %s",
  async (authorization) => {
    const server = await startServer(createAuthMiddleware([activeToken, nextToken]));
    try {
      const response = await fetch(server.url, {
        headers: authorization ? { authorization } : {},
      });
      expect(response.status).toBe(401);
      const body = z.object({ error: z.string() }).parse(await responseJson(response));
      expect(body).toEqual({ error: "Unauthorized" });
    } finally {
      await server.close();
    }
  },
);

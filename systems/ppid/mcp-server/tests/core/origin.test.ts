import { expect, it } from "vitest";
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { z } from "zod";
import { createOriginGuard } from "../../src/core/origin.js";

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
    response.json({ ok: true });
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

it("allows requests without an Origin header", async () => {
  const server = await startServer(createOriginGuard(["https://app.example.com"]));
  try {
    const response = await fetch(server.url);
    expect(response.status).toBe(200);
  } finally {
    await server.close();
  }
});

it("allows requests from an allowlisted origin", async () => {
  const server = await startServer(createOriginGuard(["https://app.example.com"]));
  try {
    const response = await fetch(server.url, {
      headers: { origin: "https://app.example.com" },
    });
    expect(response.status).toBe(200);
  } finally {
    await server.close();
  }
});

it("blocks requests from a non-allowlisted origin", async () => {
  const server = await startServer(createOriginGuard(["https://app.example.com"]));
  try {
    const response = await fetch(server.url, {
      headers: { origin: "https://evil.com" },
    });
    expect(response.status).toBe(403);
    const body = z.object({ error: z.string() }).parse(await responseJson(response));
    expect(body).toEqual({ error: "Forbidden" });
  } finally {
    await server.close();
  }
});

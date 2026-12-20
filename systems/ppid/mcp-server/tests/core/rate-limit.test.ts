import { expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { z } from "zod";
import { createRateLimitMiddleware } from "../../src/core/rate-limit.js";

function listeningPort(server: Server): string {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Server tidak memiliki port");
  }
  return String(address.port);
}

async function startServer(middleware: ReturnType<typeof createRateLimitMiddleware>) {
  const app = express();
  app.use((request, response, next) => {
    response.locals["credentialId"] = request.get("x-credential-id") ?? "cred-1";
    next();
  });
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

async function request(url: string, credentialId: string): Promise<Response> {
  return fetch(url, { headers: { "x-credential-id": credentialId } });
}

async function responseJson(response: Response): Promise<unknown> {
  return z.unknown().parse(JSON.parse(await response.text()));
}

it("allows requests within the limit", async () => {
  const now = 1_000_000;
  const server = await startServer(
    createRateLimitMiddleware({ limitPerMinute: 3, now: () => now }),
  );
  try {
    for (let i = 0; i < 3; i++) {
      const response = await request(server.url, "cred-1");
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
  } finally {
    await server.close();
  }
});

it("blocks the 61st request in the same window", async () => {
  const now = 1_000_000;
  const server = await startServer(
    createRateLimitMiddleware({ limitPerMinute: 60, now: () => now }),
  );
  try {
    for (let i = 0; i < 60; i++) {
      const response = await request(server.url, "cred-1");
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const response = await request(server.url, "cred-1");
    expect(response.status).toBe(429);
    const body = z.object({ error: z.string() }).parse(await responseJson(response));
    expect(body).toEqual({ error: "Rate limit exceeded" });
  } finally {
    await server.close();
  }
});

it("gives two credentials independent counters", async () => {
  const now = 1_000_000;
  const server = await startServer(
    createRateLimitMiddleware({ limitPerMinute: 2, now: () => now }),
  );
  try {
    for (let i = 0; i < 2; i++) {
      const response = await request(server.url, "cred-1");
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const blocked = await request(server.url, "cred-1");
    expect(blocked.status).toBe(429);
    await blocked.body?.cancel();

    const allowed = await request(server.url, "cred-2");
    expect(allowed.status).toBe(200);
    await allowed.body?.cancel();
  } finally {
    await server.close();
  }
});

it("resets the window after 60 seconds", async () => {
  let now = 1_000_000;
  const server = await startServer(
    createRateLimitMiddleware({ limitPerMinute: 1, now: () => now }),
  );
  try {
    const first = await request(server.url, "cred-1");
    expect(first.status).toBe(200);
    await first.body?.cancel();

    now += 60_001;
    const second = await request(server.url, "cred-1");
    expect(second.status).toBe(200);
    await second.body?.cancel();
  } finally {
    await server.close();
  }
});

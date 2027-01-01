import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import test from "node:test";
import { startPreviewAiGateway } from "./preview-ai-gateway.ts";
import { isRecord } from "./util.ts";
import { testSocketPath } from "./preview-test-support.ts";

const FRAME_OPEN = 1;
const FRAME_DATA = 2;
const FRAME_END = 3;
const FRAME_CLOSE = 4;
const FRAME_HEADERS = 5;
const FRAME_ERROR = 6;

function encodeFrame(type: number, id: number, payload: Buffer): Buffer {
  const frame = Buffer.alloc(9 + payload.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(id >>> 0, 1);
  frame.writeUInt32BE(payload.length, 5);
  payload.copy(frame, 9);
  return frame;
}

interface ResponseRecord {
  headers: { status: number; headers: Record<string, string> } | null;
  data: Buffer;
  error: string | null;
  ended: boolean;
}

void test("gateway AI host mengizinkan chat streaming, menjadi allowlist model, dan menyaring tags", async () => {
  let forwardedChatBody: Record<string, unknown> | null = null;
  const upstream = createHttpServer((request, response) => {
    if (request.method === "POST" && request.url === "/api/chat") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: unknown) => {
        if (Buffer.isBuffer(chunk)) chunks.push(chunk);
        else if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
      });
      request.on("end", () => {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        forwardedChatBody = isRecord(parsed) ? parsed : null;
        response.writeHead(200, { "content-type": "application/x-ndjson" });
        response.write('{"message":"a"}\n');
        response.end('{"message":"b"}\n');
      });
      return;
    }
    if (request.method === "GET" && request.url === "/api/tags") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          models: [{ name: "gemma4:26b" }, { name: "secret:latest" }],
        }),
      );
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const upstreamAddress = upstream.address();
  assert.ok(upstreamAddress !== null && typeof upstreamAddress === "object");
  const baseUrl = `http://127.0.0.1:${String(upstreamAddress.port)}`;
  const socketPath = testSocketPath("/tmp", "ai-gateway");
  let resolveSocket: ((socket: Socket) => void) | null = null;
  const socketPromise = new Promise<Socket>((resolve) => {
    resolveSocket = resolve;
  });
  const channelServer: Server = createServer((socket) => {
    resolveSocket?.(socket);
  });
  await new Promise<void>((resolve, reject) => {
    channelServer.once("error", reject);
    channelServer.listen(socketPath, () => {
      resolve();
    });
  });
  const gateway = await startPreviewAiGateway({
    channelSocketPath: socketPath,
    sessionId: 7,
    generation: 1,
    ollamaBaseUrl: baseUrl,
    rerankBaseUrl: baseUrl,
    mineruBaseUrl: baseUrl,
    allowedModels: ["gemma4:26b", "bge-m3:latest", "BAAI/bge-reranker-v2-m3"],
    maxBodyBytes: 1024 * 1024,
    requestTimeoutMs: 5000,
  });
  const gatewaySocket = await socketPromise;
  let pending = Buffer.alloc(0);
  const responses = new Map<number, ResponseRecord>();
  const waiters = new Map<number, () => void>();
  const record = (id: number): ResponseRecord => {
    const existing = responses.get(id);
    if (existing) return existing;
    const created: ResponseRecord = {
      headers: null,
      data: Buffer.alloc(0),
      error: null,
      ended: false,
    };
    responses.set(id, created);
    return created;
  };
  const notify = (id: number): void => {
    waiters.get(id)?.();
  };
  gatewaySocket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 9) {
      const type = pending.readUInt8(0);
      const id = pending.readUInt32BE(1);
      const length = pending.readUInt32BE(5);
      if (pending.length < 9 + length) break;
      const payload = pending.subarray(9, 9 + length);
      pending = pending.subarray(9 + length);
      const state = record(id);
      if (type === FRAME_HEADERS) {
        const parsed: unknown = JSON.parse(payload.toString("utf8"));
        if (isRecord(parsed) && typeof parsed["status"] === "number") {
          const rawHeaders = parsed["headers"];
          let headers: Record<string, string> = {};
          if (isRecord(rawHeaders)) {
            const entries: Array<[string, string]> = [];
            for (const [key, value] of Object.entries(rawHeaders)) {
              if (typeof value === "string") entries.push([key, value]);
            }
            headers = Object.fromEntries(entries);
          }
          state.headers = { status: parsed["status"], headers };
        }
      } else if (type === FRAME_DATA) {
        state.data = Buffer.concat([state.data, payload]);
      } else if (type === FRAME_ERROR) {
        state.error = payload.toString("utf8");
      } else if (type === FRAME_END) {
        state.ended = true;
      } else if (type === FRAME_CLOSE) {
        state.ended = true;
      }
      notify(id);
    }
  });
  const sendRequest = async (
    id: number,
    meta: Record<string, unknown>,
    body: Buffer,
  ): Promise<ResponseRecord> => {
    const socket = gatewaySocket;
    responses.set(id, { headers: null, data: Buffer.alloc(0), error: null, ended: false });
    socket.write(encodeFrame(FRAME_OPEN, id, Buffer.from(JSON.stringify(meta), "utf8")));
    if (body.length > 0) socket.write(encodeFrame(FRAME_DATA, id, body));
    socket.write(encodeFrame(FRAME_END, id, Buffer.alloc(0)));
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const state = record(id);
      if (state.ended && (state.headers !== null || state.error !== null)) return state;
      await new Promise<void>((resolve) => {
        waiters.set(id, resolve);
        const timer = setTimeout(resolve, 50);
        timer.unref();
      });
    }
    throw new Error("timeout menunggu response gateway");
  };
  try {
    const chat = await sendRequest(
      1,
      {
        service: "ollama",
        method: "POST",
        path: "/api/chat",
        headers: { "content-type": "application/json" },
      },
      Buffer.from(JSON.stringify({ model: "gemma4:26b", messages: [], keep_alive: "5m" }), "utf8"),
    );
    assert.equal(chat.error, null);
    assert.equal(chat.headers?.status, 200);
    assert.match(chat.data.toString("utf8"), /"message":"a"/);
    assert.match(chat.data.toString("utf8"), /"message":"b"/);
    assert.ok(forwardedChatBody);
    assert.equal(forwardedChatBody["keep_alive"], "30s");
    const rejectedKeepAlive = await sendRequest(
      5,
      {
        service: "ollama",
        method: "POST",
        path: "/api/generate",
        headers: { "content-type": "application/json" },
      },
      Buffer.from(JSON.stringify({ model: "gemma4:26b", prompt: "x", keep_alive: 0 }), "utf8"),
    );
    assert.match(rejectedKeepAlive.error ?? "", /keep_alive_not_allowed/);
    const rejectedModel = await sendRequest(
      2,
      {
        service: "ollama",
        method: "POST",
        path: "/api/chat",
        headers: { "content-type": "application/json" },
      },
      Buffer.from(JSON.stringify({ model: "secret:latest" }), "utf8"),
    );
    assert.match(rejectedModel.error ?? "", /model_not_allowed/);
    const rejectedPath = await sendRequest(
      3,
      {
        service: "ollama",
        method: "POST",
        path: "/api/pull",
        headers: { "content-type": "application/json" },
      },
      Buffer.from(JSON.stringify({ model: "gemma4:26b" }), "utf8"),
    );
    assert.match(rejectedPath.error ?? "", /endpoint_not_allowed/);
    const tags = await sendRequest(
      4,
      { service: "ollama", method: "GET", path: "/api/tags", headers: {} },
      Buffer.alloc(0),
    );
    assert.equal(tags.headers?.status, 200);
    const parsedTags: unknown = JSON.parse(tags.data.toString("utf8"));
    assert.ok(isRecord(parsedTags));
    const models = parsedTags["models"];
    assert.ok(Array.isArray(models));
    assert.deepEqual(
      models.filter(isRecord).map((entry) => entry["name"]),
      ["gemma4:26b"],
    );
  } finally {
    await gateway.close();
    gatewaySocket.destroy();
    await new Promise<void>((resolve) => {
      channelServer.close(() => {
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      upstream.close(() => {
        resolve();
      });
    });
  }
});

void test("gateway AI menolak TTL keep_alive tidak aman dan gagal saat drain melewati batas", async () => {
  await assert.rejects(
    startPreviewAiGateway({
      channelSocketPath: testSocketPath("/tmp", "ai-gateway-invalid"),
      sessionId: 7,
      generation: 1,
      ollamaBaseUrl: "http://127.0.0.1:11434",
      rerankBaseUrl: "http://127.0.0.1:8001",
      mineruBaseUrl: "http://127.0.0.1:8000",
      allowedModels: ["gemma4:26b"],
      maxBodyBytes: 1024,
      requestTimeoutMs: 1000,
      ollamaKeepAlive: "0s",
    }),
    /keep_alive/,
  );
  const socketPath = testSocketPath("/tmp", "ai-gateway-drain");
  let resolveSocket: ((socket: Socket) => void) | null = null;
  const socketPromise = new Promise<Socket>((resolve) => {
    resolveSocket = resolve;
  });
  const channelServer: Server = createServer((socket) => {
    resolveSocket?.(socket);
  });
  await new Promise<void>((resolve, reject) => {
    channelServer.once("error", reject);
    channelServer.listen(socketPath, () => {
      resolve();
    });
  });
  const originalFetch = globalThis.fetch;
  const pendingFetch: typeof fetch = () => new Promise<Response>(() => undefined);
  globalThis.fetch = pendingFetch;
  try {
    const gateway = await startPreviewAiGateway({
      channelSocketPath: socketPath,
      sessionId: 7,
      generation: 1,
      ollamaBaseUrl: "http://127.0.0.1:11434",
      rerankBaseUrl: "http://127.0.0.1:8001",
      mineruBaseUrl: "http://127.0.0.1:8000",
      allowedModels: ["gemma4:26b"],
      maxBodyBytes: 1024,
      requestTimeoutMs: 1000,
      closeTimeoutMs: 50,
    });
    const gatewaySocket = await socketPromise;
    gatewaySocket.write(
      encodeFrame(
        FRAME_OPEN,
        1,
        Buffer.from(
          JSON.stringify({
            service: "ollama",
            method: "POST",
            path: "/api/chat",
            headers: { "content-type": "application/json" },
          }),
          "utf8",
        ),
      ),
    );
    gatewaySocket.write(
      encodeFrame(
        FRAME_DATA,
        1,
        Buffer.from(JSON.stringify({ model: "gemma4:26b", messages: [] }), "utf8"),
      ),
    );
    gatewaySocket.write(encodeFrame(FRAME_END, 1, Buffer.alloc(0)));
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    await assert.rejects(gateway.close(), /batas drain/);
    gatewaySocket.destroy();
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => {
      channelServer.close(() => {
        resolve();
      });
    });
  }
});

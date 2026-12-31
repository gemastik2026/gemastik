import { closeSync, openSync, read as fsRead, writeSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import process from "node:process";

const FRAME_OPEN = 1;
const FRAME_DATA = 2;
const FRAME_END = 3;
const FRAME_CLOSE = 4;
const FRAME_HEADERS = 5;
const FRAME_ERROR = 6;
const MAX_FRAME = 65536;
const DEFAULT_CHANNEL = "/dev/virtio-ports/preview-ai-http";

const ALLOWED_HEADERS = new Set(["accept", "content-type", "authorization", "x-api-key"]);

interface PendingResponse {
  response: ServerResponse;
  headersSent: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function frame(type: number, id: number, payload: Buffer): Buffer {
  const result = Buffer.allocUnsafe(9 + payload.length);
  result.writeUInt8(type, 0);
  result.writeUInt32BE(id >>> 0, 1);
  result.writeUInt32BE(payload.length, 5);
  payload.copy(result, 9);
  return result;
}

function collectHeaders(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.headers)) {
    const lower = key.toLowerCase();
    if (!ALLOWED_HEADERS.has(lower) || value === undefined) continue;
    headers[lower] = Array.isArray(value) ? value.join(", ") : value;
  }
  return headers;
}

function main(): void {
  const args = process.argv.slice(2);
  let channelPath = DEFAULT_CHANNEL;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--channel") channelPath = args[++index] ?? channelPath;
  }
  const fd = openSync(channelPath, "r+");
  const pending = new Map<number, PendingResponse>();
  let nextId = 1;
  let incoming = Buffer.alloc(0);

  const send = (type: number, id: number, payload: Buffer): void => {
    try {
      writeSync(fd, frame(type, id, payload));
    } catch {
      void 0;
    }
  };
  const sendData = (id: number, data: Buffer): void => {
    for (let offset = 0; offset < data.length; offset += MAX_FRAME) {
      send(FRAME_DATA, id, data.subarray(offset, offset + MAX_FRAME));
    }
  };

  const handleFrame = (type: number, id: number, payload: Buffer): void => {
    const state = pending.get(id);
    if (!state) return;
    if (type === FRAME_HEADERS) {
      try {
        const parsed: unknown = JSON.parse(payload.toString("utf8"));
        if (!isRecord(parsed) || typeof parsed["status"] !== "number") throw new Error("invalid");
        const rawHeaders = parsed["headers"];
        const headers: Record<string, string> = {};
        if (isRecord(rawHeaders)) {
          for (const [key, value] of Object.entries(rawHeaders)) {
            if (typeof value === "string") headers[key] = value;
          }
        }
        state.response.writeHead(parsed["status"], headers);
        state.headersSent = true;
      } catch {
        if (!state.headersSent) {
          state.response.writeHead(502, { "content-type": "application/json" });
          state.response.end(JSON.stringify({ error: "gateway_headers_invalid" }));
          state.headersSent = true;
        }
        pending.delete(id);
      }
    } else if (type === FRAME_DATA) {
      state.response.write(payload);
    } else if (type === FRAME_END) {
      state.response.end();
      pending.delete(id);
    } else if (type === FRAME_ERROR) {
      if (!state.headersSent) {
        state.response.writeHead(502, { "content-type": "application/json" });
        state.response.end(payload);
        state.headersSent = true;
      } else {
        state.response.destroy();
      }
      pending.delete(id);
    } else if (type === FRAME_CLOSE) {
      if (!state.response.writableEnded) state.response.destroy();
      pending.delete(id);
    }
  };

  const consume = (): void => {
    while (incoming.length >= 9) {
      const type = incoming.readUInt8(0);
      const id = incoming.readUInt32BE(1);
      const length = incoming.readUInt32BE(5);
      if (length > MAX_FRAME) {
        incoming = Buffer.alloc(0);
        return;
      }
      if (incoming.length < 9 + length) return;
      const payload = incoming.subarray(9, 9 + length);
      incoming = incoming.subarray(9 + length);
      handleFrame(type, id, payload);
    }
  };

  const buffer = Buffer.allocUnsafe(32768);
  const readLoop = (): void => {
    fsRead(fd, buffer, 0, buffer.length, null, (error, bytesRead) => {
      if (error || bytesRead <= 0) {
        setTimeout(readLoop, 100);
        return;
      }
      incoming = Buffer.concat([incoming, buffer.subarray(0, bytesRead)]);
      consume();
      setImmediate(readLoop);
    });
  };
  readLoop();

  const listen = (port: number, service: "ollama" | "rerank" | "mineru"): Server => {
    const server = createServer((request, response) => {
      const id = nextId;
      nextId += 1;
      if (nextId > 0xffffffff) nextId = 1;
      pending.set(id, { response, headersSent: false });
      send(
        FRAME_OPEN,
        id,
        Buffer.from(
          JSON.stringify({
            service,
            method: request.method ?? "GET",
            path: request.url ?? "/",
            headers: collectHeaders(request),
          }),
          "utf8",
        ),
      );
      request.on("data", (chunk: Buffer) => {
        sendData(id, chunk);
      });
      request.on("end", () => {
        send(FRAME_END, id, Buffer.alloc(0));
      });
      request.on("aborted", () => {
        send(FRAME_CLOSE, id, Buffer.alloc(0));
      });
      response.on("close", () => {
        if (!response.writableEnded) send(FRAME_CLOSE, id, Buffer.alloc(0));
        pending.delete(id);
      });
    });
    server.listen(port, "0.0.0.0");
    return server;
  };

  listen(11434, "ollama");
  listen(8001, "rerank");
  listen(8000, "mineru");
  process.stdout.write(
    JSON.stringify({ event: "ai_relay_start", channel: channelPath, ports: [11434, 8001, 8000] }) +
      "\n",
  );
  process.on("exit", () => {
    for (const state of pending.values()) state.response.destroy();
    pending.clear();
    closeSync(fd);
  });
}

main();

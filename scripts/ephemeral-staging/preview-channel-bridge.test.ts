import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import test from "node:test";
import { startPreviewChannelBridge } from "./preview-channel-bridge.ts";

const FRAME_OPEN = 1;
const FRAME_DATA = 2;
const FRAME_END = 3;
const FRAME_CLOSE = 4;

function channelPath(name: string): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\gemastik-preview-bridge-${String(process.pid)}-${name}`;
  }
  return `/tmp/gemastik-preview-bridge-${String(process.pid)}-${name}.sock`;
}

function encodeFrame(type: number, id: number, payload: Buffer): Buffer {
  const frame = Buffer.alloc(9 + payload.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(id >>> 0, 1);
  frame.writeUInt32BE(payload.length, 5);
  payload.copy(frame, 9);
  return frame;
}

function post(url: string, body: Buffer): Promise<{ status: number; body: Buffer }> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: "/echo",
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(body.length),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) });
        });
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

void test("bridge kanal preview menangani frame terfragmentasi, payload besar, dan koneksi paralel", async () => {
  const socketPath = channelPath("echo");
  const sockets = new Set<Socket>();
  const pending = new Map<number, Buffer>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 9) {
        const type = buffer.readUInt8(0);
        const id = buffer.readUInt32BE(1);
        const length = buffer.readUInt32BE(5);
        if (buffer.length < 9 + length) break;
        const payload = buffer.subarray(9, 9 + length);
        buffer = buffer.subarray(9 + length);
        if (type === FRAME_OPEN) pending.set(id, Buffer.alloc(0));
        else if (type === FRAME_DATA) {
          const previous = pending.get(id) ?? Buffer.alloc(0);
          const next = Buffer.concat([previous, payload]);
          pending.set(id, next);
          const headerEnd = next.indexOf("\r\n\r\n");
          if (headerEnd >= 0) {
            const header = next.subarray(0, headerEnd).toString("utf8");
            const match = /^content-length:\s*([0-9]+)$/im.exec(header);
            const contentLength = match?.[1] ? Number.parseInt(match[1], 10) : 0;
            if (next.length >= headerEnd + 4 + contentLength) {
              const requestBody = next.subarray(headerEnd + 4, headerEnd + 4 + contentLength);
              pending.delete(id);
              const reply = Buffer.concat([Buffer.from("mulai\n"), requestBody]);
              const headerBuffer = Buffer.from(
                `HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: ${String(reply.length)}\r\nConnection: close\r\n\r\n`,
                "utf8",
              );
              const raw = Buffer.concat([headerBuffer, reply]);
              const frames: Buffer[] = [];
              for (let offset = 0; offset < raw.length; offset += 17000) {
                frames.push(encodeFrame(FRAME_DATA, id, raw.subarray(offset, offset + 17000)));
              }
              frames.push(encodeFrame(FRAME_END, id, Buffer.alloc(0)));
              const wire = Buffer.concat(frames);
              for (let offset = 0; offset < wire.length; offset += 13) {
                socket.write(wire.subarray(offset, offset + 13));
              }
              pending.set(id, Buffer.alloc(0));
            }
          }
        } else if (type === FRAME_END) {
          pending.delete(id);
        } else if (type === FRAME_CLOSE) {
          pending.delete(id);
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      resolve();
    });
  });
  const bridge = await startPreviewChannelBridge({
    channelSocketPath: socketPath,
    listenUrl: "http://127.0.0.1:0",
    readyTimeoutMs: 2000,
  });
  try {
    const payloadA = Buffer.alloc(120_000, 65);
    const payloadB = Buffer.alloc(65_537, 66);
    const [first, second] = await Promise.all([
      post(bridge.target, payloadA),
      post(bridge.target, payloadB),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.body.equals(Buffer.concat([Buffer.from("mulai\n"), payloadA])), true);
    assert.equal(second.body.equals(Buffer.concat([Buffer.from("mulai\n"), payloadB])), true);
  } finally {
    await bridge.close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
});

void test("bridge gagal tertutup bila kanal guest tidak menerima koneksi", async () => {
  await assert.rejects(
    startPreviewChannelBridge({
      channelSocketPath: channelPath("absent"),
      listenUrl: "http://127.0.0.1:0",
      readyTimeoutMs: 150,
    }),
  );
});

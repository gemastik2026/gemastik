import { connect, createServer } from "node:net";
import type { Server, Socket } from "node:net";

const FRAME_OPEN = 1;
const FRAME_DATA = 2;
const FRAME_END = 3;
const FRAME_CLOSE = 4;
const MAX_FRAME = 65536;

export interface PreviewChannelBridge {
  target: string;
  close(): Promise<void>;
}

function encodeFrame(type: number, id: number, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(9 + payload.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(id >>> 0, 1);
  frame.writeUInt32BE(payload.length, 5);
  payload.copy(frame, 9);
  return frame;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function connectWithRetry(socketPath: string, timeoutMs: number): Promise<Socket> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = connect(socketPath);
        const onError = (error: Error): void => {
          socket.destroy();
          reject(error);
        };
        socket.once("error", onError);
        socket.once("connect", () => {
          socket.off("error", onError);
          resolve(socket);
        });
      });
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(100);
    }
  }
}

export async function startPreviewChannelBridge(input: {
  channelSocketPath: string;
  listenUrl: string;
  readyTimeoutMs: number;
}): Promise<PreviewChannelBridge> {
  const listen = new URL(input.listenUrl);
  if (
    listen.protocol !== "http:" ||
    listen.hostname !== "127.0.0.1" ||
    !/^[0-9]{1,5}$/.test(listen.port) ||
    Number.parseInt(listen.port, 10) > 65535
  ) {
    throw new Error("Target bridge kanal preview wajib loopback HTTP");
  }
  const channel = await connectWithRetry(input.channelSocketPath, input.readyTimeoutMs);
  const clients = new Map<number, Socket>();
  let nextId = 1;
  let pending = Buffer.alloc(0);

  const send = (type: number, id: number, payload: Buffer): void => {
    if (channel.destroyed) return;
    channel.write(encodeFrame(type, id, payload));
  };
  const handleFrame = (type: number, id: number, payload: Buffer): void => {
    const client = clients.get(id);
    if (!client) return;
    if (type === FRAME_DATA) client.write(payload);
    else if (type === FRAME_END) client.end();
    else if (type === FRAME_CLOSE) {
      client.destroy();
      clients.delete(id);
    }
  };
  channel.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 9) {
      const type = pending.readUInt8(0);
      const id = pending.readUInt32BE(1);
      const length = pending.readUInt32BE(5);
      if (length > MAX_FRAME) {
        pending = Buffer.alloc(0);
        break;
      }
      if (pending.length < 9 + length) break;
      const payload = pending.subarray(9, 9 + length);
      pending = pending.subarray(9 + length);
      handleFrame(type, id, payload);
    }
  });
  channel.on("error", () => {
    for (const client of clients.values()) client.destroy();
    clients.clear();
  });
  channel.on("close", () => {
    for (const client of clients.values()) client.destroy();
    clients.clear();
  });

  const server: Server = createServer((client) => {
    const id = nextId;
    nextId += 1;
    if (nextId > 0xffffffff) nextId = 1;
    clients.set(id, client);
    send(FRAME_OPEN, id, Buffer.alloc(0));
    client.on("data", (chunk: Buffer) => {
      for (let offset = 0; offset < chunk.length; offset += MAX_FRAME) {
        send(FRAME_DATA, id, chunk.subarray(offset, offset + MAX_FRAME));
      }
    });
    client.on("end", () => {
      send(FRAME_END, id, Buffer.alloc(0));
    });
    client.on("error", () => {
      send(FRAME_CLOSE, id, Buffer.alloc(0));
      clients.delete(id);
    });
    client.on("close", () => {
      if (clients.get(id) === client) {
        send(FRAME_CLOSE, id, Buffer.alloc(0));
        clients.delete(id);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number.parseInt(listen.port, 10), "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  const port =
    address !== null && typeof address === "object"
      ? address.port
      : Number.parseInt(listen.port, 10);
  return {
    target: `http://127.0.0.1:${String(port)}`,
    async close() {
      for (const client of clients.values()) client.destroy();
      clients.clear();
      channel.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

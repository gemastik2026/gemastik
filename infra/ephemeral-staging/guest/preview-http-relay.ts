import { closeSync, openSync, read as fsRead, writeSync } from "node:fs";
import { connect } from "node:net";
import type { Socket } from "node:net";
import process from "node:process";

const FRAME_OPEN = 1;
const FRAME_DATA = 2;
const FRAME_END = 3;
const FRAME_CLOSE = 4;
const MAX_FRAME = 65536;

function encodeFrame(type: number, id: number, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(9 + payload.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(id >>> 0, 1);
  frame.writeUInt32BE(payload.length, 5);
  payload.copy(frame, 9);
  return frame;
}

function parseArgs(): { platform: string; ppid: string } {
  const args = process.argv.slice(2);
  let platform = "/dev/virtio-ports/preview-platform-http";
  let ppid = "/dev/virtio-ports/preview-ppid-http";
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--platform") platform = args[++index] ?? platform;
    else if (args[index] === "--ppid") ppid = args[++index] ?? ppid;
  }
  return { platform, ppid };
}

function relay(path: string, targetPort: number): void {
  const fd = openSync(path, "r+");
  const sockets = new Map<number, Socket>();
  let pending = Buffer.alloc(0);

  const send = (type: number, id: number, payload: Buffer): void => {
    try {
      writeSync(fd, encodeFrame(type, id, payload));
    } catch {
      void 0;
    }
  };
  const sendAll = (type: number, id: number, data: Buffer): void => {
    for (let offset = 0; offset < data.length; offset += MAX_FRAME) {
      send(type, id, data.subarray(offset, offset + MAX_FRAME));
    }
  };

  const handleFrame = (type: number, id: number, payload: Buffer): void => {
    if (type === FRAME_OPEN) {
      const socket = connect({ host: "127.0.0.1", port: targetPort });
      sockets.set(id, socket);
      socket.on("data", (chunk: Buffer) => {
        sendAll(FRAME_DATA, id, chunk);
      });
      socket.on("end", () => {
        send(FRAME_END, id, Buffer.alloc(0));
      });
      socket.on("error", () => {
        send(FRAME_CLOSE, id, Buffer.alloc(0));
        sockets.delete(id);
      });
      socket.on("close", () => {
        send(FRAME_CLOSE, id, Buffer.alloc(0));
        sockets.delete(id);
      });
      return;
    }
    const socket = sockets.get(id);
    if (!socket) return;
    if (type === FRAME_DATA) socket.write(payload);
    else if (type === FRAME_END) socket.end();
    else if (type === FRAME_CLOSE) {
      socket.destroy();
      sockets.delete(id);
    }
  };

  const consume = (): void => {
    while (pending.length >= 9) {
      const type = pending.readUInt8(0);
      const id = pending.readUInt32BE(1);
      const length = pending.readUInt32BE(5);
      if (length > MAX_FRAME) {
        pending = Buffer.alloc(0);
        return;
      }
      if (pending.length < 9 + length) return;
      const payload = pending.subarray(9, 9 + length);
      pending = pending.subarray(9 + length);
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
      pending = Buffer.concat([pending, buffer.subarray(0, bytesRead)]);
      consume();
      setImmediate(readLoop);
    });
  };
  process.on("exit", () => {
    for (const socket of sockets.values()) socket.destroy();
    closeSync(fd);
  });
  readLoop();
  process.stdout.write(JSON.stringify({ event: "relay_start", path, targetPort }) + "\n");
}

const args = parseArgs();
relay(args.platform, 3000);
relay(args.ppid, 8080);

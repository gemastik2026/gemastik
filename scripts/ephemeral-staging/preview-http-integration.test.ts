import assert from "node:assert/strict";
import { request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { startPreviewChannelBridge } from "./preview-channel-bridge.ts";
import { createPreviewProxyServer } from "./preview-proxy.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import {
  TEST_TLS_CERT_BODY,
  TEST_TLS_KEY_BODY,
  testSocketPath,
  testTlsPem,
} from "./preview-test-support.ts";

const CONTRACT_FILE = fileURLToPath(
  new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
);
const BASE_CONTRACT = loadPreviewContract(CONTRACT_FILE);
const CONTRACT = {
  ...BASE_CONTRACT,
  proxy: { ...BASE_CONTRACT.proxy, revocationSweepMs: 50, upstreamTimeoutMs: 5000 },
};
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA = "a".repeat(40);
const BASE = "d".repeat(40);
const TEST_CA = testTlsPem("CERTIFICATE", TEST_TLS_CERT_BODY);
const FRAME_DATA = 2;
const FRAME_END = 3;

function encodeFrame(type: number, id: number, payload: Buffer): Buffer {
  const frame = Buffer.alloc(9 + payload.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(id >>> 0, 1);
  frame.writeUInt32BE(payload.length, 5);
  payload.copy(frame, 9);
  return frame;
}

void test("integrasi proxy TLS, bridge kanal, dan guest HTTP mengirim request tanpa header terlarang", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-http-integration-"));
  const channelPath = testSocketPath(root, "channel-int");
  const proxyPath = testSocketPath(root, "proxy-int");
  const channelSockets = new Set<Socket>();
  const channelServer: Server = createServer((socket) => {
    channelSockets.add(socket);
    socket.on("close", () => channelSockets.delete(socket));
    let buffer = Buffer.alloc(0);
    const pending = new Map<number, Buffer>();
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 9) {
        const type = buffer.readUInt8(0);
        const id = buffer.readUInt32BE(1);
        const length = buffer.readUInt32BE(5);
        if (buffer.length < 9 + length) break;
        const payload = buffer.subarray(9, 9 + length);
        buffer = buffer.subarray(9 + length);
        if (type === FRAME_DATA) {
          const next = Buffer.concat([pending.get(id) ?? Buffer.alloc(0), payload]);
          const headerEnd = next.indexOf("\r\n\r\n");
          if (headerEnd >= 0) {
            const rawHeader = next.subarray(0, headerEnd).toString("utf8");
            const body = Buffer.from(rawHeader, "utf8");
            const response = Buffer.concat([
              Buffer.from(
                `HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${String(body.length)}\r\nConnection: close\r\n\r\n`,
                "utf8",
              ),
              body,
            ]);
            socket.write(encodeFrame(FRAME_DATA, id, response));
            socket.write(encodeFrame(FRAME_END, id, Buffer.alloc(0)));
            pending.delete(id);
          } else {
            pending.set(id, next);
          }
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    channelServer.once("error", reject);
    channelServer.listen(channelPath, () => {
      resolve();
    });
  });
  const bridge = await startPreviewChannelBridge({
    channelSocketPath: channelPath,
    listenUrl: "http://127.0.0.1:0",
    readyTimeoutMs: 2000,
  });
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  queue.subscribePreview({
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    headSha: SHA,
    baseSha: BASE,
    targetBranch: "staging",
    headRepositoryId: REPO_ID,
    headRepository: REPO,
    isFork: false,
    actorId: 141229114,
    actorLogin: "mfaishalif",
    source: "label",
    now: clock.value,
  });
  for (const check of CONTRACT.requiredChecks) {
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA,
      checkName: check.name,
      passed: true,
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now: clock.value,
    });
  }
  const session = queue.reserveSession({
    kind: "preview",
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    candidateSha: SHA,
    baseSha: BASE,
    owner: "preview:142",
    hostLockOwner: "preview:142",
    hostLockRunKey: "preview-142",
    now: clock.value,
  });
  const ready = queue.markSessionReady({
    sessionId: session.id,
    generation: session.generation,
    platformHostname: "pr-142.preview.localhost",
    ppidHostname: "ppid-pr-142.preview.localhost",
    environment: "preview-pr-142",
    sessionTtlMs: CONTRACT.sessionTtlMs,
    maxSessionTtlMs: CONTRACT.maxSessionTtlMs,
    now: clock.value,
  });
  queue.activateRoutes(
    ready.id,
    ready.generation,
    [
      {
        hostname: "pr-142.preview.localhost",
        service: "platform",
        target: bridge.target,
      },
    ],
    clock.value,
  );
  const proxyServer = createPreviewProxyServer({
    contract: CONTRACT,
    stateRoot: root,
    socketPath: proxyPath,
    tlsCertPem: testTlsPem("CERTIFICATE", TEST_TLS_CERT_BODY),
    tlsKeyPem: testTlsPem("PRIVATE KEY", TEST_TLS_KEY_BODY),
    now: () => clock.value,
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(proxyPath, () => {
      resolve();
    });
  });
  try {
    const bodyText = await new Promise<string>((resolve, reject) => {
      const request = httpsRequest(
        {
          socketPath: proxyPath,
          servername: "pr-142.preview.localhost",
          ca: TEST_CA,
          path: "/api/health?x=1",
          headers: {
            host: "pr-142.preview.localhost:13443",
            "cf-access-jwt-assertion": "rahasia",
            "x-preview-authenticated-email": "palsu@example.com",
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            resolve(Buffer.concat(chunks).toString("utf8"));
          });
          response.on("error", reject);
        },
      );
      request.on("error", reject);
      request.end();
    });
    assert.equal(bodyText.includes("GET /api/health?x=1 HTTP/1.1"), true);
    assert.equal(bodyText.includes("x-forwarded-host: pr-142.preview.localhost"), true);
    assert.equal(bodyText.toLowerCase().includes("cf-access-jwt-assertion"), false);
    assert.equal(bodyText.includes("x-preview-authenticated-email"), false);
  } finally {
    proxyServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      proxyServer.close(() => {
        resolve();
      });
    });
    await bridge.close();
    for (const socket of channelSockets) socket.destroy();
    await new Promise<void>((resolve) => {
      channelServer.close(() => {
        resolve();
      });
    });
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

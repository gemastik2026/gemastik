import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { createPreviewProxyServer } from "./preview-proxy.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { isRecord } from "./util.ts";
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

function readBody(response: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    response.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    response.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    response.on("error", reject);
  });
}

function requestThrough(input: {
  socketPath: string;
  host: string;
  path?: string;
  headers?: Record<string, string>;
  method?: string;
  body?: string;
}): Promise<{
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      {
        socketPath: input.socketPath,
        servername: input.host,
        ca: TEST_CA,
        path: input.path ?? "/",
        method: input.method ?? "GET",
        headers: {
          host: `${input.host}:13443`,
          ...(input.body !== undefined
            ? { "content-length": String(Buffer.byteLength(input.body, "utf8")) }
            : {}),
          ...(input.headers ?? {}),
        },
      },
      (response) => {
        void readBody(response).then((body) => {
          resolve({
            status: response.statusCode ?? 0,
            body,
            headers: response.headers,
          });
        });
      },
    );
    request.on("error", reject);
    request.end(input.body);
  });
}

void test("proxy TLS Unix socket meneruskan host aktif, membuang header terlarang, dan menolak host/SNI salah", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-proxy-tls-"));
  const socketPath = testSocketPath(root, "web");
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const upstreamServer = createServer((request: IncomingMessage, response: ServerResponse) => {
    void readBody(request).then((body) => {
      response.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": "preview_session=abc; Domain=.preview.localhost; Path=/; HttpOnly; Secure",
      });
      const payload = {
        host: request.headers.host,
        path: request.url,
        method: request.method,
        body,
        origin: request.headers.origin ?? null,
        nextAction: request.headers["next-action"] ?? null,
        forwardedHost: request.headers["x-forwarded-host"] ?? null,
        forwardedProto: request.headers["x-forwarded-proto"] ?? null,
        forwardedPort: request.headers["x-forwarded-port"] ?? null,
        leakedToken: request.headers["cf-access-jwt-assertion"] ?? null,
        leakedIdentity: request.headers["x-preview-authenticated-email"] ?? null,
      };
      response.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolve, reject) => {
    upstreamServer.once("error", reject);
    upstreamServer.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = upstreamServer.address();
  assert.ok(address !== null && typeof address !== "string");
  const upstreamTarget = `http://127.0.0.1:${String(address.port)}`;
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
    actorLogin: "owner",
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
    [{ hostname: "pr-142.preview.localhost", service: "platform", target: upstreamTarget }],
    clock.value,
  );
  const proxyServer = createPreviewProxyServer({
    contract: CONTRACT,
    stateRoot: root,
    socketPath,
    tlsCertPem: testTlsPem("CERTIFICATE", TEST_TLS_CERT_BODY),
    tlsKeyPem: testTlsPem("PRIVATE KEY", TEST_TLS_KEY_BODY),
    now: () => clock.value,
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(socketPath, () => {
      resolve();
    });
  });
  try {
    const ok = await requestThrough({
      socketPath,
      host: "pr-142.preview.localhost",
      path: "/api/health",
      headers: {
        "cf-access-jwt-assertion": "rahasia",
        "cf-access-authenticated-user-email": "palsu@example.com",
        "x-preview-authenticated-email": "palsu@example.com",
        cookie: "preview_session=abc",
      },
    });
    assert.equal(ok.status, 200);
    const body: unknown = JSON.parse(ok.body);
    assert.ok(isRecord(body));
    assert.equal(body["leakedToken"], null);
    assert.equal(body["leakedIdentity"], null);
    assert.equal(body["host"], "pr-142.preview.localhost:13443");
    assert.equal(body["forwardedHost"], "pr-142.preview.localhost:13443");
    assert.equal(body["forwardedProto"], "https");
    assert.equal(body["forwardedPort"], "13443");
    assert.equal(ok.headers["cache-control"], "private, no-store");
    const action = await requestThrough({
      socketPath,
      host: "pr-142.preview.localhost",
      path: "/login",
      method: "POST",
      body: "payload-server-action",
      headers: {
        "content-type": "text/plain;charset=UTF-8",
        origin: "https://pr-142.preview.localhost:13443",
        "next-action": "action-123",
        "x-forwarded-host": "evil.example:9999",
        "x-forwarded-port": "9999",
      },
    });
    assert.equal(action.status, 200);
    const actionBody: unknown = JSON.parse(action.body);
    assert.ok(isRecord(actionBody));
    assert.equal(actionBody["method"], "POST");
    assert.equal(actionBody["body"], "payload-server-action");
    assert.equal(actionBody["host"], "pr-142.preview.localhost:13443");
    assert.equal(actionBody["forwardedHost"], "pr-142.preview.localhost:13443");
    assert.equal(actionBody["forwardedProto"], "https");
    assert.equal(actionBody["forwardedPort"], "13443");
    assert.equal(actionBody["origin"], "https://pr-142.preview.localhost:13443");
    assert.equal(actionBody["nextAction"], "action-123");
    const cookies = ok.headers["set-cookie"];
    assert.ok(Array.isArray(cookies));
    assert.equal(cookies[0]?.includes("Domain="), false);
    const unknown = await requestThrough({
      socketPath,
      host: "pr-143.preview.localhost",
    });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body, "route_absent");
    const mismatch = await new Promise<number>((resolve, reject) => {
      const request = httpsRequest(
        {
          socketPath,
          servername: "pr-143.preview.localhost",
          ca: TEST_CA,
          path: "/",
          headers: { host: "pr-142.preview.localhost:13443" },
        },
        (response) => {
          void readBody(response).then(() => {
            resolve(response.statusCode ?? 0);
          });
        },
      );
      request.on("error", reject);
      request.end();
    });
    assert.equal(mismatch, 410);
  } finally {
    proxyServer.closeAllConnections();
    upstreamServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      proxyServer.close(() => {
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      upstreamServer.close(() => {
        resolve();
      });
    });
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("proxy memutus koneksi streaming saat route dicabut", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-proxy-revoke-"));
  const socketPath = testSocketPath(root, "web");
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const upstreamServer = createServer((_request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.write("awal\n");
    const timer = setInterval(() => {
      response.write("data\n");
    }, 20);
    response.on("close", () => {
      clearInterval(timer);
    });
  });
  await new Promise<void>((resolve, reject) => {
    upstreamServer.once("error", reject);
    upstreamServer.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = upstreamServer.address();
  assert.ok(address !== null && typeof address !== "string");
  const upstreamTarget = `http://127.0.0.1:${String(address.port)}`;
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
    actorLogin: "owner",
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
    [{ hostname: "pr-142.preview.localhost", service: "platform", target: upstreamTarget }],
    clock.value,
  );
  const proxyServer = createPreviewProxyServer({
    contract: CONTRACT,
    stateRoot: root,
    socketPath,
    tlsCertPem: testTlsPem("CERTIFICATE", TEST_TLS_CERT_BODY),
    tlsKeyPem: testTlsPem("PRIVATE KEY", TEST_TLS_KEY_BODY),
    now: () => clock.value,
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(socketPath, () => {
      resolve();
    });
  });
  try {
    const closed = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (value: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const timer = setTimeout(() => {
        finish(false);
      }, 4000);
      timer.unref();
      const request = httpsRequest(
        {
          socketPath,
          servername: "pr-142.preview.localhost",
          ca: TEST_CA,
          path: "/stream",
          headers: { host: "pr-142.preview.localhost:13443" },
        },
        (response) => {
          let received = "";
          let revoked = false;
          response.on("data", (chunk: Buffer | string) => {
            received += chunk.toString();
            if (!revoked && received.includes("awal")) {
              revoked = true;
              queue.stopPreview({
                repositoryId: REPO_ID,
                prNumber: 142,
                reason: "stop",
                now: clock.value,
              });
            }
          });
          response.on("aborted", () => {
            finish(true);
          });
          response.on("close", () => {
            finish(revoked);
          });
          response.on("error", () => {
            finish(true);
          });
        },
      );
      request.on("error", () => {
        finish(true);
      });
      request.end();
    });
    assert.equal(closed, true);
  } finally {
    proxyServer.closeAllConnections();
    upstreamServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      proxyServer.close(() => {
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      upstreamServer.close(() => {
        resolve();
      });
    });
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

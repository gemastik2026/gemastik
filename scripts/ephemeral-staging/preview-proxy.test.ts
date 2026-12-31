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
const KEY_BODY =
  [
    "MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIB",
    "AQC0odOsZGDVqj/rIlZJHgmbEjtbsVmuzOC8lAEhuqtqJUXe",
    "GrnJuIsCoA1M54GNoRB3ya7zy24sJmH5Lr9OjVqm0DIDlGq4",
    "s/9IXNqpjV8luOzPI9RgaSnGV0W1lAprmVrbDO3KkkB5QoJC",
    "ZuJMFSXeTzNEWjL+azANORtIo6eJcFxbnHnEEU4vB0DOzWWO",
    "aJmAra0k4ro/tq9bHS5RiQ7LlCmInJmyTTKwLm/YqCslMKjW",
    "z6EhaJ6F+UYxWHyJKMOZLykNm1lKEAjfReybdUmRUdMikcfj",
    "dLqiCJnEyp61xD6CQ02pBQjPjWhKddYGHiez3nZ6a4FxVwAV",
    "wCXLTl7RAgMBAAECggEAUUFOwAjziooocLSkjgWmGozsCMZR",
    "6pEdM5d8ntijDX+w20W4d6a9WbP357VokPZ4OvqN6fuEFvY5",
    "Mme2BTcPJWUYaoXUMDxARSQH9Se0OnrihBfBDJGiCifuIs1y",
    "lo6I0WsSeQKrYCDsCcTQXZtRypxkGoZc1BgRqJEc1eNQlUEl",
    "wtVwclfLTVTjM6+/dEB0UVY7hJsb5TRuuvkXyuhRQaATF93K",
    "W4jR/Q0QEQ0s1DopCB4MSMUdhMnqFfaDrhfze7+2CKlC8wtB",
    "suERKp7WWRqp7W0fUMplpmjzgq6R58qEHpfkGT8fiTQ5/CWn",
    "x2L86ba1RERWDcS3nA7ezXqOBQKBgQDXb93z0qCw7abfJwNg",
    "NaeSYO/z09Qxi/jwRE4W+xt0Bjz3DDUcyhpyaSE1a/fM8A82",
    "bUAIsAUbIiDYHp1I8D0KTf3vAB6lp30/AtN+CqTeKNTwrIz2",
    "f1puIbS06Xh/EQv5LtHe4wNnhtxSSHMZiZUmHzJeR7Ym3Z5a",
    "eNV9p7FpxwKBgQDWpFreRjB4zzQSxNy06TA97YB/VEgXy7ay",
    "Khi/RNoGrFrqjUcEpUXDdyzuTbH5ugGuIq0kY4SCHUdxEe+T",
    "QAoBzdWx/JzGAb5QEHjkXpsTpNjeiQbVsuZbz+PTHFezuJWJ",
    "j3a5QoSbJE9ICg4GihwPRMT5HHS16yHIv6NUzMqypwKBgQCP",
    "HuAipODf6WGcifxyI/LpCcEfCLDFIaoFZDtEhRld4O8LaG64",
    "a4NaUoEfTlTXLvvMOpP5sYYS2n9bVCtFU2QZvmpeJoQ1pKlN",
    "/QCnkUap2BJuuRMEhuJ6m6XDMf882wRLTFFccw/F7Q/dEgh1",
    "BLOzGbKKc7WM6FnU3MVnrsnr7QKBgQCyaMaG/vyHTmNQPoXd",
    "cf6BWwp1y85oyRFAojETut0mstiXIXsoZ1/HiyWzpq0KkAuZ",
    "fIVCO94GcOPTHj9uu8oVmcvIN9rv0r8nuali2Sg5ecoxnuAp",
    "fJxxMCmEboiPgBv7zV23u4yRj+q+TG1ADkgogNbg4UA5fgoE",
    "3RWcBOVu/QKBgQC7skg0DUe8bS9ERlpPJvASS7NNmMSIaz43",
    "yuvD5sRRGPa8sy3JvMY+sdVcXywB7Cw6/9y8a5x5sHFpKNVG",
    "SooqzUbtXSHSyPrrrt/C1CWtK6wNIumNCok4lkMME/5xQO8/",
    "Ms0CuW4sTLgIrPZYQ4+mqmkeVg7CapFF4bu8xsoFGw=="
  ].join("");
const CERT_BODY =
  [
    "MIIDPTCCAiWgAwIBAgIUMohIq8rdHtYaKNJHUl+pi9jOX8ww",
    "DQYJKoZIhvcNAQELBQAwHjEcMBoGA1UEAwwTKi5wcmV2aWV3",
    "LmxvY2FsaG9zdDAeFw0yNjEyMzEwNTAxNDdaFw0zNjEyMjgw",
    "NTAxNDdaMB4xHDAaBgNVBAMMEyoucHJldmlldy5sb2NhbGhv",
    "c3QwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQC0",
    "odOsZGDVqj/rIlZJHgmbEjtbsVmuzOC8lAEhuqtqJUXeGrnJ",
    "uIsCoA1M54GNoRB3ya7zy24sJmH5Lr9OjVqm0DIDlGq4s/9I",
    "XNqpjV8luOzPI9RgaSnGV0W1lAprmVrbDO3KkkB5QoJCZuJM",
    "FSXeTzNEWjL+azANORtIo6eJcFxbnHnEEU4vB0DOzWWOaJmA",
    "ra0k4ro/tq9bHS5RiQ7LlCmInJmyTTKwLm/YqCslMKjWz6Eh",
    "aJ6F+UYxWHyJKMOZLykNm1lKEAjfReybdUmRUdMikcfjdLqi",
    "CJnEyp61xD6CQ02pBQjPjWhKddYGHiez3nZ6a4FxVwAVwCXL",
    "Tl7RAgMBAAGjczBxMB0GA1UdDgQWBBT+066nTlW9w2AIAX/k",
    "nfcZjp0+6zAfBgNVHSMEGDAWgBT+066nTlW9w2AIAX/knfcZ",
    "jp0+6zAPBgNVHRMBAf8EBTADAQH/MB4GA1UdEQQXMBWCEyou",
    "cHJldmlldy5sb2NhbGhvc3QwDQYJKoZIhvcNAQELBQADggEB",
    "AB4IX6wq5r4PxEPFdb316Z1pNBH8H5WLpQqyEPof34JkrU1e",
    "Si2fm1tx2yUXrB2qmmaVAQvcFgN5oPzusJOJ9cE3HAO+qso1",
    "WppV5s81EpDZ7HV40Pc9KEoczdgqxp243jkP1LZdwWehwdpH",
    "FCDrZdT4ADcaU9rUDhG3n6NNlExm5GqgcWnjZbTL/iJ11Lzp",
    "VHwtckbtoe+bQqUa/RMmaOrQf1UncCphQ/V0WucAWkrkBdih",
    "7OAfN1rT2yCYFRKgryou1OiIDBi1OUYaZaGIxRTPfRRrFvQ7",
    "kY7RczwTZt5PJOb9c3kpFd5I8GwyJhkCjZZ1s+l0e3pFo11h",
    "Ek+IUpU="
  ].join("");

function testSocketPath(root: string, name: string): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\gemastik-preview-${String(process.pid)}-${name}`;
  }
  return path.join(root, `${name}.sock`);
}

function pem(label: string, body: string): string {
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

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
        rejectUnauthorized: false,
        path: input.path ?? "/",
        method: "GET",
        headers: { host: `${input.host}:13443`, ...(input.headers ?? {}) },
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
    request.end();
  });
}

void test("proxy TLS Unix socket meneruskan host aktif, membuang header terlarang, dan menolak host/SNI salah", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-proxy-tls-"));
  const socketPath = testSocketPath(root, "web");
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const upstreamServer = createServer((request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "preview_session=abc; Domain=.preview.localhost; Path=/; HttpOnly; Secure",
    });
    response.end(
      JSON.stringify({
        host: request.headers.host,
        path: request.url,
        leakedToken: request.headers["cf-access-jwt-assertion"] ?? null,
        leakedIdentity: request.headers["x-preview-authenticated-email"] ?? null,
        forwardedHost: request.headers["x-forwarded-host"] ?? null,
      }),
    );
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
    actorId: 100000001,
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
    tlsCertPem: pem("CERTIFICATE", CERT_BODY),
    tlsKeyPem: pem("PRIVATE KEY", KEY_BODY),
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
    assert.equal(body["forwardedHost"], "pr-142.preview.localhost");
    assert.equal(ok.headers["cache-control"], "private, no-store");
    const cookies = ok.headers["set-cookie"];
    assert.ok(Array.isArray(cookies));
    assert.equal(cookies[0]?.includes("Domain="), false);
    const unknown = await requestThrough({
      socketPath,
      host: "pr-143.preview.localhost",
    });
    assert.equal(unknown.status, 404);
    const mismatch = await new Promise<number>((resolve, reject) => {
      const request = httpsRequest(
        {
          socketPath,
          servername: "pr-143.preview.localhost",
          rejectUnauthorized: false,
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
    actorId: 100000001,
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
    tlsCertPem: pem("CERTIFICATE", CERT_BODY),
    tlsKeyPem: pem("PRIVATE KEY", KEY_BODY),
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
          rejectUnauthorized: false,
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

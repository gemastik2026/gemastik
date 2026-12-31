import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import {
  createCloudflareAccessVerifier,
  createPreviewProxyServer,
  validatePreviewAccessConfig,
} from "./preview-proxy.ts";
import type { PreviewAccessConfig } from "./preview-proxy.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { isRecord } from "./util.ts";

const CONTRACT_FILE = fileURLToPath(
  new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
);
const CONTRACT = loadPreviewContract(CONTRACT_FILE);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA = "a".repeat(40);
const BASE = "d".repeat(40);

function accessConfig(): PreviewAccessConfig {
  return validatePreviewAccessConfig({
    schemaVersion: 1,
    teamDomain: "https://team.cloudflareaccess.example",
    issuer: "https://team.cloudflareaccess.example",
    audience: "aud-preview",
    allowedEmails: ["reviewer@example.com"],
    allowedEmailDomains: ["example.com"],
    jwksUrl: "https://team.cloudflareaccess.example/cdn-cgi/access/certs",
    allowedAlgorithms: ["RS256"],
    clockToleranceSeconds: 30,
    stripHeaders: [
      "cf-access-jwt-assertion",
      "cf-access-authenticated-user-email",
      "cf-access-client-id",
      "cf-access-client-secret",
      "cf-authorization",
    ],
    cookie: {
      domain: "preview.example.com",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
    },
  });
}

function encodeJwtPart(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

void test("konfigurasi akses preview ketat menolak algoritma, header, dan anggota yang tidak aman", () => {
  const base = accessConfig();
  assert.equal(base.allowedAlgorithms[0], "RS256");
  const raw = {
    schemaVersion: 1,
    teamDomain: "https://team.cloudflareaccess.example",
    issuer: "https://team.cloudflareaccess.example",
    audience: "aud-preview",
    allowedEmails: ["reviewer@example.com"],
    allowedEmailDomains: ["example.com"],
    jwksUrl: "https://team.cloudflareaccess.example/cdn-cgi/access/certs",
    allowedAlgorithms: ["none"],
    clockToleranceSeconds: 30,
    stripHeaders: [
      "cf-access-jwt-assertion",
      "cf-access-authenticated-user-email",
      "cf-access-client-id",
      "cf-access-client-secret",
      "cf-authorization",
    ],
    cookie: { domain: "preview.example.com", secure: true, httpOnly: true, sameSite: "lax" },
  };
  assert.throws(() => validatePreviewAccessConfig(raw), /RS256/);
  assert.throws(
    () =>
      validatePreviewAccessConfig({
        ...raw,
        allowedAlgorithms: ["RS256"],
        stripHeaders: ["cf-access-jwt-assertion"],
      }),
    /stripHeaders/,
  );
  assert.throws(
    () =>
      validatePreviewAccessConfig({
        ...raw,
        allowedAlgorithms: ["RS256"],
        allowedEmails: [],
        allowedEmailDomains: [],
      }),
    /membatasi anggota/,
  );
});

void test("verifier JWT Cloudflare Access memeriksa tanda tangan, issuer, audience, waktu, dan anggota", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const now = { value: new Date("2026-01-01T00:00:00Z") };
  const verifier = createCloudflareAccessVerifier(accessConfig(), {
    now: () => now.value,
    fetchJwks: () =>
      Promise.resolve({ keys: [{ ...jwk, kid: "kunci-1", alg: "RS256", use: "sig" }] }),
  });
  const makeToken = (overrides: Record<string, unknown> = {}, kid = "kunci-1"): string => {
    const header = encodeJwtPart({ alg: "RS256", typ: "JWT", kid });
    const payload = encodeJwtPart({
      iss: "https://team.cloudflareaccess.example",
      aud: ["aud-preview"],
      email: "reviewer@example.com",
      sub: "user-1",
      exp: Math.floor(now.value.getTime() / 1000) + 300,
      nbf: Math.floor(now.value.getTime() / 1000) - 10,
      ...overrides,
    });
    const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString(
      "base64url",
    );
    return `${header}.${payload}.${signature}`;
  };
  const valid = await verifier({ token: makeToken(), hostname: "pr-142.preview.example.com" });
  assert.ok(valid);
  assert.equal(valid.email, "reviewer@example.com");
  assert.equal(valid.member, true);
  const nonMember = await verifier({
    token: makeToken({ email: "luar@contoh.test" }),
    hostname: "pr-142.preview.example.com",
  });
  assert.ok(nonMember);
  assert.equal(nonMember.member, false);
  assert.equal(
    await verifier({
      token: makeToken({ aud: "aud-lain" }),
      hostname: "pr-142.preview.example.com",
    }),
    null,
  );
  assert.equal(
    await verifier({
      token: makeToken({ iss: "https://issuer-jahat.example" }),
      hostname: "pr-142.preview.example.com",
    }),
    null,
  );
  assert.equal(
    await verifier({
      token: makeToken({ exp: Math.floor(now.value.getTime() / 1000) - 100 }),
      hostname: "pr-142.preview.example.com",
    }),
    null,
  );
  assert.equal(
    await verifier({
      token: makeToken({}, "kunci-lain"),
      hostname: "pr-142.preview.example.com",
    }),
    null,
  );
  assert.equal(
    await verifier({ token: "bukan-jwt", hostname: "pr-142.preview.example.com" }),
    null,
  );
});

function readRequestBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
    });
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });
}

function requestThrough(
  port: number,
  host: string,
  headers: Record<string, string>,
): Promise<{
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { hostname: "127.0.0.1", port, path: "/", method: "GET", headers: { host, ...headers } },
      (response) => {
        void readRequestBody(response).then((body) => {
          resolve({ status: response.statusCode ?? 0, body, headers: response.headers });
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
}

void test("proxy HTTP hanya meneruskan host aktif ke upstream privat dan menolak akses tidak sah", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-proxy-http-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const upstreamServer = createServer((request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(200, {
      "content-type": "application/json",
      ...(typeof request.headers["x-preview-authenticated-email"] === "string"
        ? { "x-seen-email": request.headers["x-preview-authenticated-email"] }
        : {}),
      ...(typeof request.headers["cf-access-jwt-assertion"] === "string"
        ? { "x-leaked-token": request.headers["cf-access-jwt-assertion"] }
        : { "x-token-stripped": "true" }),
    });
    response.end(JSON.stringify({ host: request.headers.host, path: request.url }));
  });
  await new Promise<void>((resolve, reject) => {
    upstreamServer.once("error", reject);
    upstreamServer.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const upstreamAddress = upstreamServer.address();
  assert.ok(upstreamAddress !== null && typeof upstreamAddress !== "string");
  const upstreamTarget = `http://127.0.0.1:${String(upstreamAddress.port)}`;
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
    actorId: 10,
    actorLogin: "reviewer",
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
    platformHostname: "pr-142.preview.example.com",
    ppidHostname: "ppid-pr-142.preview.example.com",
    environment: "preview-pr-142",
    sessionTtlMs: CONTRACT.sessionTtlMs,
    maxSessionTtlMs: CONTRACT.maxSessionTtlMs,
    now: clock.value,
  });
  queue.activateRoutes(
    ready.id,
    ready.generation,
    [{ hostname: "pr-142.preview.example.com", service: "platform", target: upstreamTarget }],
    clock.value,
  );
  const proxyServer = createPreviewProxyServer({
    contractFile: CONTRACT_FILE,
    stateRoot: root,
    accessConfig: accessConfig(),
    now: () => clock.value,
    verifyAccess: ({ token }) =>
      Promise.resolve(
        token === "token-valid"
          ? { email: "reviewer@example.com", subject: "u1", member: true }
          : token === "token-luar"
            ? { email: "luar@example.com", subject: "u2", member: false }
            : null,
      ),
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const proxyAddress = proxyServer.address();
  assert.ok(proxyAddress !== null && typeof proxyAddress !== "string");
  try {
    const ok = await requestThrough(proxyAddress.port, "pr-142.preview.example.com", {
      "cf-access-jwt-assertion": "token-valid",
      cookie: "preview_session=abc",
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["x-seen-email"], "reviewer@example.com");
    assert.equal(ok.headers["x-token-stripped"], "true");
    assert.equal(ok.headers["x-leaked-token"], undefined);
    const parsed: unknown = JSON.parse(ok.body);
    assert.ok(isRecord(parsed));
    assert.equal(parsed["host"], `127.0.0.1:${String(upstreamAddress.port)}`);
    const forbidden = await requestThrough(proxyAddress.port, "pr-142.preview.example.com", {
      "cf-access-jwt-assertion": "token-luar",
    });
    assert.equal(forbidden.status, 403);
    const missing = await requestThrough(proxyAddress.port, "pr-142.preview.example.com", {});
    assert.equal(missing.status, 401);
    const unknown = await requestThrough(proxyAddress.port, "pr-999.preview.example.com", {
      "cf-access-jwt-assertion": "token-valid",
    });
    assert.equal(unknown.status, 404);
  } finally {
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

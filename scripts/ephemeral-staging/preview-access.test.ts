import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import {
  authorizePreviewProxyRequest,
  buildLightweightProxyConfig,
  buildPreviewEnvironment,
  expectedPreviewHostnames,
  resolvePreviewRoute,
  sessionRoutesHealthy,
} from "./preview-access.ts";
import { PreviewQueueStore } from "./preview-queue.ts";

const CONTRACT = loadPreviewContract(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
  ),
);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const BASE = "d".repeat(40);

function withReadySession<T>(
  callback: (context: {
    root: string;
    clock: { value: Date };
    queue: PreviewQueueStore;
  }) => Promise<T> | T,
): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), "preview-access-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  for (const prNumber of [142, 143]) {
    const headSha = prNumber === 142 ? SHA_A : SHA_B;
    queue.subscribePreview({
      repositoryId: REPO_ID,
      repository: REPO,
      prNumber,
      headSha,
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
        prNumber,
        headSha,
        checkName: check.name,
        passed: true,
        requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
        now: clock.value,
      });
    }
  }
  const first = queue.reserveSession({
    kind: "preview",
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    candidateSha: SHA_A,
    baseSha: BASE,
    owner: "preview:142",
    hostLockOwner: "preview:142",
    hostLockRunKey: "preview-142",
    now: clock.value,
  });
  const ready = queue.markSessionReady({
    sessionId: first.id,
    generation: first.generation,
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
    [
      {
        hostname: "pr-142.preview.example.com",
        service: "platform",
        target: "http://10.0.0.142:3000",
      },
      {
        hostname: "ppid-pr-142.preview.example.com",
        service: "ppid-gateway",
        target: "http://10.0.0.142:4000",
      },
    ],
    clock.value,
  );
  return Promise.resolve()
    .then(() => callback({ root, clock, queue }))
    .finally(() => {
      queue.close();
      rmSync(root, { recursive: true, force: true });
    });
}

void test("proxy hanya meneruskan hostname persis milik generasi aktif tanpa fallback", async () => {
  await withReadySession(({ queue, clock }) => {
    assert.deepEqual(expectedPreviewHostnames(CONTRACT, 142), {
      platform: "pr-142.preview.example.com",
      ppid: "ppid-pr-142.preview.example.com",
    });
    const activeSession = queue.getActiveSession();
    assert.ok(activeSession);
    assert.equal(sessionRoutesHealthy(activeSession), true);
    const platform = resolvePreviewRoute(
      queue,
      CONTRACT,
      "pr-142.preview.example.com",
      clock.value,
    );
    assert.equal(platform.reason, "ok");
    assert.equal(platform.route?.service, "platform");
    const ppid = resolvePreviewRoute(
      queue,
      CONTRACT,
      "ppid-pr-142.preview.example.com",
      clock.value,
    );
    assert.equal(ppid.reason, "ok");
    assert.equal(ppid.route?.service, "ppid-gateway");
    const unknown = resolvePreviewRoute(queue, CONTRACT, "pr-143.preview.example.com", clock.value);
    assert.equal(unknown.route, null);
    assert.equal(unknown.status, 404);
    const otherHost = resolvePreviewRoute(queue, CONTRACT, "preview.example.com", clock.value);
    assert.equal(otherHost.status, 404);
    const config = buildLightweightProxyConfig(queue, CONTRACT, clock.value);
    assert.equal(config.routes.length, 2);
    assert.equal(config.defaultStatus, 404);
    assert.equal(config.fallbackRoute, null);
    assert.ok(config.routes.every((route) => !route.hostname.includes("*")));
    queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      now: clock.value,
    });
    const revoked = resolvePreviewRoute(queue, CONTRACT, "pr-142.preview.example.com", clock.value);
    assert.equal(revoked.reason, "route_revoked");
    assert.equal(revoked.status, 410);
    assert.equal(buildLightweightProxyConfig(queue, CONTRACT, clock.value).routes.length, 0);
  });
});

void test("akses proxy memverifikasi identitas tim dan membuang token Cloudflare Access", async () => {
  await withReadySession(async ({ queue, clock }) => {
    const baseRequest = {
      queue,
      contract: CONTRACT,
      hostname: "pr-142.preview.example.com",
      now: clock.value,
      headers: {
        "cf-access-jwt-assertion": "rahasia-jwt-access",
        cookie: "preview_session=abc",
        "cf-access-authenticated-user-email": "palsu@example.com",
      },
    };
    const missing = await authorizePreviewProxyRequest({
      ...baseRequest,
      headers: { cookie: "a=b" },
      verifyAccess: () => Promise.resolve(null),
    });
    assert.equal(missing.action, "respond");
    assert.equal(missing.status, 401);
    const outsider = await authorizePreviewProxyRequest({
      ...baseRequest,
      verifyAccess: () =>
        Promise.resolve({ email: "luar@example.com", subject: "u2", member: false }),
    });
    assert.equal(outsider.action, "respond");
    assert.equal(outsider.status, 403);
    const allowed = await authorizePreviewProxyRequest({
      ...baseRequest,
      verifyAccess: () =>
        Promise.resolve({ email: "anggota@example.com", subject: "u1", member: true }),
    });
    assert.equal(allowed.action, "proxy");
    assert.equal(allowed.service, "platform");
    assert.equal(allowed.target, "http://10.0.0.142:3000");
    assert.equal(allowed.headers["cf-access-jwt-assertion"], undefined);
    assert.equal(allowed.headers["cf-access-authenticated-user-email"], undefined);
    assert.equal(allowed.headers["x-preview-authenticated-email"], "anggota@example.com");
    assert.equal(allowed.headers["cookie"], "preview_session=abc");
    const wrongHost = await authorizePreviewProxyRequest({
      ...baseRequest,
      hostname: "pr-143.preview.example.com",
      verifyAccess: () =>
        Promise.resolve({ email: "anggota@example.com", subject: "u1", member: true }),
    });
    assert.equal(wrongHost.action, "respond");
    assert.equal(wrongHost.status, 404);
    clock.value = new Date(clock.value.getTime() + CONTRACT.sessionTtlMs + 1000);
    const expired = resolvePreviewRoute(queue, CONTRACT, "pr-142.preview.example.com", clock.value);
    assert.equal(expired.reason, "session_expired");
    assert.equal(expired.status, 410);
  });
});

void test("environment preview memakai hostname aktual, credential unik, dan mematikan fixture serta mutasi produksi", async () => {
  await withReadySession(({ clock }) => {
    const first = buildPreviewEnvironment({
      contract: CONTRACT,
      repository: REPO,
      prNumber: 142,
      sessionId: 1,
      generation: 2,
      candidateSha: SHA_A,
      platformHostname: "pr-142.preview.example.com",
      ppidHostname: "ppid-pr-142.preview.example.com",
      tokenFactory: (() => {
        let counter = 0;
        return () => {
          counter += 1;
          return `token-${String(counter)}`;
        };
      })(),
    });
    const second = buildPreviewEnvironment({
      contract: CONTRACT,
      repository: REPO,
      prNumber: 142,
      sessionId: 2,
      generation: 3,
      candidateSha: SHA_B,
      platformHostname: "pr-142.preview.example.com",
      ppidHostname: "ppid-pr-142.preview.example.com",
      tokenFactory: () => "token-2",
    });
    assert.equal(first.env["NODE_ENV"], "production");
    assert.equal(first.env["ENVIRONMENT"], "preview");
    assert.equal(first.env["APP_URL"], "https://pr-142.preview.example.com");
    assert.equal(first.env["PPID_APP_URL"], "https://ppid-pr-142.preview.example.com");
    assert.equal(first.env["TRUSTED_ORIGIN"], "https://pr-142.preview.example.com");
    assert.equal(first.env["CORS_ORIGINS"], "https://ppid-pr-142.preview.example.com");
    assert.equal(
      first.env["AUTH_CALLBACK_URL"],
      "https://pr-142.preview.example.com/api/auth/callback",
    );
    assert.equal(
      first.env["ATTACHMENT_BASE_URL"],
      "https://pr-142.preview.example.com/api/attachments",
    );
    assert.equal(first.env["MCP_IFRAME_ORIGINS"], "https://pr-142.preview.example.com");
    assert.equal(first.env["COOKIE_DOMAIN"], "");
    assert.equal(first.env["COOKIE_SECURE"], "true");
    assert.equal(first.env["COOKIE_SAMESITE"], "strict");
    assert.equal(first.env["DUKCAPIL_COOKIE_DOMAIN"], "");
    assert.equal(first.env["DPMPTSP_COOKIE_DOMAIN"], "");
    assert.match(first.env["COOKIE_PREFIX"] ?? "", /^__Host-preview_pr_142_/);
    assert.match(first.env["SESSION_COOKIE_NAME"] ?? "", /^__Host-preview_pr_142_/);
    assert.match(first.env["CITIZEN_COOKIE_NAME"] ?? "", /^__Host-preview_pr_142_/);
    assert.notEqual(first.uniqueNames.database, second.uniqueNames.database);
    assert.notEqual(first.uniqueNames.bucket, second.uniqueNames.bucket);
    assert.notEqual(first.env["POSTGRES_PASSWORD"], second.env["POSTGRES_PASSWORD"]);
    assert.equal(first.env["FIXTURES_ENABLED"], "false");
    assert.equal(first.env["MOCKS_ENABLED"], "false");
    assert.equal(first.env["TEST_RUNNER_ENABLED"], "false");
    assert.equal(first.env["EXTERNAL_SENDING_ENABLED"], "false");
    assert.equal(first.env["PRODUCTION_MUTATION_ENABLED"], "false");
    assert.equal(
      first.env["MCP_INTERNAL_ALLOWED_ENDPOINTS"],
      "http://ppid-mcp-server:8001/mcp,http://dukcapil-mcp-server:8101/mcp,http://dpmptsp-mcp-server:8201/mcp",
    );
    assert.equal(first.env["PLATFORM_MCP_AGGREGATE_DEV"], "false");
    assert.equal(first.env["RUN_OFFICIAL_MIGRATIONS"], "true");
    assert.equal(first.env["AI_PLANE_USE_REAL_SERVICE"], "true");
    assert.equal(first.forbiddenEnabledFlags.length, 5);
    void clock;
  });
});

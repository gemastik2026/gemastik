# Platform–PPID MCP Plane Separation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the production PPID MCP server from the Platform plane into the PPID plane, expose it at canonical `/mcp`, and leave Platform as a generic remote MCP client and control plane.

**Architecture:** The existing Node runtime is moved to `systems/ppid/mcp-server`, reduced from a multi-server registry to one PPID-owned server, and kept behind the PPID ingress. It authenticates Platform with a rotatable MCP credential, validates the unchanged `ppid-mcp-v2` contract, and calls only the private PPID Integration API; Platform reaches it exclusively through an encrypted `mcp_connections` record.

**Tech Stack:** Node.js 22, npm 10 workspaces, TypeScript 6, MCP TypeScript SDK 1.29, Express 5, Zod 4, Ajv 8, Vitest 4, Next.js 16, Python 3.13, FastAPI, Pytest, Docker Compose, and Nginx.

## Global Constraints

- The change is a hard cutover. `http://platform-mcp-runtime:3100/mcp/ppid` is not retained as an alias or proxy.
- Platform has no package, image, Compose service, port, runtime configuration, or secret that runs an MCP server.
- Platform remains the generic MCP client and control plane: connection storage, encrypted credentials, endpoint policy, health, discovery, mapping, confirmation, invocation, and fallback stay in `systems/platform/web`.
- PPID owns and operates `ppid-mcp-server` beside `ppid-api` and `ppid-web`.
- The cross-plane endpoint is `https://<host-milik-ppid>/mcp`; aggregate development uses `http://ppid-mcp-server:8001/mcp`.
- `ppid-mcp-server` calls PPID only through private `/integration/v1/*` routes and never imports FastAPI business services or accesses PPID databases, uploads, or application source directly.
- `contracts/ppid-mcp-v2.json` remains at repository root and its seven tools and behavior remain unchanged.
- `contracts/ppid-integration-v1.json` moves to `systems/ppid/contracts/ppid-integration-v1.json`.
- No Platform Supabase migration, PPID Alembic migration, or business-schema change is created.
- Connection cutover uses the existing MCP connection service, not ad hoc SQL.
- Platform must not contain `PLATFORM_MCP_RUNTIME_URL`, `PLATFORM_MCP_INTERNAL_TOKEN`, `MCP_RUNTIME_INTERNAL_TOKEN`, `MCP_RUNTIME_PORT`, `MCP_RUNTIME_REQUEST_TIMEOUT_MS`, `PPID_API_BASE_URL`, or `PPID_INTEGRATION_TOKEN`.
- PPID MCP configuration uses `PPID_MCP_PORT`, `PPID_MCP_ACCESS_TOKEN`, optional `PPID_MCP_ACCESS_TOKEN_NEXT`, `PPID_MCP_REQUEST_TIMEOUT_MS`, `PPID_MCP_SHUTDOWN_GRACE_MS`, `PPID_API_INTERNAL_URL`, `PPID_INTEGRATION_TOKEN`, and PPID-owned contract paths.
- Every credential is at least 32 characters and has no usable production default.
- MCP credential rotation accepts the active and optional next token during an overlap window.
- Bearer comparison is constant-time and the MCP boundary rate limit is keyed per credential without storing or logging the raw credential.
- `/healthz` is downstream-independent liveness; `/readyz` returns non-2xx while the safe PPID API health probe is unavailable.
- Read timeout or 5xx becomes retryable `TEMPORARY_FAILURE`; a timeout or transport failure after mutation dispatch becomes non-retryable `MUTATION_RESULT_UNKNOWN`.
- Mutation calls are never retried automatically. Reconciliation is the only recovery path for an unknown mutation result.
- Missing reconciliation returns a valid empty contractual result; inconsistent reconciliation returns `RECONCILIATION_INCONSISTENT` and requires staff handling.
- NIK is request-body-only and never appears in a URL, log, trace, transcript, audit, cache, error, snapshot, or MCP response.
- Raw upstream bodies, credentials, uploads, documents, and undeclared fields never cross the MCP output boundary.
- Browser requests with an unapproved `Origin` are rejected before MCP handling; CORS is not used as authentication.
- Production exposes MCP only through the PPID ingress that terminates TLS; container port `8001` is not published directly.
- PPID failure degrades only its Platform connection and does not fail Platform liveness or agents belonging to other institutions.
- Development and production Dockerfiles remain multi-stage and production runs as a non-root user.

---

## File Structure and Responsibilities

### Root-owned cross-plane files

- `contracts/ppid-mcp-v2.json`: unchanged cross-plane MCP manifest.
- `package.json`, `package-lock.json`: workspace graph containing `systems/ppid/mcp-server`, never `systems/platform/mcp-runtime`.
- `compose.yml`, `compose.dev.yml`: aggregate wiring only.
- `.env.example`: aggregate development values routed to the owning service.
- `scripts/verify-repository-layout.mjs`: rejects the retired runtime path and other boundary violations.
- `scripts/verify-ppid-mcp-cutover.mjs`: validates workspace, Compose, environment, ingress, and secret ownership.
- `docs/superpowers/evidence/2026-07-25-platform-ppid-mcp-plane-separation.md`: final command evidence and acceptance mapping.

### PPID-owned files

- `systems/ppid/contracts/ppid-integration-v1.json`: private Integration API contract.
- `systems/ppid/mcp-server/src/core/config.ts`: fail-fast PPID MCP configuration.
- `systems/ppid/mcp-server/src/core/auth.ts`: dual-token constant-time authentication and credential fingerprinting.
- `systems/ppid/mcp-server/src/core/rate-limit.ts`: bounded per-credential limiter.
- `systems/ppid/mcp-server/src/core/origin.ts`: server-to-server browser-Origin guard.
- `systems/ppid/mcp-server/src/core/http.ts`: canonical `/mcp` Streamable HTTP session store.
- `systems/ppid/mcp-server/src/core/runtime.ts`: liveness, readiness, drain, and graceful shutdown.
- `systems/ppid/mcp-server/src/core/log.ts`: metadata-only structured logging.
- `systems/ppid/mcp-server/src/ppid/contracts.ts`: Integration and MCP Ajv validators.
- `systems/ppid/mcp-server/src/ppid/client.ts`: private PPID Integration API client, timeout policy, and safe HTTP error mapping.
- `systems/ppid/mcp-server/src/ppid/projection.ts`: allowlisted response projection and forbidden-field assertion.
- `systems/ppid/mcp-server/src/ppid/errors.ts`: closed PPID MCP error vocabulary and safe messages.
- `systems/ppid/mcp-server/src/ppid/server.ts`: exactly seven `ppid-mcp-v2` tools.
- `systems/ppid/mcp-server/src/index.ts`: process assembly and signal handling.
- `systems/ppid/mcp-server/tests/fixtures/reference-ppid/**`: non-production reference adapter fixture.
- `systems/ppid/mcp-server/Dockerfile`: Node development and production image on port `8001`.
- `systems/ppid/compose.yml`, `systems/ppid/compose.dev.yml`: PPID-owned service definition and local development port.
- `systems/ppid/web/nginx.gateway.conf`: public `/mcp` ingress route and explicit private `/integration` denial.

### Platform-owned files

- `systems/platform/web/lib/mcp/endpoint-policy.ts`: production SSRF policy plus one exact aggregate-development exception.
- `systems/platform/web/lib/mcp/gateway.ts`: direct remote Streamable HTTP client.
- `systems/platform/web/lib/mcp/service.ts`: encrypted connection lifecycle, health, discovery, and invocation.
- `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`: update-or-create PPID connection, health check, rediscovery, remapping, test, and republish.
- `systems/platform/compose.yml`, `systems/platform/compose.dev.yml`: Platform services only; no MCP server.
- `systems/platform/.env.example`: Platform-only values with no PPID internal URL or Integration token.

---

### Task 1: Move Runtime and Contract Ownership Without Changing Tool Behavior

**Files:**
- Move: `systems/platform/mcp-runtime` → `systems/ppid/mcp-server`
- Move: `systems/ppid/mcp-server/src/servers/ppid` → `systems/ppid/mcp-server/src/ppid`
- Move: `contracts/ppid-integration-v1.json` → `systems/ppid/contracts/ppid-integration-v1.json`
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `systems/ppid/mcp-server/package.json`
- Modify: `systems/ppid/mcp-server/tests/**/*.ts`
- Modify: `systems/ppid/api/tests/test_contract_manifest.py`
- Modify: `systems/platform/web/tests/integration/ppid-failure-matrix.test.ts`
- Modify: `systems/platform/web/tests/contract/sandbox.test.ts`
- Modify: `systems/platform/web/Dockerfile`
- Modify: `systems/ppid/web/Dockerfile`
- Modify: `scripts/verify-repository-layout.test.mjs`

**Interfaces:**
- Consumes: existing `@gemastik/platform-mcp-runtime` source and tests.
- Produces: npm workspace `@gemastik/ppid-mcp-server`; PPID code imports from `src/ppid/*`; private contract at `systems/ppid/contracts/ppid-integration-v1.json`.

- [ ] **Step 1: Change the workspace contract test so it fails on the old owner**

Replace the workspace assertion in `scripts/verify-repository-layout.test.mjs` with:

```js
test("root manifest owns the exact workspace set", async () => {
  const manifest = JSON.parse(await fs.promises.readFile(
    path.resolve(import.meta.dirname, "..", "package.json"),
    "utf8",
  ));
  assert.deepEqual(manifest.workspaces, [
    "systems/platform/web",
    "systems/ppid/mcp-server",
    "systems/ppid/web",
  ]);
});
```

Run: `node --test scripts/verify-repository-layout.test.mjs`

Expected: FAIL because the second workspace is still `systems/platform/mcp-runtime`.

- [ ] **Step 2: Move the package, its PPID module, and the private contract**

Run:

```bash
git mv systems/platform/mcp-runtime systems/ppid/mcp-server
git mv systems/ppid/mcp-server/src/servers/ppid systems/ppid/mcp-server/src/ppid
rmdir systems/ppid/mcp-server/src/servers
mkdir -p systems/ppid/contracts
git mv contracts/ppid-integration-v1.json systems/ppid/contracts/ppid-integration-v1.json
```

Expected: `test ! -e systems/platform/mcp-runtime` and `test -f systems/ppid/contracts/ppid-integration-v1.json` both succeed.

- [ ] **Step 3: Rename the package and root workspace**

Set the package name in `systems/ppid/mcp-server/package.json`:

```json
{
  "name": "@gemastik/ppid-mcp-server"
}
```

Retain the existing version, scripts, dependencies, and devDependencies. Replace the root workspace list with:

```json
[
  "systems/platform/web",
  "systems/ppid/mcp-server",
  "systems/ppid/web"
]
```

Update PPID module imports from `../../core/*.js` to `../core/*.js`, and update moved test imports from `../../src/servers/ppid/*.js` to `../../src/ppid/*.js`.

- [ ] **Step 4: Point test-only reference-adapter imports at the PPID-owned fixture**

Apply these exact import changes in both Platform test files:

```ts
// systems/platform/web/tests/integration/ppid-failure-matrix.test.ts
import { createPpidServer } from "../../../ppid/mcp-server/tests/fixtures/reference-ppid/server";

// systems/platform/web/tests/contract/sandbox.test.ts
import { createPpidServer } from "../../../ppid/mcp-server/tests/fixtures/reference-ppid/server";
```

No production Platform file may import from `systems/ppid`.

- [ ] **Step 5: Update the PPID API contract path**

In `systems/ppid/api/tests/test_contract_manifest.py`, use the PPID-owned source-tree default with an optional container override:

```python
import os

CONTRACT_PATH = Path(
    os.environ.get(
        "PPID_INTEGRATION_CONTRACT_PATH",
        Path(__file__).resolve().parents[2]
        / "contracts"
        / "ppid-integration-v1.json",
    )
)
```

Run:

```bash
systems/ppid/api/scripts/test.sh tests/test_contract_manifest.py -q
```

Expected: PASS with seven Integration API operations.

- [ ] **Step 6: Update every Node Docker build manifest copy**

In `systems/platform/web/Dockerfile`, `systems/ppid/web/Dockerfile`, and the moved `systems/ppid/mcp-server/Dockerfile`, replace:

```dockerfile
COPY systems/platform/mcp-runtime/package.json systems/platform/mcp-runtime/
```

with:

```dockerfile
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
```

The moved MCP Dockerfile must also replace every workspace name and path with:

```dockerfile
WORKDIR /usr/src/app/systems/ppid/mcp-server
RUN npm run build --workspace @gemastik/ppid-mcp-server
```

- [ ] **Step 7: Regenerate only the root workspace lock metadata**

Run:

```bash
npm install --package-lock-only --ignore-scripts --legacy-peer-deps
npm query .workspace | jq -r '.[].name' | sort
```

Expected:

```text
@gemastik/platform-web
@gemastik/ppid-mcp-server
@gemastik/ppid-web
```

- [ ] **Step 8: Run the moved package regression gate**

Run:

```bash
node --test scripts/verify-repository-layout.test.mjs
npm run typecheck --workspace @gemastik/ppid-mcp-server
npm test --workspace @gemastik/ppid-mcp-server
```

Expected: PASS; the existing seven tools still pass before transport specialization.

- [ ] **Step 9: Commit the ownership move**

```bash
git add package.json package-lock.json contracts systems scripts/verify-repository-layout.test.mjs
git commit -m "refactor: move PPID MCP server into PPID plane"
```

### Task 2: Add Fail-Fast PPID MCP Configuration and Boundary Security

**Files:**
- Modify: `systems/ppid/mcp-server/src/core/config.ts`
- Modify: `systems/ppid/mcp-server/src/core/auth.ts`
- Create: `systems/ppid/mcp-server/src/core/rate-limit.ts`
- Create: `systems/ppid/mcp-server/src/core/origin.ts`
- Modify: `systems/ppid/mcp-server/tests/core/config.test.ts`
- Modify: `systems/ppid/mcp-server/tests/core/auth.test.ts`
- Create: `systems/ppid/mcp-server/tests/core/rate-limit.test.ts`
- Create: `systems/ppid/mcp-server/tests/core/origin.test.ts`

**Interfaces:**
- Produces: `loadConfig(env): PpidMcpConfig`.
- Produces: `createAuthMiddleware(tokens): RequestHandler`, which sets `res.locals.credentialId: string`.
- Produces: `createRateLimitMiddleware({ limitPerMinute, now? }): RequestHandler`.
- Produces: `createOriginGuard(allowedOrigins): RequestHandler`.

- [ ] **Step 1: Write failing configuration tests for the PPID namespace**

Replace the old environment cases with:

```ts
const valid = {
  PPID_MCP_ACCESS_TOKEN: "a".repeat(32),
  PPID_API_INTERNAL_URL: "http://ppid-api:8000",
  PPID_INTEGRATION_TOKEN: "b".repeat(32),
};

it("loads PPID MCP defaults", () => {
  expect(loadConfig(valid)).toMatchObject({
    port: 8001,
    requestTimeoutMs: 30_000,
    shutdownGraceMs: 10_000,
    accessTokens: ["a".repeat(32)],
    ppidApiInternalUrl: "http://ppid-api:8000",
    ppidIntegrationToken: "b".repeat(32),
    rateLimitPerMinute: 60,
    allowedOrigins: [],
  });
});

it("accepts an overlap token and rejects duplicate or short credentials", () => {
  expect(loadConfig({ ...valid, PPID_MCP_ACCESS_TOKEN_NEXT: "c".repeat(32) }).accessTokens)
    .toEqual(["a".repeat(32), "c".repeat(32)]);
  expect(() => loadConfig({ ...valid, PPID_MCP_ACCESS_TOKEN_NEXT: "short" })).toThrow();
  expect(() => loadConfig({ ...valid, PPID_MCP_ACCESS_TOKEN_NEXT: "a".repeat(32) })).toThrow();
});

it.each([
  "MCP_RUNTIME_INTERNAL_TOKEN",
  "MCP_RUNTIME_PORT",
  "PPID_API_BASE_URL",
])("does not consume retired %s", (name) => {
  expect(() => loadConfig({ ...valid, [name]: "x".repeat(40), PPID_MCP_ACCESS_TOKEN: undefined }))
    .toThrow();
});
```

Run: `npm test --workspace @gemastik/ppid-mcp-server -- tests/core/config.test.ts`

Expected: FAIL because the old `MCP_RUNTIME_*` schema is still active.

- [ ] **Step 2: Replace the runtime configuration schema**

Implement this public type and mapping in `src/core/config.ts`:

```ts
export type PpidMcpConfig = {
  port: number;
  requestTimeoutMs: number;
  shutdownGraceMs: number;
  logLevel: "debug" | "info" | "warn" | "error";
  accessTokens: readonly string[];
  rateLimitPerMinute: number;
  allowedOrigins: readonly string[];
  ppidApiInternalUrl: string;
  ppidIntegrationToken: string;
  mcpContractPath: string;
  integrationContractPath: string;
};

const token = z.string().min(32);
const schema = z.object({
  port: z.number().int().min(1).max(65_535).default(8001),
  requestTimeoutMs: z.number().int().min(1_000).max(120_000).default(30_000),
  shutdownGraceMs: z.number().int().min(1_000).max(60_000).default(10_000),
  logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
  accessToken: token,
  accessTokenNext: token.optional(),
  rateLimitPerMinute: z.number().int().min(1).max(10_000).default(60),
  allowedOrigins: z.array(z.url()).default([]),
  ppidApiInternalUrl: z.url(),
  ppidIntegrationToken: token,
  mcpContractPath: z.string().min(1).default("../../../contracts/ppid-mcp-v2.json"),
  integrationContractPath: z.string().min(1).default("../contracts/ppid-integration-v1.json"),
}).superRefine((value, context) => {
  if (value.accessTokenNext === value.accessToken) {
    context.addIssue({ code: "custom", path: ["accessTokenNext"], message: "rotation token must differ" });
  }
});

export function loadConfig(env: Record<string, string | undefined> = process.env): PpidMcpConfig {
  const parsed = schema.parse({
    port: env.PPID_MCP_PORT ? Number(env.PPID_MCP_PORT) : undefined,
    requestTimeoutMs: env.PPID_MCP_REQUEST_TIMEOUT_MS ? Number(env.PPID_MCP_REQUEST_TIMEOUT_MS) : undefined,
    shutdownGraceMs: env.PPID_MCP_SHUTDOWN_GRACE_MS ? Number(env.PPID_MCP_SHUTDOWN_GRACE_MS) : undefined,
    logLevel: env.PPID_MCP_LOG_LEVEL,
    accessToken: env.PPID_MCP_ACCESS_TOKEN,
    accessTokenNext: env.PPID_MCP_ACCESS_TOKEN_NEXT || undefined,
    rateLimitPerMinute: env.PPID_MCP_RATE_LIMIT_PER_MINUTE ? Number(env.PPID_MCP_RATE_LIMIT_PER_MINUTE) : undefined,
    allowedOrigins: env.PPID_MCP_ALLOWED_ORIGINS?.split(",").map((item) => item.trim()).filter(Boolean),
    ppidApiInternalUrl: env.PPID_API_INTERNAL_URL,
    ppidIntegrationToken: env.PPID_INTEGRATION_TOKEN,
    mcpContractPath: env.PPID_MCP_CONTRACT_PATH,
    integrationContractPath: env.PPID_INTEGRATION_CONTRACT_PATH,
  });
  return {
    ...parsed,
    accessTokens: [parsed.accessToken, parsed.accessTokenNext].filter((value): value is string => Boolean(value)),
  };
}
```

- [ ] **Step 3: Write failing dual-token, generic-401, and fingerprint tests**

Add these cases to `tests/core/auth.test.ts`:

```ts
const activeToken = "a".repeat(32);
const nextToken = "b".repeat(32);

function request(authorization?: string) {
  const locals: Record<string, unknown> = {};
  const response = {
    locals,
    statusCode: 200,
    payload: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.payload = payload; return this; },
  };
  const next = vi.fn();
  return {
    req: { headers: authorization ? { authorization } : {} } as Request,
    res: response as unknown as Response,
    next,
    locals: () => locals,
    body: () => response.payload,
    status: () => response.statusCode,
  };
}

it.each([activeToken, nextToken])("accepts configured overlap token", (candidate) => {
  const { req, res, next, locals } = request(`Bearer ${candidate}`);
  createAuthMiddleware([activeToken, nextToken])(req, res, next);
  expect(next).toHaveBeenCalledOnce();
  expect(locals().credentialId).toMatch(/^[a-f0-9]{16}$/);
});

it.each([undefined, "Basic abc", `Bearer ${"z".repeat(32)}`])(
  "returns the same generic 401 for %s",
  (authorization) => {
    const { req, res, next, body, status } = request(authorization);
    createAuthMiddleware([activeToken, nextToken])(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(status()).toBe(401);
    expect(body()).toEqual({ error: "Unauthorized" });
  },
);
```

Run: `npm test --workspace @gemastik/ppid-mcp-server -- tests/core/auth.test.ts`

Expected: FAIL because the middleware accepts only one token and exposes no credential fingerprint.

- [ ] **Step 4: Implement constant-time overlap authentication**

Replace `src/core/auth.ts` with:

```ts
import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
const fingerprint = (value: string) => createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);

export function createAuthMiddleware(tokens: readonly string[]): RequestHandler {
  const expected = tokens.map(digest);
  return (request, response, next) => {
    const header = request.headers.authorization ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const candidate = digest(provided);
    let authenticated = false;
    for (const value of expected) authenticated = timingSafeEqual(candidate, value) || authenticated;
    if (!provided || !authenticated) {
      response.status(401).json({ error: "Unauthorized" });
      return;
    }
    response.locals.credentialId = fingerprint(provided);
    next();
  };
}
```

- [ ] **Step 5: Write and implement the per-credential rate limiter**

Create tests proving two credentials have independent counters and the 61st request in one minute receives a generic 429. Implement:

```ts
import type { RequestHandler } from "express";

export function createRateLimitMiddleware(options: {
  limitPerMinute: number;
  now?: () => number;
}): RequestHandler {
  const now = options.now ?? Date.now;
  const windows = new Map<string, { startedAt: number; count: number }>();
  return (_request, response, next) => {
    const key = String(response.locals.credentialId ?? "");
    const current = now();
    const previous = windows.get(key);
    const bucket = !previous || current - previous.startedAt >= 60_000
      ? { startedAt: current, count: 0 }
      : previous;
    bucket.count += 1;
    windows.set(key, bucket);
    if (bucket.count > options.limitPerMinute) {
      response.status(429).json({ error: "Rate limit exceeded" });
      return;
    }
    next();
  };
}
```

Run: `npm test --workspace @gemastik/ppid-mcp-server -- tests/core/rate-limit.test.ts`

Expected: PASS.

- [ ] **Step 6: Write and implement the browser-Origin guard**

Test no `Origin`, one allowlisted origin, and one rejected origin. Implement:

```ts
import type { RequestHandler } from "express";

export function createOriginGuard(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (request, response, next) => {
    const origin = request.headers.origin;
    if (!origin || allowed.has(origin)) {
      next();
      return;
    }
    response.status(403).json({ error: "Forbidden" });
  };
}
```

Run: `npm test --workspace @gemastik/ppid-mcp-server -- tests/core/origin.test.ts`

Expected: PASS; the rejected request never reaches the following MCP handler spy.

- [ ] **Step 7: Run the security/configuration gate and commit**

```bash
npm test --workspace @gemastik/ppid-mcp-server -- tests/core
npm run typecheck --workspace @gemastik/ppid-mcp-server
git add systems/ppid/mcp-server
git commit -m "feat: secure PPID MCP boundary configuration"
```

### Task 3: Specialize the Runtime to Canonical `/mcp` and Graceful Session Drain

**Files:**
- Modify: `systems/ppid/mcp-server/src/core/http.ts`
- Modify: `systems/ppid/mcp-server/src/core/runtime.ts`
- Modify: `systems/ppid/mcp-server/src/core/log.ts`
- Delete: `systems/ppid/mcp-server/src/core/registry.ts`
- Modify: `systems/ppid/mcp-server/tests/core/http.test.ts`
- Modify: `systems/ppid/mcp-server/tests/core/runtime.test.ts`
- Delete: `systems/ppid/mcp-server/tests/core/registry.test.ts`

**Interfaces:**
- Consumes: `createServer(): Promise<McpServer>` and `readiness(signal): Promise<boolean>`.
- Produces: `createMcpHttpHandler(options): { router; drain(graceMs): Promise<void>; sessionCount(): number }`.
- Produces: `createPpidMcpRuntime(options): { app; listen(port): Promise<Server>; close(graceMs): Promise<void> }`.

- [ ] **Step 1: Replace slug-based tests with canonical transport tests**

Add an HTTP integration test that uses the SDK client:

```ts
it("initializes, pings, and lists tools at canonical /mcp", async () => {
  const runtime = createRuntime();
  const httpServer = await runtime.listen(0);
  const port = (httpServer.address() as AddressInfo).port;
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
    { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
  );
  const client = new Client({ name: "runtime-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    await expect(client.ping()).resolves.toEqual({});
    await expect(client.listTools()).resolves.toMatchObject({ tools: expect.any(Array) });
  } finally {
    await client.close();
    await runtime.close();
  }
});

it("does not retain /mcp/ppid", async () => {
  const response = await fetch(`${baseUrl}/mcp/ppid`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  });
  expect(response.status).toBe(404);
});
```

Run: `npm test --workspace @gemastik/ppid-mcp-server -- tests/core/http.test.ts`

Expected: FAIL because the current router requires `/:slug`.

- [ ] **Step 2: Replace the registry with a single-server session store**

Implement `createMcpHttpHandler` around one `createServer` callback. The router must:

```ts
router.post("/", handlePost);
router.get("/", handleExistingSession);
router.delete("/", handleExistingSession);
```

Use this session shape:

```ts
type Session = {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  abortController: AbortController;
  inFlight: number;
};
```

`handlePost` must reject non-initialize first requests with 400, create a server and transport only for `initialize`, store by `transport.sessionId`, and delete/close on `transport.onclose`. `handleExistingSession` must require `mcp-session-id`, increment `inFlight` before `handleRequest`, decrement it in `finally`, and return 404 for an unknown session without logging the raw ID.

Expose:

```ts
async function drain(graceMs: number): Promise<void> {
  accepting = false;
  const deadline = Date.now() + graceMs;
  while ([...sessions.values()].some((session) => session.inFlight > 0) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  await Promise.all([...sessions.values()].map(async (session) => {
    session.abortController.abort();
    await session.transport.close().catch(() => undefined);
    await session.server.close().catch(() => undefined);
  }));
  sessions.clear();
}
```

While `accepting` is false, a new initialize request returns `503` with `{ error: "Service shutting down" }`.

- [ ] **Step 3: Write readiness semantics before changing runtime**

Add:

```ts
it("keeps liveness healthy while readiness reports upstream unavailable", async () => {
  const runtime = createRuntime({ readiness: vi.fn().mockResolvedValue(false) });
  const server = await runtime.listen(0);
  const port = (server.address() as AddressInfo).port;
  await expect(fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.status)).resolves.toBe(200);
  await expect(fetch(`http://127.0.0.1:${port}/readyz`).then((r) => r.status)).resolves.toBe(503);
  await runtime.close();
});
```

Run: `npm test --workspace @gemastik/ppid-mcp-server -- tests/core/runtime.test.ts`

Expected: FAIL because readiness currently returns 200 even when its downstream is unavailable.

- [ ] **Step 4: Assemble auth, Origin, rate limit, readiness, and shutdown in the runtime**

Use this option boundary:

```ts
export type PpidMcpRuntimeOptions = {
  createServer(): Promise<McpServer>;
  readiness(signal: AbortSignal): Promise<boolean>;
  accessTokens: readonly string[];
  rateLimitPerMinute: number;
  allowedOrigins: readonly string[];
  logger: Logger;
};
```

Mount middleware in this exact order:

```ts
app.use("/mcp",
  createOriginGuard(options.allowedOrigins),
  createAuthMiddleware(options.accessTokens),
  createRateLimitMiddleware({ limitPerMinute: options.rateLimitPerMinute }),
  mcp.router,
);
```

Implement `/readyz` with a five-second abort deadline and:

```ts
if (!ready) {
  response.status(503).json({ status: "unavailable" });
  return;
}
response.json({ status: "ready" });
```

`close(graceMs)` first stops accepting MCP work, calls `httpServer.close()`, awaits `mcp.drain(graceMs)`, and then uses `closeAllConnections()` only after the grace deadline.

- [ ] **Step 5: Restrict log event fields**

Keep `RuntimeLogEvent` closed to:

```ts
export type RuntimeLogEvent = {
  event: "started" | "shutdown" | "sessionOpened" | "sessionClosed" | "sessionError" | "toolCall";
  sessionIdHash?: string;
  toolName?: string;
  durationMs?: number;
  outcome?: "success" | "failure" | "cancelled";
  errorCode?: string;
};
```

Add a test that serializes events containing only these fields and asserts the output does not match:

```ts
/nik|authorization|bearer|credential|token|requestBody|responseBody/i
```

- [ ] **Step 6: Run lifecycle tests and commit**

```bash
npm test --workspace @gemastik/ppid-mcp-server -- tests/core
npm run typecheck --workspace @gemastik/ppid-mcp-server
git add systems/ppid/mcp-server/src/core systems/ppid/mcp-server/tests/core
git commit -m "feat: expose canonical PPID MCP transport"
```

### Task 4: Validate the Private PPID Integration Boundary and Failure Semantics

**Files:**
- Modify: `systems/ppid/mcp-server/src/ppid/client.ts`
- Move: `systems/ppid/mcp-server/src/ppid/contract.ts` → `systems/ppid/mcp-server/src/ppid/contracts.ts`
- Modify: `systems/ppid/mcp-server/src/ppid/errors.ts`
- Modify: `systems/ppid/mcp-server/src/ppid/projection.ts`
- Modify: `systems/ppid/mcp-server/tests/ppid/client.test.ts`
- Create: `systems/ppid/mcp-server/tests/ppid/contracts.test.ts`
- Modify: `systems/ppid/mcp-server/tests/e2e/helpers/ppid-api.ts`
- Modify: `systems/ppid/mcp-server/tests/e2e/ppid-api.test.ts`

**Interfaces:**
- Produces: `createContractValidators({ mcpContractPath, integrationContractPath }): PpidContractValidators`.
- Produces: `PpidClient` methods `validate`, `create`, `createObjection`, `lookup`, `searchPublicInformation`, `getServiceStatistics`, `reconcile`, and `ready`.
- Produces: safe `PpidError` codes from the unchanged nine-code MCP contract.

- [ ] **Step 1: Write failing contract-path and malformed-output tests**

Add:

```ts
const contracts = createContractValidators({
  mcpContractPath: resolve(__dirname, "../../../../../contracts/ppid-mcp-v2.json"),
  integrationContractPath: resolve(__dirname, "../../../contracts/ppid-integration-v1.json"),
});

it("loads cross-plane MCP and private Integration contracts from separate owners", () => {
  expect(contracts.toolNames()).toHaveLength(7);
  expect(contracts.operationIds()).toHaveLength(7);
});

it("rejects an undeclared upstream field without exposing its value", async () => {
  mockFetch({ status: 200, body: { valid: true, missing_fields: [], token: "secret-upstream" } });
  await expect(client.validate(validDraft, AbortSignal.timeout(1_000)))
    .rejects.toMatchObject({ code: "UPSTREAM_CONTRACT_INVALID", retryable: false });
});
```

Run: `npm test --workspace @gemastik/ppid-mcp-server -- tests/ppid/contracts.test.ts tests/ppid/client.test.ts`

Expected: FAIL because the current client casts unvalidated JSON.

- [ ] **Step 2: Compile closed request/response validators from both manifests**

Implement:

```ts
export type PpidContractValidators = {
  operationIds(): readonly string[];
  toolNames(): readonly string[];
  assertIntegrationRequest(operationId: string, value: unknown): void;
  assertIntegrationResponse(operationId: string, value: unknown): void;
  assertMcpOutput(toolName: string, value: unknown): void;
};
```

Load each JSON file, add its `$defs` to a separate strict Ajv instance, compile every operation request/response reference and every tool output reference, and throw only:

```ts
new PpidError("UPSTREAM_CONTRACT_INVALID", "Upstream contract validation failed", false)
```

Never include `ajv.errors`, upstream JSON, or file contents in the thrown message or logs.

- [ ] **Step 3: Close the error vocabulary and safe messages**

Retain the existing nine `ErrorCode` values and add:

```ts
export const SAFE_ERROR_MESSAGES: Record<ErrorCode, string> = {
  INVALID_INPUT: "Request input is invalid",
  AUTHENTICATION_FAILED: "Upstream authentication failed",
  RATE_LIMITED: "PPID service rate limit exceeded",
  IDEMPOTENCY_CONFLICT: "Idempotency key conflicts with another request",
  NOT_FOUND: "Requested record was not found",
  TEMPORARY_FAILURE: "PPID service is temporarily unavailable",
  MUTATION_RESULT_UNKNOWN: "Mutation result is unknown; reconcile before continuing",
  RECONCILIATION_INCONSISTENT: "Reconciliation requires staff review",
  UPSTREAM_CONTRACT_INVALID: "PPID service returned an invalid response",
};
```

All client mappings construct errors from this table, never from response text or caught exception strings.

- [ ] **Step 4: Centralize operation mapping and bounded response parsing**

Use this immutable operation table:

```ts
const OPERATIONS = {
  validate: ["validateInformationRequest", "/integration/v1/information-requests/validate", false],
  create: ["createInformationRequest", "/integration/v1/information-requests", true],
  createObjection: ["createObjection", "/integration/v1/objections", true],
  lookup: ["lookupInformationRequestStatus", "/integration/v1/information-requests/lookup", false],
  search: ["searchPublicInformation", "/integration/v1/public-information/search", false],
  statistics: ["getServiceStatistics", "/integration/v1/statistics", false],
  reconcile: ["reconcileInformationRequest", "/integration/v1/information-requests/reconcile", false],
} as const;
```

The shared request method must:

1. validate the outgoing body against the Integration contract;
2. use `AbortSignal.any([callerSignal, AbortSignal.timeout(requestTimeoutMs)])`;
3. reject declared or actual bodies over 65,536 bytes;
4. parse JSON without exposing malformed content;
5. map 401, 409, 429, 4xx, 5xx, aborts, and transport failures to safe codes; and
6. validate successful JSON before returning it.

- [ ] **Step 5: Enforce retry and mutation uncertainty rules**

Implement at most two attempts for read operations when the first result is 5xx, timeout, or transport failure. Implement exactly one fetch attempt for `create` and `createObjection`.

Add tests:

```ts
it("retries one read once after a 503", async () => {
  fetchMock.mockResolvedValueOnce(response(503, {})).mockResolvedValueOnce(response(200, validValidation));
  await expect(client.validate(validDraft, signal)).resolves.toEqual(validValidation);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("never retries a dispatched mutation timeout", async () => {
  fetchMock.mockRejectedValueOnce(new DOMException("timed out", "AbortError"));
  await expect(client.create(validCreate, signal))
    .rejects.toMatchObject({ code: "MUTATION_RESULT_UNKNOWN", retryable: false });
  expect(fetchMock).toHaveBeenCalledOnce();
});
```

- [ ] **Step 6: Make reconciliation absence contractual and inconsistency terminal**

Implement:

```ts
if (operationId === "reconcileInformationRequest" && response.status === 404) return [];
if (operationId === "reconcileInformationRequest" && response.status === 409) {
  throw new PpidError(
    "RECONCILIATION_INCONSISTENT",
    SAFE_ERROR_MESSAGES.RECONCILIATION_INCONSISTENT,
    false,
  );
}
```

`reconcile()` returns `SafeStatus[]`: one projected status for 200, `[]` for 404, and never creates another mutation.

- [ ] **Step 7: Keep readiness safe and data-independent**

`PpidClient.ready(signal)` calls only:

```ts
fetch(`${baseUrl}/api/health`, {
  method: "GET",
  headers: { Accept: "application/json" },
  signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
});
```

Add a test asserting the readiness URL contains neither `/integration/` nor query parameters, and returns `false` on non-2xx, timeout, or transport failure without logging the response body.

- [ ] **Step 8: Extend forbidden-field projection tests**

Keep the explicit `SafeStatus` projection and reject recursively any key matching:

```ts
const FORBIDDEN_FIELDS = new Set([
  "nik", "alamat", "email", "no_telpon", "file_url",
  "credential", "password", "token", "authorization",
]);
```

Test objects nested in arrays as well as objects, and assert the thrown error names only the forbidden field, not its value.

- [ ] **Step 9: Run client, contract, and failure tests; commit**

```bash
npm test --workspace @gemastik/ppid-mcp-server -- tests/ppid tests/e2e/ppid-api.test.ts
npm run typecheck --workspace @gemastik/ppid-mcp-server
git add systems/ppid/mcp-server/src/ppid systems/ppid/mcp-server/tests
git commit -m "feat: validate PPID integration boundary"
```

### Task 5: Register Exactly Seven Contract-Validated PPID Tools

**Files:**
- Modify: `systems/ppid/mcp-server/src/ppid/server.ts`
- Modify: `systems/ppid/mcp-server/tests/ppid/server.test.ts`
- Modify: `systems/ppid/mcp-server/tests/contract-manifest.test.ts`

**Interfaces:**
- Consumes: `PpidClient` and `PpidContractValidators`.
- Produces: `createPpidMcpServer(client, contracts): McpServer`.
- Produces: structured success/error envelopes conforming to `ppid-mcp-v2`.

- [ ] **Step 1: Change the server test from a registry to one PPID server**

Use:

```ts
const server = createPpidMcpServer(mockClient(), contracts);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);
await mcpClient.connect(clientTransport);
const listed = await mcpClient.listTools();
expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
  "ppid.create_information_request",
  "ppid.create_objection",
  "ppid.get_service_statistics",
  "ppid.lookup_status",
  "ppid.reconcile_information_request",
  "ppid.search_public_information",
  "ppid.validate_information_request",
]);
```

Run: `npm test --workspace @gemastik/ppid-mcp-server -- tests/ppid/server.test.ts`

Expected: FAIL because only `createPpidRegistration` exists.

- [ ] **Step 2: Add one envelope helper that validates every result**

Implement:

```ts
function result(
  contracts: PpidContractValidators,
  toolName: string,
  envelope: Record<string, unknown>,
  isError = false,
) {
  assertSafeOutput(envelope);
  contracts.assertMcpOutput(toolName, envelope);
  return {
    isError,
    content: [{ type: "text" as const, text: JSON.stringify(envelope) }],
    structuredContent: envelope,
  };
}

function errorResult(contracts: PpidContractValidators, toolName: string, error: PpidError) {
  return result(contracts, toolName, {
    success: false,
    error: {
      code: error.code,
      message: SAFE_ERROR_MESSAGES[error.code],
      retryable: error.retryable,
    },
  }, true);
}
```

If success-envelope validation fails, return a validated `UPSTREAM_CONTRACT_INVALID` error envelope and never serialize the invalid value.

- [ ] **Step 3: Register all seven tools with their existing Zod schemas and annotations**

Create:

```ts
export function createPpidMcpServer(
  client: PpidClient,
  contracts: PpidContractValidators,
): McpServer {
  const server = new McpServer(
    { name: "ppid-mcp-server", version: "2.0.0" },
    { capabilities: { tools: {} } },
  );
  registerPpidTools(server, client, contracts);
  return server;
}
```

Retain the exact existing tool names, field constraints, descriptions, and annotations. Every handler passes its caller `signal` to the matching `PpidClient` method. `lookup` and `reconcile` run `projectSafeStatus` on every element before creating the envelope.

- [ ] **Step 4: Prove input is rejected before any Integration API call**

Add:

```ts
it("rejects an invalid NIK before calling the client", async () => {
  const result = await mcpClient.callTool({
    name: "ppid.lookup_status",
    arguments: { nik: "123" },
  });
  expect(result.isError).toBe(true);
  expect(mock.lookup).not.toHaveBeenCalled();
});
```

Expected: PASS through MCP SDK schema validation.

- [ ] **Step 5: Compare discovery metadata with the manifest**

For each listed tool, find the same name in `contracts/ppid-mcp-v2.json` and assert:

```ts
expect(discovered.annotations).toEqual(manifest.annotations);
expect(discovered.inputSchema).toMatchObject({
  type: "object",
  additionalProperties: false,
});
```

Also validate one accepted and one rejected sample per tool with both the discovered schema and the manifest `$ref` target. This catches semantic drift without depending on Zod JSON-schema property ordering.

- [ ] **Step 6: Run all MCP contract tests and commit**

```bash
npm test --workspace @gemastik/ppid-mcp-server -- tests/ppid/server.test.ts tests/contract-manifest.test.ts
npm run typecheck --workspace @gemastik/ppid-mcp-server
git add systems/ppid/mcp-server/src/ppid/server.ts systems/ppid/mcp-server/tests
git commit -m "feat: expose PPID v2 tools from PPID plane"
```

### Task 6: Assemble the Process and Add a Real MCP-to-FastAPI Integration Test

**Files:**
- Modify: `systems/ppid/mcp-server/src/index.ts`
- Create: `systems/ppid/mcp-server/tests/helpers/real-ppid-api.ts`
- Create: `systems/ppid/mcp-server/tests/integration/real-ppid-api.test.ts`
- Modify: `systems/ppid/mcp-server/package.json`
- Modify: `package.json`

**Interfaces:**
- Consumes: `PpidMcpConfig`, validators, `PpidClient`, `createPpidMcpServer`, and `createPpidMcpRuntime`.
- Produces: a process listening on `PPID_MCP_PORT`.
- Produces: root command `npm run test:ppid-cross-plane`.

- [ ] **Step 1: Write the process assembly using only PPID-owned configuration**

Replace `src/index.ts` with:

```ts
const config = loadConfig();
const logger = createLogger(config.logLevel);
const contracts = createContractValidators({
  mcpContractPath: config.mcpContractPath,
  integrationContractPath: config.integrationContractPath,
});
const ppidClient = new PpidClient({
  baseUrl: config.ppidApiInternalUrl,
  token: config.ppidIntegrationToken,
  requestTimeoutMs: config.requestTimeoutMs,
  contracts,
});
const runtime = createPpidMcpRuntime({
  createServer: async () => createPpidMcpServer(ppidClient, contracts),
  readiness: (signal) => ppidClient.ready(signal),
  accessTokens: config.accessTokens,
  rateLimitPerMinute: config.rateLimitPerMinute,
  allowedOrigins: config.allowedOrigins,
  logger,
});

const server = await runtime.listen(config.port);
logger({ event: "started" });
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    logger({ event: "shutdown" });
    await runtime.close(config.shutdownGraceMs);
  });
}
export { server };
```

- [ ] **Step 2: Add a real FastAPI subprocess helper**

`startRealPpidApi()` must:

1. reserve a loopback port;
2. create a temporary SQLite file and upload directory;
3. spawn `systems/ppid/api/.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port <port>` with `DATABASE_URL`, a 32-character `SECRET_KEY`, `ENVIRONMENT=test`, `CORS_ORIGINS=http://testserver`, and a 32-character `PPID_INTEGRATION_TOKEN`;
4. poll `/api/health` for at most ten seconds;
5. return `{ baseUrl, token, close() }`; and
6. terminate the subprocess and remove the temporary directory in `close()`.

The helper captures stdout/stderr only for a startup failure and redacts the configured token before including text in a test error.

- [ ] **Step 3: Add a real cross-plane flow test**

Start the real FastAPI process, then start `createPpidMcpRuntime` on loopback with the real `PpidClient`. Connect an SDK client to `/mcp` with a Bearer token and execute:

```ts
await client.ping();
expect((await client.listTools()).tools).toHaveLength(7);
const validation = await call("ppid.validate_information_request", draft);
const created = await call("ppid.create_information_request", {
  ...draft,
  idempotency_key: createKey,
});
const ticketNumber = String(created.data?.ticket_number ?? "");
expect(ticketNumber).toMatch(/\S/);
const lookedUp = await call("ppid.lookup_status", {
  ticket_number: ticketNumber,
});
const reconciled = await call("ppid.reconcile_information_request", {
  idempotency_key: createKey,
});
await call("ppid.create_objection", {
  ...objectionDraft,
  nomor_permohonan: ticketNumber,
  idempotency_key: objectionKey,
});
await call("ppid.search_public_information", { page: 1, page_size: 10, decision: "all" });
await call("ppid.get_service_statistics", {});
```

Assert every envelope validates, the created ticket is returned by lookup and reconciliation, and the serialized results do not contain the submitted NIK, Bearer tokens, address, email, or telephone number.

Define the test helper as:

```ts
async function call(name: string, args: Record<string, unknown>) {
  const response = await client.callTool({ name, arguments: args });
  const text = (response.content as Array<{ type: string; text?: string }>)
    .find((item) => item.type === "text")?.text;
  if (!text) throw new Error(`Tool ${name} returned no text envelope`);
  return JSON.parse(text) as {
    success: boolean;
    data?: Record<string, unknown>;
    error?: { code: string; message: string; retryable: boolean };
  };
}
```

- [ ] **Step 4: Add the opt-in package and root scripts**

Add:

```json
{
  "test:real": "vitest run tests/integration/real-ppid-api.test.ts"
}
```

to the PPID MCP workspace and:

```json
{
  "test:ppid-cross-plane": "npm run test:ppid-api -- --maxfail=1 -q && npm run test:real --workspace @gemastik/ppid-mcp-server"
}
```

to the root scripts. Keep the normal workspace unit suite independent of Python startup; the root verification task runs the real cross-plane command explicitly.

- [ ] **Step 5: Run the real boundary test and commit**

```bash
npm run test:ppid-cross-plane
npm run typecheck --workspace @gemastik/ppid-mcp-server
git add package.json systems/ppid/mcp-server
git commit -m "test: cover real PPID MCP to API flow"
```

### Task 7: Remove Platform Server Knowledge and Preserve Direct Remote Recovery

**Files:**
- Delete: `systems/platform/web/lib/mcp/builtin.ts`
- Modify: `systems/platform/web/lib/mcp/endpoint-policy.ts`
- Modify: `systems/platform/web/lib/mcp/gateway.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/tests/unit/mcp-endpoint-policy.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-gateway.test.ts`
- Create: `systems/platform/web/tests/unit/mcp-remote-recovery.test.ts`
- Modify: `systems/platform/web/tests/unit/health-service.test.ts`

**Interfaces:**
- Produces: `mcpEndpointOptions(referenceAdapter, timeoutMs?): McpEndpointOptions`.
- Keeps: `checkMcpConnection`, `discoverTools`, and `callMcpTool` operating directly on the endpoint stored in `McpConnectionSecret`.
- Removes: `builtinPpidConnection()` and every Platform runtime URL/token fallback.

- [ ] **Step 1: Write a boundary test that fails while the built-in connection exists**

Add a source-boundary assertion in `tests/unit/gov-agent-boundary.test.ts`:

```ts
expect(existsSync(resolve("lib/mcp/builtin.ts"))).toBe(false);
expect(platformSource).not.toMatch(/PLATFORM_MCP_RUNTIME_URL|PLATFORM_MCP_INTERNAL_TOKEN/);
```

Run the targeted test and confirm it fails while the file exists.

- [ ] **Step 2: Delete the built-in runtime fallback**

Delete `systems/platform/web/lib/mcp/builtin.ts`. Verify `rg -n "builtinPpidConnection|PLATFORM_MCP_RUNTIME_URL|PLATFORM_MCP_INTERNAL_TOKEN" systems/platform/web` returns no matches.

- [ ] **Step 3: Add one narrow aggregate-development endpoint exception**

Extend `McpEndpointOptions` with:

```ts
allowAggregateDevelopment?: boolean;
```

Centralize callers through:

```ts
export function mcpEndpointOptions(
  referenceAdapter: boolean,
  timeoutMs?: number,
): McpEndpointOptions {
  return {
    nodeEnv: process.env.NODE_ENV,
    referenceAdapter,
    timeoutMs,
    allowAggregateDevelopment:
      process.env.NODE_ENV === "development"
      && process.env.PLATFORM_MCP_AGGREGATE_DEV === "true",
  };
}
```

Inside `prepareMcpEndpoint`, define the only new exception:

```ts
const aggregateDevelopment =
  options.nodeEnv === "development"
  && options.allowAggregateDevelopment === true
  && endpoint.protocol === "http:"
  && endpoint.hostname === "ppid-mcp-server"
  && endpoint.port === "8001"
  && endpoint.pathname === "/mcp";
```

Allow HTTP and private DNS results only for `aggregateDevelopment` or the existing loopback reference-adapter test fixture. Keep credential-in-URL, fragment, redirect, DNS pinning, and metadata-address protections unchanged.

- [ ] **Step 4: Prove the exception is exact**

Add:

```ts
const privateDockerDns = vi.fn().mockResolvedValue([
  { address: "172.20.0.5", family: 4 },
]);
const aggregateOptions = {
  nodeEnv: "development",
  referenceAdapter: false,
  allowAggregateDevelopment: true,
  dnsLookup: privateDockerDns,
};

await expect(validateMcpEndpoint(
  "http://ppid-mcp-server:8001/mcp",
  aggregateOptions,
)).resolves.toMatchObject({ hostname: "ppid-mcp-server", port: "8001", pathname: "/mcp" });

for (const endpoint of [
  "http://ppid-mcp-server:8001/mcp/ppid",
  "http://ppid-api:8000/integration/v1/statistics",
  "http://127.0.0.1:8001/mcp",
]) {
  await expect(validateMcpEndpoint(endpoint, aggregateOptions)).rejects.toBeInstanceOf(McpEndpointError);
}
```

- [ ] **Step 5: Use the centralized options in service and gateway**

Replace the inline option objects in:

```ts
validateMcpEndpoint(input.endpoint, mcpEndpointOptions(input.referenceAdapter))
prepareMcpEndpoint(connection.endpoint, mcpEndpointOptions(connection.referenceAdapter, timeout))
```

No PPID-specific endpoint or token is introduced into `gateway.ts`.

- [ ] **Step 6: Test unhealthy-to-healthy recovery without Platform restart**

Create a test-only loopback MCP server. Against the same `McpConnectionSecret`, assert:

```ts
expect((await checkMcpConnection(connection)).status).toBe("healthy");
await remote.close();
expect((await checkMcpConnection(connection)).status).toBe("unhealthy");
await remote.listen(originalPort);
expect((await checkMcpConnection(connection)).status).toBe("healthy");
```

Also assert `GET /api/health` remains `{ status: "ok" }`, and `createPlatformHealthService` reports MCP `degraded` rather than turning a PPID connection failure into a Platform liveness failure.

Start a second test MCP endpoint representing another institution and assert its health and invocation remain successful throughout the PPID endpoint outage. Assert the PPID-facing fallback says the service is temporarily unavailable and never says that the requested record does not exist.

- [ ] **Step 7: Run Platform MCP regressions and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/mcp-endpoint-policy.test.ts \
  tests/unit/mcp-gateway.test.ts \
  tests/unit/mcp-remote-recovery.test.ts \
  tests/unit/health-service.test.ts \
  tests/unit/platform-health-route.test.ts
npm run typecheck --workspace @gemastik/platform-web
git add systems/platform/web
git commit -m "refactor: keep Platform as remote MCP client"
```

### Task 8: Make PPID Bootstrap Update, Rediscover, Remap, and Republish

**Files:**
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Modify: `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/tests/unit/mcp-admin-service.test.ts`

**Interfaces:**
- Produces: `syncPpidAdapterConnection(input, ports): Promise<{ connectionId; revision; toolsByName }>`
- Consumes: existing `saveConnection`, `checkConnection`, and `discoverConnectionTools` services.
- Requires: `PPID_ADAPTER_ENDPOINT` and `PPID_ADAPTER_BEARER_TOKEN` for bootstrap execution.

- [ ] **Step 1: Add a minimum-length check to Platform credential writes**

In `saveConnection`, parse non-empty replacement Bearer tokens through:

```ts
const bearerCredential = z.string().trim().min(32);
```

Add tests that a 31-character token is rejected before encryption and a 32-character token is encrypted and saved.

- [ ] **Step 2: Write a failing existing-record synchronization test**

Export the synchronization helper and test:

```ts
const result = await syncPpidAdapterConnection({
  actorId,
  institutionId,
  endpoint: "http://ppid-mcp-server:8001/mcp",
  bearerToken: "n".repeat(32),
}, ports);

expect(ports.saveConnection).toHaveBeenCalledWith(expect.objectContaining({
  id: existingConnectionId,
  name: "PPID Adapter",
  endpoint: "http://ppid-mcp-server:8001/mcp",
  authType: "bearer_token",
  bearerToken: "n".repeat(32),
  referenceAdapter: false,
}));
expect(ports.checkConnection).toHaveBeenCalledBefore(ports.discoverConnectionTools);
expect(result.revision).toBe(4);
expect(Object.keys(result.toolsByName)).toHaveLength(7);
```

Run: `npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts`

Expected: FAIL because `ensureConnection` currently returns the old ID without updating it.

- [ ] **Step 3: Implement service-driven connection synchronization**

Use this port:

```ts
export type PpidAdapterSyncPorts = {
  findExisting(institutionId: string): Promise<{ id: string } | null>;
  saveConnection(input: Parameters<typeof saveConnection>[0]): Promise<{ id: string }>;
  checkConnection(input: Parameters<typeof checkConnection>[0]): Promise<McpHealth>;
  discoverConnectionTools(input: Parameters<typeof discoverConnectionTools>[0]): Promise<{ revision: number; toolCount: number }>;
  loadActiveTools(institutionId: string, connectionId: string): Promise<Array<{ id: string; name: string }>>;
};

export function createProductionPpidAdapterSyncPorts(
  supabase: ReturnType<typeof createAdminSupabase>,
): PpidAdapterSyncPorts;
```

`syncPpidAdapterConnection` always calls `saveConnection`, passing `id` when found. It then requires a healthy check, performs discovery, requires `toolCount === 7`, loads active tools, rejects duplicate/missing names, and returns the name-to-ID map.

Delete the synthetic `toolDefinitions` inserts and direct connection status/revision update from `discoverAdapterTools`.

- [ ] **Step 4: Require explicit bootstrap endpoint and credential**

In `main()`:

```ts
const endpoint = process.env.PPID_ADAPTER_ENDPOINT;
const bearerToken = process.env.PPID_ADAPTER_BEARER_TOKEN;
if (!endpoint || !bearerToken || bearerToken.length < 32) {
  throw new Error(
    "PPID_ADAPTER_ENDPOINT and a 32-character PPID_ADAPTER_BEARER_TOKEN are required",
  );
}
```

The bootstrap output prints connection ID and discovery revision, never endpoint or credential.

- [ ] **Step 5: Remap the existing four agent tools to the new discovery revision**

Keep `KnownToolName` limited to the four tools used by the MVP skills, but source every ID from the seven-tool discovery result. `saveAgentDraft` replaces stale mappings after `update_mcp_connection` deactivated old tools. The existing sandbox checks run against the rebuilt draft before publication.

- [ ] **Step 6: Republish only after health, discovery, remapping, and required tests**

The sequence in `main()` must be:

```ts
const synced = await syncPpidAdapterConnection({
  actorId: adminId,
  institutionId,
  endpoint,
  bearerToken,
}, createProductionPpidAdapterSyncPorts(supabase));

const agentDraft = buildResolvedPpidDraft({
  institutionId,
  adminId,
  agentId,
  connectionId: synced.connectionId,
  sourceId,
  toolsByName: synced.toolsByName,
  lockVersion,
});

const saved = await saveAgentDraft({
  actorId: adminId,
  institutionId,
  draft: agentDraft,
  expectedLockVersion: lockVersion,
});

for (const scenario of agentDraft.scenarios.filter((item) => item.required)) {
  const run = await runSandbox({
    actorId: adminId,
    institutionId,
    agentId,
    target: "draft",
    scenarioId: scenario.id,
    input: scenario.input,
  });
  if (run.status !== "completed" || run.assertions?.passed !== true) {
    throw new Error(`Required scenario failed: ${scenario.name}`);
  }
}

await publishPpidAgent({
  supabase,
  actorId: adminId,
  institutionId,
  agentId,
  expectedLockVersion: saved.lockVersion,
  draft: agentDraft,
});
```

Extract these pure/transaction-bound helpers from the current inline bootstrap code:

```ts
export function buildResolvedPpidDraft(input: {
  institutionId: string;
  adminId: string;
  agentId: string;
  connectionId: string;
  sourceId: string;
  toolsByName: Readonly<Record<string, string>>;
  lockVersion: number;
}): AgentDraft;

export async function publishPpidAgent(input: {
  supabase: ReturnType<typeof createAdminSupabase>;
  actorId: string;
  institutionId: string;
  agentId: string;
  expectedLockVersion: number;
  draft: AgentDraft;
}): Promise<{ versionId: string; versionNumber: number }>;
```

Do not return an existing publication unchanged. A failed health check, discovery, mapping, or required scenario exits non-zero and leaves the old publication unable to dispatch its now-inactive tool revision.

- [ ] **Step 7: Run bootstrap and publication lifecycle tests; commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/bootstrap-ppid-mvp.test.ts \
  tests/unit/mcp-admin-service.test.ts \
  tests/unit/mcp-connection-edit-invalidation.test.ts \
  tests/integration/ppid-publication-lifecycle.test.ts
git add systems/platform/web/scripts/bootstrap-ppid-mvp.ts systems/platform/web/lib/mcp/service.ts systems/platform/web/tests
git commit -m "feat: cut over PPID MCP connection bootstrap"
```

### Task 9: Cut Over Docker, Compose, Environment, and PPID Ingress

**Files:**
- Modify: `systems/ppid/mcp-server/Dockerfile`
- Modify: `systems/platform/compose.yml`
- Modify: `systems/platform/compose.dev.yml`
- Modify: `systems/ppid/compose.yml`
- Modify: `systems/ppid/compose.dev.yml`
- Modify: `compose.dev.yml`
- Modify: `.env.example`
- Modify: `systems/platform/.env.example`
- Modify: `systems/ppid/.env.example`
- Modify: `systems/ppid/api/Dockerfile`
- Modify: `systems/ppid/web/nginx.gateway.conf`
- Modify: `scripts/verify-compose-paths.mjs`
- Modify: `scripts/verify-compose.sh`
- Modify: `scripts/verify-dockerfiles.mjs`

**Interfaces:**
- Produces: Platform standalone with no MCP server.
- Produces: PPID standalone with `ppid-web`, `ppid-api`, and `ppid-mcp-server`.
- Produces: aggregate development endpoint `http://ppid-mcp-server:8001/mcp`.

- [ ] **Step 1: Make Compose verification fail on the old topology**

Extend the composed-config assertions:

```js
if (config.name === "platform" && config.services?.["platform-mcp-runtime"]) {
  failures.push("platform: must not define an MCP server");
}
if (config.name === "ppid") {
  for (const service of ["ppid-web", "ppid-api", "ppid-mcp-server"]) {
    if (!config.services?.[service]) failures.push(`ppid: missing ${service}`);
  }
}
```

Run: `npm run verify:compose`

Expected: FAIL because the old service is still Platform-owned.

- [ ] **Step 2: Remove the MCP service and internal PPID values from Platform Compose**

Delete the entire `platform-mcp-runtime` service from `systems/platform/compose.yml` and its development override from `systems/platform/compose.dev.yml`. Remove these `platform-web` environment entries:

```text
PLATFORM_MCP_RUNTIME_URL
PLATFORM_MCP_INTERNAL_TOKEN
```

Remove the `platform_mcp_node_modules` volume. Platform standalone development keeps host networking for its loopback AI tunnel but runs no MCP server.

- [ ] **Step 3: Add the PPID MCP service**

Add to `systems/ppid/compose.yml`:

```yaml
  ppid-mcp-server:
    build:
      context: ../..
      dockerfile: systems/ppid/mcp-server/Dockerfile
      target: production
    restart: unless-stopped
    depends_on:
      ppid-api:
        condition: service_healthy
    environment:
      PPID_MCP_PORT: 8001
      PPID_MCP_ACCESS_TOKEN: ${PPID_MCP_ACCESS_TOKEN:?Set PPID_MCP_ACCESS_TOKEN (minimum 32 characters)}
      PPID_MCP_ACCESS_TOKEN_NEXT: ${PPID_MCP_ACCESS_TOKEN_NEXT:-}
      PPID_MCP_REQUEST_TIMEOUT_MS: ${PPID_MCP_REQUEST_TIMEOUT_MS:-30000}
      PPID_MCP_SHUTDOWN_GRACE_MS: ${PPID_MCP_SHUTDOWN_GRACE_MS:-10000}
      PPID_MCP_RATE_LIMIT_PER_MINUTE: ${PPID_MCP_RATE_LIMIT_PER_MINUTE:-60}
      PPID_MCP_ALLOWED_ORIGINS: ${PPID_MCP_ALLOWED_ORIGINS:-}
      PPID_API_INTERNAL_URL: http://ppid-api:8000
      PPID_INTEGRATION_TOKEN: ${PPID_INTEGRATION_TOKEN:?Set PPID_INTEGRATION_TOKEN (minimum 32 characters)}
      PPID_MCP_CONTRACT_PATH: /usr/src/app/contracts/ppid-mcp-v2.json
      PPID_INTEGRATION_CONTRACT_PATH: /usr/src/app/systems/ppid/contracts/ppid-integration-v1.json
    expose:
      - "8001"
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:8001/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 10s
      timeout: 5s
      retries: 6
    stop_grace_period: 30s
    read_only: true
    tmpfs:
      - /tmp:size=16m
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
```

Change `ppid-api` to require the same `PPID_INTEGRATION_TOKEN` rather than accepting an empty value.

- [ ] **Step 4: Add the development override and aggregate network behavior**

In `systems/ppid/compose.dev.yml`, add the development target, source mounts, PPID contract mounts, a named Node dependency volume, and:

```yaml
    ports:
      - "${PPID_MCP_PORT:-8001}:8001"
```

In root `compose.dev.yml`, add the equivalent root-relative mounts. Remove `network_mode: host`, the loopback MCP runtime environment, and `ports: !reset []` from aggregate `platform-web`; it must stay on the aggregate Compose network so `ppid-mcp-server` resolves by service DNS. Set:

```yaml
      PLATFORM_MCP_AGGREGATE_DEV: "true"
```

Do not add `PPID_API_INTERNAL_URL` or `PPID_INTEGRATION_TOKEN` to `platform-web`.

- [ ] **Step 5: Build a PPID-owned non-root image**

The moved Dockerfile uses port `8001`, workspace `@gemastik/ppid-mcp-server`, and copies:

```dockerfile
COPY systems/ppid/mcp-server systems/ppid/mcp-server
COPY systems/ppid/contracts systems/ppid/contracts
COPY contracts/ppid-mcp-v2.json contracts/ppid-mcp-v2.json
```

The production stage keeps the same repository-relative paths under `/usr/src/app`, sets:

```dockerfile
WORKDIR /usr/src/app/systems/ppid/mcp-server
USER 1001
EXPOSE 8001
CMD ["node", "dist/index.js"]
```

Update `systems/ppid/api/Dockerfile` development stage to copy `systems/ppid/contracts` to `/app/contracts` and set:

```dockerfile
ENV PPID_INTEGRATION_CONTRACT_PATH=/app/contracts/ppid-integration-v1.json
```

- [ ] **Step 6: Expose MCP only through PPID ingress and deny Integration routes**

Add to `systems/ppid/web/nginx.gateway.conf`:

```nginx
        location = /mcp {
            set $mcp_upstream http://ppid-mcp-server:8001;
            proxy_pass $mcp_upstream/mcp;
            proxy_http_version 1.1;
            proxy_buffering off;
            proxy_read_timeout 65s;
            proxy_send_timeout 65s;
            proxy_set_header Host $host;
            proxy_set_header Authorization $http_authorization;
            proxy_set_header MCP-Session-Id $http_mcp_session_id;
            proxy_set_header Origin $http_origin;
            proxy_set_header X-Forwarded-Proto $scheme;
        }

        location ^~ /integration/ {
            return 404;
        }
```

Production continues to publish only `ppid-web:8080`; `ppid-api` and `ppid-mcp-server` have no host `ports`.

- [ ] **Step 7: Rewrite environment examples by owner**

`systems/platform/.env.example` contains none of the seven retired names and no PPID internal secret.

Add to `systems/ppid/.env.example`:

```dotenv
PPID_MCP_PORT=8001
PPID_MCP_ACCESS_TOKEN=replace-with-at-least-32-random-characters
PPID_MCP_ACCESS_TOKEN_NEXT=
PPID_MCP_REQUEST_TIMEOUT_MS=30000
PPID_MCP_SHUTDOWN_GRACE_MS=10000
PPID_MCP_RATE_LIMIT_PER_MINUTE=60
PPID_MCP_ALLOWED_ORIGINS=
PPID_INTEGRATION_TOKEN=replace-with-a-different-32-character-secret
```

The root `.env.example` contains those PPID service values plus bootstrap-only:

```dotenv
PPID_ADAPTER_ENDPOINT=http://ppid-mcp-server:8001/mcp
PPID_ADAPTER_BEARER_TOKEN=replace-with-the-same-value-as-PPID_MCP_ACCESS_TOKEN
```

Document that bootstrap variables are supplied only to the one-shot bootstrap command and are not mapped into the long-running Platform container.

- [ ] **Step 8: Update Docker and Compose verifiers**

Replace `systems/platform/mcp-runtime/Dockerfile` with `systems/ppid/mcp-server/Dockerfile` in `scripts/verify-dockerfiles.mjs`. Make `verify-compose.sh` pass `--aggregate` only for root config. In `verify-compose-paths.mjs`:

- standalone Platform development must retain host networking and have no MCP server;
- aggregate development must not use host networking, must set `PLATFORM_MCP_AGGREGATE_DEV=true`, and must contain `ppid-mcp-server`;
- PPID development exposes container port `8001`;
- production PPID config has no published port for `ppid-api` or `ppid-mcp-server`.

- [ ] **Step 9: Validate all six Compose combinations and images**

```bash
npm run verify:dockerfiles
npm run verify:compose
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env.example build ppid-mcp-server
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config --services
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env.example config --services
```

Expected Platform services contain no MCP server. Expected PPID services include `ppid-api`, `ppid-web`, and `ppid-mcp-server`.

- [ ] **Step 10: Commit deployment cutover**

```bash
git add compose.yml compose.dev.yml .env.example package.json package-lock.json scripts systems/platform systems/ppid
git commit -m "feat: deploy MCP server in PPID plane"
```

### Task 10: Add Permanent Plane-Separation and Security Verifiers

**Files:**
- Modify: `scripts/verify-repository-layout.mjs`
- Modify: `scripts/verify-repository-layout.test.mjs`
- Create: `scripts/verify-ppid-mcp-cutover.mjs`
- Modify: `package.json`
- Create: `systems/ppid/mcp-server/tests/security/boundaries.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-boundary.test.ts`

**Interfaces:**
- Produces: `verifyPpidMcpCutover(root): string[]`.
- Produces: root command `npm run verify:ppid-mcp-cutover`.

- [ ] **Step 1: Add retired paths to the repository-layout verifier**

Extend `legacyPaths`:

```js
const legacyPaths = [
  "ppid/frontend/my-app",
  "ppid/backend",
  "adapters/ppid",
  "systems/platform/mcp-runtime",
];
```

Add a workspace assertion for `systems/ppid/mcp-server` and ensure no nested lockfile is introduced.

- [ ] **Step 2: Write failing cutover-verifier tests**

Create fixture tests that prove the verifier reports:

```text
retired Platform MCP environment name
Platform Compose defines MCP server
PPID MCP service receives database credential
PPID Integration contract remains root-owned
PPID ingress exposes Integration API
```

Run: `node --test scripts/verify-repository-layout.test.mjs`

Expected: FAIL until `verifyPpidMcpCutover` exists.

- [ ] **Step 3: Implement active-source and ownership scans**

`verifyPpidMcpCutover(root)` scans tracked active runtime, deployment, environment, and operations files while excluding historical `docs/superpowers/specs`, `docs/superpowers/plans`, `docs/superpowers/evidence`, test directories, and the verifier source files that must name retired identifiers as negative assertions. It reports any active occurrence of:

```js
const retired = [
  "platform-mcp-runtime",
  "@gemastik/platform-mcp-runtime",
  "PLATFORM_MCP_RUNTIME_URL",
  "PLATFORM_MCP_INTERNAL_TOKEN",
  "MCP_RUNTIME_INTERNAL_TOKEN",
  "MCP_RUNTIME_PORT",
  "MCP_RUNTIME_REQUEST_TIMEOUT_MS",
  "MCP_RUNTIME_SHUTDOWN_GRACE_MS",
  "MCP_RUNTIME_LOG_LEVEL",
  "CONTRACTS_DIR",
];
```

It separately forbids `PPID_API_BASE_URL` and `PPID_INTEGRATION_TOKEN` under `systems/platform` while allowing `PPID_INTEGRATION_TOKEN` under `systems/ppid`.

It verifies:

```js
manifest.workspaces.includes("systems/ppid/mcp-server");
!manifest.workspaces.includes("systems/platform/mcp-runtime");
existsSync("contracts/ppid-mcp-v2.json");
existsSync("systems/ppid/contracts/ppid-integration-v1.json");
!existsSync("contracts/ppid-integration-v1.json");
```

- [ ] **Step 4: Validate rendered Compose secret ownership**

Have `scripts/verify-compose.sh` render Platform, PPID, and aggregate production JSON to temporary files and pass them to `verify-ppid-mcp-cutover.mjs`.

The verifier asserts:

```js
deepEqual(ppidMcpDatabaseKeys, []);
deepEqual(platformPpidInternalKeys, []);
ppid.services["ppid-mcp-server"].ports === undefined;
ppid.services["ppid-api"].ports === undefined;
aggregate.services["platform-web"] !== undefined;
aggregate.services["ppid-mcp-server"] !== undefined;
```

Database keys include `DATABASE_URL`, every `POSTGRES_*`, `SUPABASE_SECRET_KEY`, and `UPLOAD_DIR`.

- [ ] **Step 5: Add security tests at both trust boundaries**

PPID MCP tests cover:

- missing and wrong MCP token → identical 401 body;
- active and next token → accepted;
- disallowed Origin → rejected before MCP initialize;
- 61st per-credential call → 429;
- mutation timeout → one upstream call and `MUTATION_RESULT_UNKNOWN`;
- malformed upstream output → `UPSTREAM_CONTRACT_INVALID` with no raw body;
- logs and snapshots contain no NIK or token.

Platform tests cover:

- private and metadata addresses remain blocked in production;
- only exact aggregate-development `ppid-mcp-server:8001/mcp` is allowed;
- remote MCP failure returns unhealthy without failing `/api/health`;
- a mutation after dispatch is `unknown` and non-retryable.

- [ ] **Step 6: Add the verifier to root verification**

Add:

```json
{
  "verify:ppid-mcp-cutover": "node scripts/verify-ppid-mcp-cutover.mjs",
  "verify": "npm run verify:layout && npm run verify:ppid-mcp-cutover && npm run verify:dockerfiles && npm run lint && npm run typecheck && npm test && npm run test:ppid-cross-plane && npm run build && npm run verify:compose"
}
```

- [ ] **Step 7: Run permanent boundary gates and commit**

```bash
npm run verify:layout
npm run verify:ppid-mcp-cutover
npm test --workspace @gemastik/ppid-mcp-server -- tests/security
npm test --workspace @gemastik/platform-web -- tests/unit/gov-agent-boundary.test.ts tests/unit/mcp-endpoint-policy.test.ts
git add package.json scripts systems/ppid/mcp-server/tests/security systems/platform/web/tests/unit/gov-agent-boundary.test.ts
git commit -m "test: enforce PPID MCP plane separation"
```

### Task 11: Rewrite Operations Documentation and Record Acceptance Evidence

**Files:**
- Modify: `README.md`
- Modify: `systems/platform/README.md`
- Modify: `systems/ppid/README.md`
- Modify: `docs/operations/monorepo-compose.md`
- Modify: `docs/operations/ppid-integration.md`
- Modify: `docs/operations/lightrag-ai-plane.md`
- Modify: `docs/quality/gov-agent-mvp-acceptance.md`
- Create: `docs/superpowers/evidence/2026-07-25-platform-ppid-mcp-plane-separation.md`

**Interfaces:**
- Produces: one operational story for ownership, provisioning, rotation, failure, and rollback-by-forward-fix.
- Produces: exact verification evidence mapped to all fourteen acceptance criteria.

- [ ] **Step 1: Replace the active architecture description**

Every active architecture document must state this flow:

```text
Platform web
  -> encrypted mcp_connections URL + Bearer credential
  -> HTTPS /mcp owned by PPID
  -> ppid-mcp-server
  -> private /integration/v1/* with a different Bearer credential
  -> ppid-api domain services
  -> PPID database and private uploads
```

Include these exact ownership statements:

```text
Platform does not operate institution MCP servers.
PPID publishes and operates its own MCP endpoint.
Platform needs only the MCP URL and MCP credential.
The PPID Integration API is private to the PPID plane.
PPID remains the administrative source of truth.
PPID MCP unavailability does not mean a record or request does not exist.
```

- [ ] **Step 2: Rewrite service, port, and secret tables**

Document:

| Service | Owner | Container port | Public exposure |
| --- | --- | ---: | --- |
| `platform-web` | Platform | 3000 | Platform ingress |
| `ppid-web` | PPID | 8080 | PPID TLS ingress |
| `ppid-api` | PPID | 8000 | private network only |
| `ppid-mcp-server` | PPID | 8001 | PPID ingress `/mcp`; host port only in development |

Document the two different credentials and the active/next MCP overlap rotation sequence. State that database credentials appear only on `ppid-api`.

- [ ] **Step 3: Document bootstrap and cutover commands**

For aggregate development, run bootstrap inside `platform-web` so the Compose service name resolves:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env exec \
  -e PPID_MVP_FIXTURE_CONFIRMED=true \
  -e PPID_ADAPTER_ENDPOINT=http://ppid-mcp-server:8001/mcp \
  -e PPID_ADAPTER_BEARER_TOKEN \
  platform-web \
  npm run bootstrap:ppid-mvp --workspace @gemastik/platform-web -- \
  pemkab-bojonegoro /usr/src/app/systems/platform/web/README.md
```

Explain that the command updates an existing `PPID Adapter`, invalidates stale discovery/mappings, checks health, discovers all seven tools at a new revision, rebuilds mappings, runs required scenarios, and republishes. It never updates the connection with SQL.

For a deployed PPID endpoint, document the same workspace command with the real `https://<host-milik-ppid>/mcp` URL and an absolute regulation-file path reachable by the command process.

- [ ] **Step 4: Document credential rotation**

Record this exact order:

1. set the new value in `PPID_MCP_ACCESS_TOKEN_NEXT`;
2. redeploy PPID MCP and verify both credentials;
3. update the encrypted Platform connection credential;
4. run health and discovery;
5. promote the new credential to `PPID_MCP_ACCESS_TOKEN`;
6. clear `PPID_MCP_ACCESS_TOKEN_NEXT`; and
7. verify the old credential receives 401.

- [ ] **Step 5: Document failure behavior**

Include the spec failure matrix, especially:

- Platform `/api/health` remains live when PPID stops;
- the PPID connection becomes unhealthy and the citizen-facing response says the service is temporarily unavailable;
- other institutions and agents continue operating;
- after PPID returns, health and discovery recover without restarting Platform;
- unknown mutations are reconciled and never automatically resubmitted.

- [ ] **Step 6: Run the final verification matrix**

Run from a clean command shell with real non-production secrets supplied through environment:

```bash
git diff --check
npm run verify:layout
npm run verify:ppid-mcp-cutover
npm run verify:dockerfiles
npm run lint
npm run typecheck
npm test
npm run test:ppid-cross-plane
npm run build
npm run verify:compose
test -z "$(git diff --name-only -- systems/platform/web/supabase/migrations systems/ppid/api/alembic/versions)"
```

Expected: every command exits 0, and the final command confirms that no database migration changed.

- [ ] **Step 7: Exercise the live aggregate outage/recovery path**

With aggregate development running and the `PPID Adapter` bootstrapped:

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env stop ppid-mcp-server ppid-api
curl -fsS http://127.0.0.1:3000/api/health
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d ppid-api ppid-mcp-server
docker compose -f compose.yml -f compose.dev.yml --env-file .env exec platform-web \
  npm run bootstrap:ppid-mvp --workspace @gemastik/platform-web -- \
  pemkab-bojonegoro /usr/src/app/docs/operations/ppid-integration.md
```

Expected: Platform health returns `{"status":"ok"}` during the outage; PPID connection checks fail while stopped; after restart, bootstrap health/discovery succeeds without restarting `platform-web`.

- [ ] **Step 8: Write evidence with observed results and acceptance mapping**

Create `docs/superpowers/evidence/2026-07-25-platform-ppid-mcp-plane-separation.md` containing:

- the commit range and clean/known worktree state;
- every command from Steps 6–7 with exit code and concise output;
- the seven discovered tool names and discovery revision;
- proof that Platform Compose has no MCP service;
- proof that PPID Compose has exactly the three PPID runtimes;
- proof that MCP receives no database keys;
- proof that `/integration/v1/*` is not exposed by PPID ingress;
- outage and recovery observations; and
- a table mapping acceptance criteria 1–14 to the task, automated test, and observed evidence.

Do not copy credentials, NIK, raw tool payloads, or upstream error bodies into the evidence file.

- [ ] **Step 9: Run a final stale-reference scan and commit**

```bash
rg -n \
  'platform-mcp-runtime|@gemastik/platform-mcp-runtime|PLATFORM_MCP_RUNTIME_URL|PLATFORM_MCP_INTERNAL_TOKEN|MCP_RUNTIME_INTERNAL_TOKEN|MCP_RUNTIME_PORT|MCP_RUNTIME_REQUEST_TIMEOUT_MS|MCP_RUNTIME_SHUTDOWN_GRACE_MS|MCP_RUNTIME_LOG_LEVEL|CONTRACTS_DIR|systems/platform/mcp-runtime' \
  README.md systems docs/operations docs/quality scripts package.json package-lock.json compose.yml compose.dev.yml .env.example \
  -g '!docs/superpowers/specs/**' \
  -g '!docs/superpowers/plans/**' \
  -g '!docs/superpowers/evidence/**' \
  -g '!scripts/verify-ppid-mcp-cutover.mjs' \
  -g '!scripts/verify-repository-layout.mjs' \
  -g '!scripts/verify-repository-layout.test.mjs' \
  -g '!systems/**/tests/**'
```

Expected: no matches.

```bash
git add README.md systems/platform/README.md systems/ppid/README.md docs .env.example
git commit -m "docs: document PPID-owned MCP operations"
```

### Task 12: Final Review Gate

**Files:**
- Review: all files changed by Tasks 1–11
- Modify if required: `docs/superpowers/evidence/2026-07-25-platform-ppid-mcp-plane-separation.md`

**Interfaces:**
- Consumes: completed implementation and evidence.
- Produces: a release-ready hard cutover with no compatibility endpoint.

- [ ] **Step 1: Review the complete diff for ownership violations**

Run:

```bash
git diff --stat HEAD~11..HEAD
git diff HEAD~11..HEAD -- systems/platform systems/ppid compose.yml compose.dev.yml package.json
```

Expected: Platform has only MCP client/control-plane changes; PPID owns the server, private contract, service configuration, and internal Integration credential.

- [ ] **Step 2: Re-run the complete release gate from current HEAD**

```bash
npm run verify
git diff --check
git status --short
```

Expected: verification exits 0, whitespace check is clean, and status contains only the evidence update if observed final command output was added.

- [ ] **Step 3: Confirm the hard-cutover negative assertions**

Run:

```bash
test ! -e systems/platform/mcp-runtime
test ! -e contracts/ppid-integration-v1.json
test -e systems/ppid/mcp-server
test -e systems/ppid/contracts/ppid-integration-v1.json
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config --services | rg -v 'mcp'
```

Expected: all tests succeed and Platform service output contains no MCP server.

- [ ] **Step 4: Commit any evidence-only finalization**

If Step 2 added observed evidence:

```bash
git add docs/superpowers/evidence/2026-07-25-platform-ppid-mcp-plane-separation.md
git commit -m "docs: record PPID MCP cutover evidence"
```

If the evidence already contains the final observed results, leave the branch unchanged.

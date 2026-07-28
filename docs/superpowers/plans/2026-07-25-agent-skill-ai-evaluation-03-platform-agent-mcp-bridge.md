# Agent Skill Evaluation Platform, Agent, and MCP Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the Platform authoritative for Admin/tenant scope, signed evaluator control, production Agent execution, MCP credentials/effect policy, mutation confirmation, exactly-once dispatch, and content-free audit.

**Architecture:** Management handlers derive all IDs and policy from the guarded Skill route, mint a short-lived callback JWT bound to that scope, and call the evaluator through the existing HMAC signing pattern. Internal callback routes use the production Agent runtime with a validated temporary manifest; MCP calls pass through a fail-closed confirmation bridge and the existing mutation idempotency ledger.

**Tech Stack:** Next.js 16, TypeScript 6, Zod 4.4.3, Supabase, existing Gov-Agent/MCP/Skill services, Vitest.

## Global Constraints

- Browser-supplied institution, Agent, revision, MCP mapping, workspace, callback audience, or policy values are ignored/rejected.
- Callback token is bound to session/institution/Agent/workspace/audience/expiry and never reaches model/script.
- Browser cannot invoke internal turn/MCP routes.
- Missing/unknown/stale/conflicting tool classification is `mutation`.
- Mutation pauses before dispatch, requires Admin decision, uses one idempotency key, is dispatched once, and is never retried.
- Audit persists only IDs, actor/time/action, MCP server/tool name, and approve/reject/promotion decision.
- Turn execution stores no conversation, output, transcript, argument, or tool result.

---

### Task 1: Build the signed evaluator client and Admin-scoped control service

**Files:**
- Create: `systems/platform/web/lib/skill-evaluations/client.ts`
- Create: `systems/platform/web/lib/skill-evaluations/control.ts`
- Create: `systems/platform/web/lib/skill-evaluations/callback-token.ts`
- Create: `systems/platform/web/tests/unit/skill-evaluation-client.test.ts`
- Create: `systems/platform/web/tests/unit/skill-evaluation-control.test.ts`
- Modify: `systems/platform/web/.env.example`

**Interfaces:**
- Consumes: `signAdapterRequest`, `requireInstitutionAdmin`, Skill repository, Agent/MCP queries.
- Produces: `SkillEvaluatorClient`, `createEvaluationControlService(deps)`, and `mint/verifyEvaluationCallbackToken`.

- [ ] **Step 1: Write failing signature and scope tests**

```typescript
it("derives scope server-side and mints a callback token without credentials", async () => {
  const deps = fakeDeps();
  const service = createEvaluationControlService(deps);
  await service.create({
    actorId: ACTOR_ID, institutionId: INSTITUTION_ID,
    agentId: AGENT_ID, skillId: SKILL_ID,
  });
  expect(deps.client.created).toMatchObject({
    agentId: AGENT_ID, sourceRevisionId: REVISION_ID,
    callbackAudience: "skill-evaluation-callback",
  });
  expect(JSON.stringify(deps.client.created)).not.toMatch(/credential|endpoint|prompt|output/i);
});

it("rejects a Skill outside the guarded Agent/institution", async () => {
  const service = createEvaluationControlService(fakeDeps({ owned: false }));
  await expect(service.create({
    actorId: ACTOR_ID, institutionId: INSTITUTION_ID,
    agentId: AGENT_ID, skillId: OTHER_SKILL_ID,
  })).rejects.toThrow("SKILL_EVALUATION_SCOPE");
});
```

- [ ] **Step 2: Implement the signed client**

Use the same canonical signing headers as `LightRagClient`, a fresh nonce/correlation ID per request, UUID idempotency keys for POST/DELETE, a `120_000 ms` control timeout, bounded `64 KiB` error parsing, and strict response schemas:

```typescript
export interface SkillEvaluatorClient {
  create(workspaceKey: string, request: CreateEvaluationRequest): Promise<SessionCreated>;
  uploadInput(workspaceKey: string, sessionId: string, input: EvaluationInputUpload): Promise<InputAccepted>;
  command(workspaceKey: string, sessionId: string, command: EvaluationCommand): Promise<CommandResponse>;
  events(workspaceKey: string, sessionId: string, cursor: number, signal: AbortSignal): Promise<Response>;
  confirm(workspaceKey: string, sessionId: string, confirmationId: string, decision: "approve" | "reject"): Promise<void>;
  delete(workspaceKey: string, sessionId: string): Promise<void>;
}
```

- [ ] **Step 3: Implement callback token claims and control creation**

```typescript
type EvaluationCallbackClaims = {
  purpose: "skill_evaluation_callback";
  sessionId: string;
  institutionId: string;
  agentId: string;
  skillId: string;
  sourceRevisionId: string;
  workspaceKey: string;
  audience: "skill-evaluation-callback";
  expiresAt: number;
};
```

Sign with a dedicated 32-byte server secret using HS256, set expiry no later than the session absolute timeout, and use constant-time signature comparison. `control.create()` loads the Agent/Skill/revision/MCP mappings with an admin client under exact institution/Agent predicates, verifies checksums while streaming package files, derives the workspace key server-side, creates the evaluator session, then uploads the source `.skill` package; on upload failure it deletes the partial evaluator session.

- [ ] **Step 4: Verify and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/skill-evaluation-client.test.ts \
  tests/unit/skill-evaluation-control.test.ts
git add systems/platform/web/lib/skill-evaluations/client.ts \
  systems/platform/web/lib/skill-evaluations/control.ts \
  systems/platform/web/lib/skill-evaluations/callback-token.ts \
  systems/platform/web/tests/unit/skill-evaluation-client.test.ts \
  systems/platform/web/tests/unit/skill-evaluation-control.test.ts \
  systems/platform/web/.env.example
git commit -m "feat: control signed skill evaluations"
```

Expected: PASS; a forged browser scope never changes the created session.

---

### Task 2: Add the non-persistent production Agent evaluation endpoint

**Files:**
- Create: `systems/platform/web/lib/gov-agent/evaluation.ts`
- Create: `systems/platform/web/app/api/internal/skill-evaluations/[sessionId]/turns/route.ts`
- Create: `systems/platform/web/tests/unit/skill-evaluation-turns.test.ts`
- Modify: `systems/platform/web/lib/gov-agent/workflow.ts`
- Modify: `systems/platform/web/lib/gov-agent/tools.ts`

**Interfaces:**
- Consumes: verified callback claims, existing Agent draft/published projection, production AI/retrieval/tool workflow, and temporary validated manifest.
- Produces: `runEvaluationTurn(input: EvaluationTurnInput) -> PlatformTurnResponse`.

- [ ] **Step 1: Write failing boundary parity tests**

```typescript
it("uses identical production configuration except the selected Skill manifest", async () => {
  const production = capturedProductionContext();
  const evaluation = await runEvaluationTurn(turnInput(), fakePorts(production));
  expect(evaluation.config).toMatchObject({
    model: production.model,
    knowledgeScopes: production.knowledgeScopes,
    mcpMappings: production.mcpMappings,
    runtimePolicy: production.runtimePolicy,
  });
  expect(evaluation.config.skillManifest.rootChecksum).toBe(CANDIDATE_CHECKSUM);
  expect(evaluation.config.persistConversation).toBe(false);
});

it("supports without_skill without exposing any package tool", async () => {
  const response = await runEvaluationTurn(turnInput({ configuration: "without_skill" }), fakePorts());
  expect(response.exposedScriptTools).toEqual([]);
  expect(response.prompt).not.toContain("SKILL.md");
});
```

- [ ] **Step 2: Extract a production runtime port without changing citizen behavior**

Add optional evaluation dependencies to the workflow rather than a second Agent implementation:

```typescript
export type AgentExecutionMode =
  | { kind: "production"; persistConversation: true }
  | {
      kind: "evaluation";
      persistConversation: false;
      configuration: "without_skill" | "with_skill";
      manifest: EvaluationManifest | null;
      seed: number | null;
    };
```

`runEvaluationTurn` loads the same server-resolved Agent model, Knowledge, MCP mappings, and runtime policy. It validates the temporary manifest with `validatePackageFilesWithBytes`, builds prompt/tool descriptors outside untrusted package content, and returns one closed response: completed output/metrics, MCP request, or script request. It accepts prior tool results for continuation, caps the turn chain at 32, and never invokes the conversation repository.

- [ ] **Step 3: Protect the internal route**

The route:

```typescript
const claims = await verifyEvaluationCallbackToken(request);
if (claims.sessionId !== params.sessionId) return safeError("CALLBACK_SCOPE", 403);
const parsed = platformTurnRequestSchema.safeParse(await boundedJson(request, 1_048_576));
```

It overwrites institution/Agent/Skill/revision/workspace from claims, rejects browser cookies as authentication, validates audience/expiry, strips model `thinking` from the response, and uses safe correlation-only errors. The callback token stays only in route/control memory and is never passed to `runEvaluationTurn`.

- [ ] **Step 4: Verify parity and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/gov-agent-workflow.test.ts \
  tests/unit/skill-evaluation-turns.test.ts
git add systems/platform/web/lib/gov-agent/evaluation.ts \
  systems/platform/web/lib/gov-agent/workflow.ts \
  systems/platform/web/lib/gov-agent/tools.ts \
  systems/platform/web/app/api/internal/skill-evaluations/'[sessionId]'/turns/route.ts \
  systems/platform/web/tests/unit/skill-evaluation-turns.test.ts
git commit -m "feat: run nonpersistent production agent evaluations"
```

Expected: production regression tests and evaluation parity tests PASS.

---

### Task 3: Implement fail-closed MCP confirmation and exactly-once mutation

**Files:**
- Create: `systems/platform/web/lib/skill-evaluations/mcp-bridge.ts`
- Create: `systems/platform/web/app/api/internal/skill-evaluations/[sessionId]/mcp-calls/route.ts`
- Create: `systems/platform/web/tests/unit/skill-evaluation-mcp.test.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/lib/mcp/policy.ts`

**Interfaces:**
- Consumes: callback claims, existing mapped-tool loader, `callMcpToolForServerParsing`, and `claim_mcp_mutation_idempotency`.
- Produces: `requestEvaluationMcpCall(input) -> PlatformMcpResponse` and opaque argument-bound confirmation tokens.

- [ ] **Step 1: Write failing fail-closed/exactly-once tests**

```typescript
it.each(["missing", "unknown", "stale", "conflicting"] as const)(
  "treats %s effect classification as mutation",
  async (classification) => {
    const response = await bridge(classification).call(readRequest());
    expect(response.type).toBe("confirmation_required");
    expect(fakeGateway.calls).toHaveLength(0);
  },
);

it("dispatches an approved mutation exactly once and never retries unknown outcome", async () => {
  const first = await bridge().call(mutationRequest());
  expect(first.type).toBe("confirmation_required");
  fakeGateway.result = { status: "unknown", retryable: false };
  const approved = await bridge().call(approvedMutation(first));
  const replay = await bridge().call(approvedMutation(first));
  expect(fakeGateway.calls).toHaveLength(1);
  expect(replay).toEqual(approved);
});
```

- [ ] **Step 2: Resolve effect class from the stored mapping**

Add a server-only loader returning:

```typescript
type EvaluationMappedTool = {
  serverName: string;
  toolId: string;
  toolName: string;
  inputSchema: object;
  active: boolean;
  mapped: boolean;
  effect: "read" | "mutation";
  classificationRevision: number;
};
```

Return `mutation` if the mapping/tool is absent, inactive, schema-invalid, classification revision differs from the session snapshot, or `is_mutation` conflicts with `requires_confirmation`. Only a known active mapping with `is_mutation=false` is `read`.

- [ ] **Step 3: Bind confirmation to the exact request**

Create a 15-minute HMAC token over:

```text
sessionId
institutionId
agentId
skillId
toolId
sha256(canonicalJson(arguments))
confirmationId
expiresAt
```

The initial mutation response includes the opaque token, tool name, and a temporary allowlisted summary capped at 500 characters; it performs no network call. On approve, verify HMAC/expiry/scope/argument hash, claim the existing mutation idempotency key, invoke once, and cache only the idempotency outcome in the existing ledger. Reject/timeout returns explicit denial. Read calls may retry at most twice only when `retryable=true` and no dispatch occurred.

- [ ] **Step 4: Verify and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/mcp-policy.test.ts \
  tests/unit/mcp-service.test.ts \
  tests/unit/skill-evaluation-mcp.test.ts
git add systems/platform/web/lib/skill-evaluations/mcp-bridge.ts \
  systems/platform/web/app/api/internal/skill-evaluations/'[sessionId]'/mcp-calls/route.ts \
  systems/platform/web/lib/mcp/service.ts systems/platform/web/lib/mcp/policy.ts \
  systems/platform/web/tests/unit/skill-evaluation-mcp.test.ts
git commit -m "feat: bridge approved evaluation mcp calls"
```

Expected: PASS; mutations are absent before approval and exactly one gateway call exists after replay.

---

### Task 4: Add payload-free management handlers and audit

**Files:**
- Create: `systems/platform/web/lib/skill-evaluations/audit.ts`
- Create: `systems/platform/web/app/api/workspaces/[institutionSlug]/skill-evaluations/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[institutionSlug]/skill-evaluations/[sessionId]/commands/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[institutionSlug]/skill-evaluations/[sessionId]/events/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[institutionSlug]/skill-evaluations/[sessionId]/inputs/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[institutionSlug]/skill-evaluations/[sessionId]/confirmations/[confirmationId]/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[institutionSlug]/skill-evaluations/[sessionId]/route.ts`
- Create: `systems/platform/web/tests/unit/skill-evaluation-routes.test.ts`
- Modify: `systems/platform/web/lib/audit/sanitize.ts`

**Interfaces:**
- Consumes: `requireInstitutionAdmin`, control service, evaluator client, and minimal audit service.
- Produces: same-origin management API and transparent SSE proxy.

- [ ] **Step 1: Write failing authorization, streaming, and audit tests**

```typescript
it("proxies SSE bytes without parsing or persistence", async () => {
  const upstream = sseResponse(["id: 4\nevent: evaluation\ndata: {\"eventId\":4}\n\n"]);
  const response = await eventsRoute(adminRequest({ lastEventId: "3" }), fakeDeps(upstream));
  expect(await response.text()).toBe(await upstream.clone().text());
  expect(fakeDatabase.inserts).toEqual([]);
});

it("audit allowlist drops evaluation content", () => {
  expect(evaluationAuditMetadata({
    sessionId: SESSION_ID, agentId: AGENT_ID, sourceRevisionId: REVISION_ID,
    toolName: "ppid.submit", decision: "approve",
    prompt: "secret", output: "secret", score: 1, arguments: { nik: "x" },
  } as never)).toEqual({
    sessionId: SESSION_ID, agentId: AGENT_ID, sourceRevisionId: REVISION_ID,
    toolName: "ppid.submit", decision: "approve",
  });
});
```

- [ ] **Step 2: Implement same-origin route handlers**

Every route calls `requireInstitutionAdmin(institutionSlug)`, resolves the session binding from a short-lived encrypted `HttpOnly`, `Secure`, `SameSite=Strict` binding cookie, rejects cross-session/cross-Skill access, bounds JSON/uploads, and forwards only parsed commands. Events pass through `Last-Event-ID`, stream bytes without buffering, set `Cache-Control: no-store, no-transform`, and disable framework/request body logging.

Only confirmation decisions and promotion (Plan 05) append audit. The exact metadata allowlist is:

```typescript
type EvaluationAuditMetadata = {
  sessionId: string;
  agentId: string;
  sourceRevisionId?: string;
  resultRevisionId?: string;
  mcpServerName?: string;
  toolName?: string;
  decision?: "approve" | "reject";
};
```

Do not add prompt/input/output/transcript/assertion/score/token/argument/result/reasoning keys to the type.

- [ ] **Step 3: Verify and commit**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/skill-evaluation-routes.test.ts \
  tests/unit/audit-sanitize.test.ts
git add systems/platform/web/lib/skill-evaluations/audit.ts \
  systems/platform/web/app/api/workspaces/'[institutionSlug]'/skill-evaluations \
  systems/platform/web/lib/audit/sanitize.ts \
  systems/platform/web/tests/unit/skill-evaluation-routes.test.ts
git commit -m "feat: proxy ephemeral skill evaluation sessions"
```

Expected: PASS; no route test observes durable evaluation payload writes.

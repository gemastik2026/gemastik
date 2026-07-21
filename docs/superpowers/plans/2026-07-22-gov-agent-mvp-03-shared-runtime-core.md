# Gov-Agent MVP Shared Runtime Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mengganti orkestrasi one-shot sandbox dan simulasi warga dengan shared runtime core domain-agnostic yang memiliki state machine, structured model decisions, scoped RAG, policy-enforced capabilities, consent, confirmation, idempotency, reconciliation, serta proyeksi citizen yang aman.

**Architecture:** Core adalah TypeScript server-only tanpa React, Supabase, admin actor, atau PPID types. Seluruh IO masuk melalui bound ports. Sandbox dan citizen membuat closure port setelah boundary auth/capability masing-masing terverifikasi; core yang sama menghasilkan internal execution, kemudian adapter memproyeksikannya menjadi trace admin atau citizen view tanpa diagnostics.

**Tech Stack:** TypeScript 6, Zod 4, existing Ollama gateway, knowledge retrieval, MCP gateway, sandbox service, Vitest, dan server-only modules.

## Global Constraints

- Plan 00 harus selesai dan kontrak tidak boleh diubah sepihak.
- Jangan mengimpor React, Next route primitives, Supabase client, atau `adapters/ppid/**` dari `lib/runtime/**`.
- `BoundRuntimePorts` tidak menerima `actorId`, institution slug, target draft, atau browser-selected version.
- Model hanya mengusulkan agent/skill/field/tool; state machine dan policy mengambil keputusan final.
- Citation wajib berasal dari retrieval result yang sama; procedural response tanpa evidence tidak boleh dibuat.
- Mutation idempotency key dibuat server-side ketika state masuk `executing`.
- `unknown` hanya boleh menjalankan declared reconciliation read; mutation tidak diulang otomatis.
- Core internal boleh memiliki diagnostics; citizen projection wajib membuang prompt, trace, chunks, tool payload, endpoint, actor ID, dan NIK.
- Sandbox public API dan auth boundary tetap backward-compatible selama migrasi.

---

### Task 1: Implement pure runtime state machine

**Files:**
- Create: `lib/runtime/state-machine.ts`
- Create: `tests/unit/runtime-state-machine.test.ts`

**Interfaces:**

```ts
export interface RuntimeSessionState {
  runtimeId: string;
  revision: number;
  phase: RuntimeState;
  language: "id";
  activeAgent: { institutionId: string; agentId: string; versionId: string } | null;
  activeSkillId: string | null;
  fields: Record<string, { value: unknown; confirmed: boolean }>;
  pendingConsent: { id: string; purpose: string; fields: string[] } | null;
  confirmation: { id: string; operation: string } | null;
  execution: {
    idempotencyKey: string;
    status: "pending" | "success" | "failure" | "action_required" | "unknown";
  } | null;
  caseReference: string | null;
}

export type RuntimeTransition =
  | { type: "clarification.requested" }
  | { type: "handoff.proposed"; agent: RuntimeSessionState["activeAgent"]; consent: NonNullable<RuntimeSessionState["pendingConsent"]> }
  | { type: "handoff.accepted"; consentId: string }
  | { type: "handoff.declined"; consentId: string }
  | { type: "skill.selected"; skillId: string }
  | { type: "field.accepted"; fieldKey: string; value: unknown }
  | { type: "review.requested" }
  | { type: "review.edit_requested"; fieldKey: string }
  | { type: "confirmation.requested"; confirmationId: string; operation: string }
  | { type: "execution.started"; confirmationId: string; idempotencyKey: string }
  | { type: "execution.finished"; status: NonNullable<RuntimeSessionState["execution"]>["status"]; caseReference?: string }
  | { type: "handoff.required" }
  | { type: "session.reset"; runtimeId: string };

export function transitionRuntime(state: RuntimeSessionState, event: RuntimeTransition): RuntimeSessionState;
```

- [ ] **Step 1: Tulis exhaustive transition tests**

Cover legal graph:

- discovering → clarifying/handoff_pending/human_handoff/failed;
- clarifying → clarifying/handoff_pending/human_handoff/failed;
- consent accepted → collecting; declined → discovering and clear proposed context;
- collecting valid field → collecting/reviewing; invalid value never enters reducer;
- review edit → collecting; accept → confirmation_pending;
- confirm → executing with server key;
- success → case_created/completed; failure → failed; action_required → human_handoff; unknown remains executing;
- case refresh retains case_created;
- terminal state only exits via reset.

Also test stale consent/confirmation IDs and illegal transitions throw typed `RUNTIME_TRANSITION_INVALID` without mutating input.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/runtime-state-machine.test.ts
```

- [ ] **Step 3: Implement immutable reducer**

No IO, Date, UUID, or model call inside reducer. Revision increments exactly once per accepted transition.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/runtime-state-machine.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add lib/runtime/state-machine.ts tests/unit/runtime-state-machine.test.ts
git commit -m "feat(runtime): add pure conversation state machine"
```

### Task 2: Implement command/model schemas, field validation, dan public projection

**Files:**
- Create: `lib/runtime/schemas.ts`
- Create: `lib/runtime/field-validation.ts`
- Create: `lib/runtime/public-projection.ts`
- Create: `tests/unit/runtime-schemas.test.ts`
- Create: `tests/unit/runtime-field-validation.test.ts`
- Create: `tests/unit/runtime-public-projection.test.ts`

**Interfaces:**

```ts
export const citizenCommandEnvelopeSchema: z.ZodType<CitizenCommandEnvelope>;
export const agentRoutingDecisionSchema: z.ZodType<{
  outcome: "selected" | "clarification" | "handoff";
  agentId?: string;
  confidence: number;
  clarification?: string;
}>;
export const skillDecisionSchema: z.ZodType<{
  skillId: string;
  procedural: boolean;
  answerIntent: string;
  proposedTool: { toolId: string; input: Record<string, unknown> } | null;
}>;

export function validateRuntimeField(field: SkillFieldDraft, value: unknown):
  | { valid: true; value: unknown }
  | { valid: false; message: string };

export function toCitizenRuntimeView(execution: RuntimeExecution): CitizenTurnResult;
```

- [ ] **Step 1: Tulis RED tests**

Cover max 8,000 character message, strict command keys, invalid/stale revision, all field types/rules, invalid field preserving other values, PPID-style 16-digit lookup value in `message.send` redirected to the dedicated protected lookup prompt without message/state persistence, and citizen projection removing diagnostics/raw chunks/tool input-output/prompt/version target/actor/endpoint/NIK. Public documents are included only after generic policy output marks them public.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/runtime-schemas.test.ts tests/unit/runtime-field-validation.test.ts tests/unit/runtime-public-projection.test.ts
```

- [ ] **Step 3: Implement schemas/validators/projector**

Do not use `JSON.stringify` based blacklist as the only projection boundary; construct citizen view through an allowlist. Sanitizer remains defense-in-depth.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/runtime-schemas.test.ts tests/unit/runtime-field-validation.test.ts tests/unit/runtime-public-projection.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add lib/runtime/schemas.ts lib/runtime/field-validation.ts lib/runtime/public-projection.ts tests/unit/runtime-schemas.test.ts tests/unit/runtime-field-validation.test.ts tests/unit/runtime-public-projection.test.ts
git commit -m "feat(runtime): validate commands fields and citizen projection"
```

### Task 3: Extract domain-agnostic prompts dan grounded-answer pipeline

**Files:**
- Create: `lib/runtime/prompts.ts`
- Create: `lib/runtime/grounding.ts`
- Modify: `lib/sandbox/prompt.ts`
- Create: `tests/unit/runtime-prompts.test.ts`
- Create: `tests/unit/runtime-grounding.test.ts`
- Modify: `tests/unit/sandbox-prompt.test.ts`

**Interfaces:**

```ts
export function buildAgentRoutingPrompt(input: {
  text: string;
  agents: PublishedAgentDescriptor[];
}): GenerateRequest;

export function buildSkillDecisionPrompt(input: {
  text: string;
  agent: RuntimeAgentConfig;
}): GenerateRequest;

export async function produceGroundedAnswer(input: {
  query: string;
  decision: SkillDecision;
  agent: RuntimeAgentConfig;
  evidence: RuntimeEvidence;
  generate: BoundRuntimePorts["generate"];
}): Promise<{ message: string; citations: Citation[] }>;
```

- [ ] **Step 1: Tulis failing prompt/grounding tests**

Cover structured JSON schemas, only published descriptors in router prompt, active skill allowlist, citation IDs limited to retrieved sources, procedural no-evidence returns configured fallback/handoff without model claim, invalid citation rejected, and cross-agent/source IDs absent.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/runtime-prompts.test.ts tests/unit/runtime-grounding.test.ts tests/unit/sandbox-prompt.test.ts
```

- [ ] **Step 3: Extract shared prompt builder**

Keep `lib/sandbox/prompt.ts` as compatibility re-export/decorator until sandbox adapter migration completes. Prompt text may contain configuration and evidence, never credentials, endpoint, NIK, raw consent payload, or transcript outside the current/minimized context.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/runtime-prompts.test.ts tests/unit/runtime-grounding.test.ts tests/unit/sandbox-prompt.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add lib/runtime/prompts.ts lib/runtime/grounding.ts lib/sandbox/prompt.ts tests/unit/runtime-prompts.test.ts tests/unit/runtime-grounding.test.ts tests/unit/sandbox-prompt.test.ts
git commit -m "refactor(runtime): share routing and grounded answer pipeline"
```

### Task 4: Implement shared runtime orchestrator

**Files:**
- Create: `lib/runtime/orchestrator.ts`
- Create: `tests/unit/runtime-orchestrator.test.ts`

**Interfaces:**

```ts
export interface BoundRuntimePorts {
  loadState(): Promise<RuntimeSessionState>;
  compareAndSwapState(input: { expectedRevision: number; next: RuntimeSessionState }): Promise<void>;
  listPublishedAgents(): Promise<PublishedAgentDescriptor[]>;
  loadAgent(ref: { agentId: string; versionId: string }): Promise<RuntimeAgentConfig>;
  generate(input: { prompt: string; jsonSchema: object }): Promise<string>;
  retrieve(input: RuntimeRetrievalRequest): Promise<RuntimeEvidence>;
  authorizeCapability(input: RuntimeCapabilityRequest): Promise<RuntimePolicyDecision>;
  callCapability(input: RuntimeCapabilityCall): Promise<McpCallResult>;
  recordConsent(input: RuntimeConsentRecord): Promise<string>;
  recordHandoff(input: RuntimeContextHandoff): Promise<string>;
  appendEvent(input: RuntimeEventRecord): Promise<void>;
  now(): Date;
  newId(): string;
}

export interface RuntimeExecution {
  state: RuntimeSessionState;
  messages: RuntimeMessage[];
  citations: Citation[];
  caseView: PublicCaseView | null;
  prompt: CitizenTurnResult["prompt"];
  diagnostics: RuntimeDiagnostics;
}

export function createRuntimeCore(ports: BoundRuntimePorts): {
  dispatch(envelope: CitizenCommandEnvelope): Promise<RuntimeExecution>;
};
```

- [ ] **Step 1: Tulis RED orchestration tests per phase**

Cover ambiguous routing, handoff consent minimization, declined consent no handoff record, active-version/skill selection, progressive field validation, adapter `failure.fieldErrors` mapped back to the named field without clearing other fields, `action_required` mapped to a safe prompt/handoff, review/edit, confirmation, server-side UUID idempotency, tool authorization before network, all four MCP outcomes, no-evidence fallback, CAS conflict, event sanitizer input, and case refresh through read capability.

- [ ] **Step 2: Tambah failure/reconciliation tests**

Mutation timeout → `unknown`; only declared reconciliation tool is called; committed reconciliation → success without re-mutation; not found stays unknown/handoff according policy; inconsistent result → human handoff.

- [ ] **Step 3: Run RED**

```bash
npm test -- tests/unit/runtime-orchestrator.test.ts
```

- [ ] **Step 4: Implement orchestrator in small command handlers**

Each handler returns transition + effects, then CAS persists exactly once. Append event failure must be observable/operationally reported but must not convert definite external mutation success into failure. Define this behavior in tests.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/runtime-state-machine.test.ts tests/unit/runtime-orchestrator.test.ts tests/unit/runtime-grounding.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add lib/runtime/orchestrator.ts tests/unit/runtime-orchestrator.test.ts
git commit -m "feat(runtime): orchestrate federated citizen workflows"
```

### Task 5: Jalankan admin sandbox melalui shared core

**Files:**
- Create: `lib/sandbox/runtime-adapter.ts`
- Modify: `lib/sandbox/orchestrator.ts`
- Modify: `lib/sandbox/production.ts`
- Modify: `lib/sandbox/types.ts`
- Modify: `app/(management)/workspace/[institutionSlug]/sandbox/actions.ts`
- Modify: `components/sandbox/sandbox-console.tsx`
- Create: `tests/unit/sandbox-runtime-adapter.test.ts`
- Modify: `tests/unit/sandbox-orchestrator.test.ts`
- Modify: `tests/unit/sandbox-actions.test.ts`
- Create: `tests/contract/sandbox-citizen-runtime-parity.test.ts`

**Interfaces:**

- Preserve `runSandbox(input)` and `confirmSandboxMutation(input)` public methods.
- Change confirmation boundary so server creates idempotency key; browser sends only authenticated `runId`/confirmation intent.
- `createSandboxPorts({ actorId, institutionId, target, versionId? })` binds admin scope outside core.
- Runtime diagnostics map to sanitized `SandboxRetrievalTrace`/`SandboxToolTrace`; assertions remain sandbox adapter concern.

- [ ] **Step 1: Tulis parity/auth RED tests**

Prove same agent/evidence/model decision produces same selected skill, citation rules, confirmation semantics, and outcome through sandbox/citizen adapters. Also prove action still derives actor/institution from `requireInstitutionAdmin`, rejects cross-tenant run, and cannot accept client-provided idempotency key.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/sandbox-runtime-adapter.test.ts tests/unit/sandbox-actions.test.ts tests/contract/sandbox-citizen-runtime-parity.test.ts
```

- [ ] **Step 3: Implement adapter dan façade**

Do not rewrite persistence/audit into core. Sandbox adapter decorates core with scenario assertion, management audit, target draft/active loader, and sanitized diagnostics. Replace private Snapshot v1 parsing in `lib/sandbox/production.ts` with Plan 00 normalizer.

- [ ] **Step 4: Update UI confirmation call**

Remove browser `crypto.randomUUID()` idempotency. Keep visible confirmation behavior unchanged.

- [ ] **Step 5: Run full sandbox regression**

```bash
npm test -- tests/unit/sandbox-runtime-adapter.test.ts tests/unit/sandbox-orchestrator.test.ts tests/unit/sandbox-actions.test.ts tests/unit/sandbox-production.test.ts tests/contract/sandbox-citizen-runtime-parity.test.ts tests/components/sandbox-console.test.tsx
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add lib/sandbox/runtime-adapter.ts lib/sandbox/orchestrator.ts lib/sandbox/production.ts lib/sandbox/types.ts app/'(management)'/workspace/'[institutionSlug]'/sandbox/actions.ts components/sandbox/sandbox-console.tsx tests/unit/sandbox-runtime-adapter.test.ts tests/unit/sandbox-orchestrator.test.ts tests/unit/sandbox-actions.test.ts tests/contract/sandbox-citizen-runtime-parity.test.ts tests/components/sandbox-console.test.tsx
git commit -m "refactor: run admin sandbox through shared runtime"
```

### Task 6: Bind capability-scoped citizen runtime service

**Execution boundary:** Mulai setelah Plan 01 `RuntimeStore` tersedia dan Plan 02 generic MCP outcome Task 6 selesai.

**Files:**
- Create: `lib/citizen-runtime/contracts.ts`
- Create: `lib/citizen-runtime/service.ts`
- Create: `lib/citizen-runtime/production.ts`
- Create: `lib/citizen-runtime/session-cookie.ts`
- Create: `lib/citizen-runtime/rate-limit.ts`
- Create: `tests/unit/citizen-runtime-service.test.ts`
- Create: `tests/unit/citizen-runtime-session.test.ts`

**Interfaces:**

```ts
export function createCitizenRuntimeService(dependencies: CitizenRuntimeDependencies): {
  createSession(input: { network: NetworkFingerprintInput }): Promise<{ cookie: SessionCookie; view: CitizenTurnResult }>;
  dispatch(input: { capability: string; network: NetworkFingerprintInput; envelope: CitizenCommandEnvelope }): Promise<CitizenTurnResult>;
  searchPublicCases(input: { capability: string; network: NetworkFingerprintInput; query: PublicCaseSearchInput }): Promise<PublicCasePage>;
  openPublicCase(input: { capability: string; network: NetworkFingerprintInput; selectionHandle: string }): Promise<{ platformReference: string; href: string }>;
  getPublicCase(input: { capability?: string; network: NetworkFingerprintInput; platformReference: string }): Promise<PublicCaseView>;
  createUploadIntent(input: { capability: string; network: NetworkFingerprintInput; request: PublicUploadIntentRequest }): Promise<PublicUploadIntentView>;
  resolvePublicDocument(input: { capability?: string; network: NetworkFingerprintInput; platformReference: string; documentReference: string }): Promise<PublicDocumentResolution>;
};
```

`production.ts`:

- verifies capability cookie and expiry;
- loads active version server-side;
- ignores/rejects browser agent/version/target scope;
- binds retrieval by stored tenant/agent/skill/source IDs;
- calls mapped tools through existing MCP service;
- stores encrypted state/messages and sanitized runtime events;
- applies rate limit before model/adapter call.
- resolves public case search only from the active agent/version already bound to the capability after Concierge routing; search input cannot select an institution, agent, version, tool, or adapter;
- signs a five-minute `selectionHandle` containing only opaque routing/case references after adapter projection, validates it on `openPublicCase`, then creates a minimal `case_reference` and returns an opaque platform URL;
- permits sessionless `getPublicCase` only when the stored case reference access mode is `public`; every other access mode applies its configured case token/identity/auth/handoff policy; and
- rechecks public document visibility through the adapter on every resolution.

- [ ] **Step 1: Tulis service RED tests**

Cover secure cookie attributes, no capability in JSON, invalid/expired capability 401 semantic, stale revision 409 semantic, limit 429 with retry-after, no client target fields, active snapshot only, cross-tenant retrieval/tool denial, search denied before a routed active agent exists, active-session search binding, NIK lookup passed directly to the adapter without message/state/event persistence, selection-handle contents excluding lookup values, selection-handle tamper/expiry, public case open/reference, sessionless public detail, non-public detail denial, document visibility recheck, safe projection, and runtime event on policy denial.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/citizen-runtime-service.test.ts tests/unit/citizen-runtime-session.test.ts
```

- [ ] **Step 3: Implement citizen binding**

Cookie name is opaque and scoped `Path=/`, `HttpOnly`, `SameSite=Lax`, `Secure` outside explicit local development. Session creation rate limit uses fingerprint without capability; later calls combine daily fingerprint and capability hash.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/citizen-runtime-service.test.ts tests/unit/citizen-runtime-session.test.ts tests/unit/runtime-orchestrator.test.ts
npm run typecheck
npm run lint
```

- [ ] **Step 5: Commit**

```bash
git add lib/citizen-runtime/contracts.ts lib/citizen-runtime/service.ts lib/citizen-runtime/production.ts lib/citizen-runtime/session-cookie.ts lib/citizen-runtime/rate-limit.ts tests/unit/citizen-runtime-service.test.ts tests/unit/citizen-runtime-session.test.ts
git commit -m "feat: bind anonymous citizen runtime securely"
```

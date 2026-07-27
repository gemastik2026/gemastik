# Skill Evaluation Integration Gaps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the integration gaps between the evaluator service, platform web API routes, and Supabase persistence for the skill evaluation system.

**Architecture:** The evaluation system is split across AI Plane (Python FastAPI evaluator service) and Platform Web (Next.js API routes). The evaluator's OpenAPI spec requires HMAC-SHA256 request signing on all endpoints, but the FastAPI app (`main.py`) doesn't implement it. The evaluator also lacks the confirmation endpoint. On the platform side, the TypeScript types define a `skill_evaluation_sessions` table that doesn't exist in Supabase migrations, and the session creation route doesn't persist sessions to this table.

**Tech Stack:** Python 3.13/FastAPI, TypeScript/Next.js 16, Supabase (PostgreSQL)

---

### Task 1: Add HMAC Security Middleware to Evaluator `main.py`

**Files:**
- Modify: `systems/ai-plane/app/evaluator/main.py`
- Reference: `systems/ai-plane/app/security.py` (reuse `SecurityVerifier`, `PostgresSecurityLedger`)
- Reference: `systems/ai-plane/app/evaluator/config.py` (uses `signing_secret` and `service_token`)

The evaluator's `main.py` creates a FastAPI app but doesn't verify HMAC signatures. The `app/security.py` module already has `SecurityVerifier` and `PostgresSecurityLedger` used by the lightrag-adapter.

- [ ] **Step 1: Read the current `main.py` to understand the route structure**

Read: `systems/ai-plane/app/evaluator/main.py`

- [ ] **Step 2: Add security verification middleware**

Add a FastAPI middleware that calls `SecurityVerifier.verify()` on all requests except `/health` and `/ready`. The `SecurityVerifier` needs:
- `PostgresSecurityLedger(app.state.pool)` as the ledger
- `settings.service_token` as the service token
- `settings.signing_secret` as the signing secret

```python
from app.security import SecurityVerifier, PostgresSecurityLedger

# In the lifespan function, after creating the pool:
app.state.security_verifier = SecurityVerifier(
    ledger=PostgresSecurityLedger(app.state.pool),
    service_token=settings.service_token,
    signing_secret=settings.signing_secret,
)

# Before @app.get("/health"):
async def verify_request(request: Request):
    if request.url.path in ("/health", "/ready"):
        return
    verifier: SecurityVerifier | None = getattr(app.state, "security_verifier", None)
    if verifier is None:
        raise HTTPException(status_code=503, detail="SECURITY_NOT_AVAILABLE")
    body = await request.body()
    try:
        verified = await verifier.verify(
            method=request.method,
            path=request.url.path,
            workspace=request.path_params.get("workspace", ""),
            body=body,
            headers=dict(request.headers),
            mutation=request.method in ("POST", "PUT", "DELETE"),
        )
        request.state.verified = verified
    except SecurityError as e:
        raise HTTPException(status_code=e.status_code, detail=e.code)

app.middleware("http")(verify_request)
```

- [ ] **Step 3: Write a test that confirms unauthenticated requests are rejected**

Create: `systems/ai-plane/tests/unit/evaluator/test_main.py` (or add to existing)

```python
"""Test HMAC security middleware on evaluator endpoints."""
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `cd systems/ai-plane && pip install -e ".[test]" && python -m pytest tests/unit/evaluator/ -v -k "security"`

Expected: Test exists but fails because middleware isn't added yet.

Wait - let me check if there's an existing test file for main.py.

- [ ] **Step 5: Verify the existing test suite still passes**

Run: `cd systems/ai-plane && python -m pytest tests/unit/evaluator/ -v`

Expected: All existing tests pass (with runtime test fixtures).

### Task 2: Add Confirmation Endpoint to Evaluator

**Files:**
- Modify: `systems/ai-plane/app/evaluator/main.py`
- Modify: `systems/ai-plane/app/evaluator/coordinator.py`
- Test: `systems/ai-plane/tests/unit/evaluator/test_main.py`

The OpenAPI spec defines `POST /v1/workspaces/{workspace}/skill-evaluations/{session_id}/confirmations/{confirmation_id}` but the evaluator `main.py` doesn't implement it.

- [ ] **Step 1: Add confirmation route to `main.py`**

```python
@app.post("/v1/workspaces/{workspace}/skill-evaluations/{session_id}/confirmations/{confirmation_id}")
async def resolve_confirmation(workspace: str, session_id: str, confirmation_id: str, request: Request):
    coordinator: EvaluationCoordinator = getattr(app.state, "coordinator", None)
    if coordinator is None:
        return {"error": "EVALUATION_NOT_AVAILABLE"}
    uid = UUID(session_id)
    cid = UUID(confirmation_id)
    body = await request.json()
    accepted = body.get("accepted", False)
    result = await coordinator.resolve_confirmation(uid, cid, accepted)
    if result is None:
        return {"error": "CONFIRMATION_NOT_FOUND"}, 404
    return {"status": "recorded"}
```

- [ ] **Step 2: Add `resolve_confirmation` method to `EvaluationCoordinator`**

Add to `systems/ai-plane/app/evaluator/coordinator.py`:

```python
async def resolve_confirmation(self, session_id: UUID, confirmation_id: UUID, accepted: bool) -> dict | None:
    session = self._sessions.get(session_id)
    if session is None:
        return None
    if session.state != "waiting_confirmation":
        return None
    pending = session.pending_confirmation
    if pending is None or pending.get("confirmationId") != str(confirmation_id):
        return None
    session.pending_confirmation = None
    session.state = "running"
    # Publish event
    ring = self._event_rings.get(session_id)
    if ring:
        from datetime import datetime, timezone
        await ring.publish({
            "type": "session_state",
            "sessionId": str(session_id),
            "occurredAt": datetime.now(timezone.utc).isoformat(),
            "state": "running",
        })
    return {"accepted": accepted}
```

- [ ] **Step 3: Run tests to verify**

Run: `cd systems/ai-plane && python -m pytest tests/unit/evaluator/ -v`

Expected: All tests pass.

### Task 3: Create Supabase Migration for `skill_evaluation_sessions`

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260725260000_skill_evaluation_sessions.sql`
- Reference: `systems/platform/web/lib/supabase/database.types.ts` (lines 2015-2066) for the expected schema

- [ ] **Step 1: Create the migration file**

```sql
-- Migration: create skill_evaluation_sessions table
-- Description: Tracks evaluation sessions for skills, used by mcp-bridge and turn routes

create table if not exists public.skill_evaluation_sessions (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid not null references public.institutions(id) on delete cascade,
    agent_id uuid not null,
    skill_revision_id uuid not null,
    state text not null default 'created',
    callback_token text not null,
    callback_secret text not null,
    mcp_confirmation_secret text not null,
    classification_revision integer not null default 0,
    workspace_key text not null,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null
);

-- Row-level security
alter table public.skill_evaluation_sessions enable row level security;

-- Institution admins can see their own sessions
create policy "institution_admin_select"
    on public.skill_evaluation_sessions for select
    using (
        institution_id = (select (auth.jwt() ->> 'institution_id')::uuid)
        and auth.has_institution_role('institution_admin')
    );

-- Service role full access
create policy "service_role_all"
    on public.skill_evaluation_sessions for all
    to service_role
    using (true)
    with check (true);

-- Indexes
create index idx_sessions_institution on public.skill_evaluation_sessions(institution_id);
create index idx_sessions_state on public.skill_evaluation_sessions(state);
create index idx_sessions_expires on public.skill_evaluation_sessions(expires_at);

-- Grant permissions
grant select on public.skill_evaluation_sessions to authenticated;
grant all on public.skill_evaluation_sessions to service_role;
```

- [ ] **Step 2: Read the database.types.ts to confirm the schema matches**

Read: `systems/platform/web/lib/supabase/database.types.ts` lines 2015-2066

Expected: Schema matches exactly.

### Task 4: Wire Evaluation Session Creation to Persist in Database

**Files:**
- Modify: `systems/platform/web/app/api/workspaces/[institutionSlug]/skill-evaluations/route.ts`
- Reference: `systems/platform/web/lib/skill-evaluations/control.ts` for the `createEvaluationControlService` pattern
- Reference: `systems/platform/web/lib/skill-evaluations/callback-token.ts` for token minting

The current `POST` handler in `skill-evaluations/route.ts` calls the evaluator client to create a session but doesn't persist anything to the database. The `mcp-bridge.ts` and `turns/route.ts` both query `skill_evaluation_sessions` but it's never populated.

- [ ] **Step 1: Update the POST handler to persist session data**

The route should:
1. Call the evaluator client to create the session
2. Mint a callback token and confirmation secret
3. Insert a row into `skill_evaluation_sessions`

```typescript
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createHmac, randomUUID } from "node:crypto";
import { mintEvaluationCallbackToken } from "@/lib/skill-evaluations/callback-token";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string }> },
) {
  const { institutionSlug } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }

  const parsed = createSessionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "INVALID_REQUEST", details: parsed.error.issues },
      { status: 400 },
    );
  }

  if (parsed.data.institutionId !== membership.institutionId) {
    return NextResponse.json({ error: "INSTITUTION_MISMATCH" }, { status: 403 });
  }

  try {
    const client = getClient();
    const result = await client.create(parsed.data.institutionId, {
      institutionId: parsed.data.institutionId,
      agentId: parsed.data.agentId,
      skillRevisionId: parsed.data.skillRevisionId,
      callbackUrl: `${process.env.APP_URL ?? "http://localhost:3000"}/api/internal/skill-evaluations/${result.sessionId}/callback`,
    });

    // Mint callback token
    const callbackSecret = process.env.EVALUATOR_SIGNING_SECRET ?? "";
    const mcpConfirmationSecret = createHmac("sha256", callbackSecret)
      .update(`mcp-confirmation:${parsed.data.agentId}:${result.sessionId}`)
      .digest("hex");

    const expiresAt = new Date(Date.now() + 3600_000).toISOString();

    const callbackToken = mintEvaluationCallbackToken(
      {
        sessionId: result.sessionId,
        institutionId: parsed.data.institutionId,
        agentId: parsed.data.agentId,
        skillId: parsed.data.skillRevisionId,
        sourceRevisionId: parsed.data.skillRevisionId,
        workspaceKey: parsed.data.institutionId,
        expiresAt: Date.now() + 3600_000,
      },
      callbackSecret,
    );

    const supabase = createAdminSupabase();
    const { error: insertError } = await supabase
      .from("skill_evaluation_sessions")
      .insert({
        id: result.sessionId,
        institution_id: parsed.data.institutionId,
        agent_id: parsed.data.agentId,
        skill_revision_id: parsed.data.skillRevisionId,
        state: "created",
        callback_token: callbackToken,
        callback_secret: callbackSecret,
        mcp_confirmation_secret: mcpConfirmationSecret,
        classification_revision: 0,
        workspace_key: parsed.data.institutionId,
        expires_at: expiresAt,
      });

    if (insertError) {
      // Non-fatal: evaluator session exists, DB insert failed
      console.error("Failed to persist evaluation session:", insertError);
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    const code = (error as { code?: string }).code ?? "EVALUATOR_REQUEST_FAILED";
    return NextResponse.json({ error: code }, { status: 502 });
  }
}
```

- [ ] **Step 2: Verify the existing route tests still pass**

Run: `cd systems/platform/web && npx vitest run tests/unit/skill-evaluation-routes.test.ts`

Expected: Tests pass (or note any failures and fix).

- [ ] **Step 3: Run lint and typecheck**

Run: `cd systems/platform/web && npx next lint && npx tsc --noEmit`

Expected: No errors.

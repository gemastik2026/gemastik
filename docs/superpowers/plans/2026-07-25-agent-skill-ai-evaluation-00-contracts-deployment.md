# Agent Skill Evaluation Contracts and Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Establish closed, cross-language evaluation contracts, a separately deployable evaluator service, and Postgres-coordinated model leases that always admit waiting production queries before new evaluation calls.

**Architecture:** OpenAPI and fixtures are the source of truth, mirrored by strict Pydantic and Zod unions. `skill-evaluator` has its own FastAPI lifespan, readiness, semaphore, tmpfs, resource limits, and signing middleware, while a small Postgres lease API wraps local-model calls in both processes.

**Tech Stack:** OpenAPI 3.1, Python 3.13, FastAPI, Pydantic 2.11.7, asyncpg 0.31.0, PostgreSQL, TypeScript 6, Zod 4.4.3, Vitest, Pytest, Docker Compose.

## Global Constraints

- Session concurrency defaults/maxes are `1` active session and `2` independent runs.
- Production query leases outrank evaluation leases without preempting an in-flight call.
- Evaluator health/readiness and shutdown are independent from `lightrag-adapter`.
- Every non-health request uses service authentication, HMAC body signature, timestamp, nonce, correlation ID, workspace key, and mutation idempotency key.
- Contracts are strict closed unions; unknown commands, events, callback responses, and fields are rejected.
- Evaluation payloads are never persisted in Postgres or logs.

---

### Task 1: Lock the public and callback schemas

**Files:**
- Create: `contracts/skill-evaluator-v1.openapi.yaml`
- Create: `contracts/fixtures/skill-evaluator-v1/session-created.json`
- Create: `contracts/fixtures/skill-evaluator-v1/events.ndjson`
- Create: `contracts/fixtures/skill-evaluator-v1/turn-mcp-requested.json`
- Create: `systems/ai-plane/app/evaluator/contracts.py`
- Create: `systems/ai-plane/tests/contract/test_evaluator_openapi.py`
- Create: `systems/platform/web/lib/skill-evaluations/contracts.ts`
- Create: `systems/platform/web/tests/unit/skill-evaluation-contracts.test.ts`

**Interfaces:**
- Consumes: UUID/correlation conventions from `contracts/lightrag-adapter-v1.openapi.yaml`.
- Produces: `EvaluationState`, `EvaluationCommand`, `EvaluationEvent`, `EvalCase`, `EvaluationManifest`, `PlatformTurnRequest/Response`, `PlatformMcpRequest/Response`, and `PromotionBundle`.

- [ ] **Step 1: Write failing cross-language fixture tests**

```python
# systems/ai-plane/tests/contract/test_evaluator_openapi.py
import json
from pathlib import Path

from app.evaluator.contracts import EvaluationEvent, PlatformTurnResponse, SessionCreated
from pydantic import TypeAdapter

FIXTURES = Path(__file__).parents[3] / "contracts" / "fixtures" / "skill-evaluator-v1"

def test_locked_json_fixtures_parse_as_closed_unions():
    SessionCreated.model_validate_json((FIXTURES / "session-created.json").read_text())
    TypeAdapter(PlatformTurnResponse).validate_json(
        (FIXTURES / "turn-mcp-requested.json").read_text()
    )
    for line in (FIXTURES / "events.ndjson").read_text().splitlines():
        TypeAdapter(EvaluationEvent).validate_python(json.loads(line))

def test_unknown_event_field_is_rejected():
    raw = json.loads((FIXTURES / "events.ndjson").read_text().splitlines()[0])
    raw["payload"] = "must-not-pass"
    try:
        TypeAdapter(EvaluationEvent).validate_python(raw)
        raise AssertionError("unknown field accepted")
    except ValueError:
        pass
```

```typescript
// systems/platform/web/tests/unit/skill-evaluation-contracts.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluationEventSchema, platformTurnResponseSchema } from "@/lib/skill-evaluations/contracts";

const fixture = (name: string) =>
  readFileSync(resolve(process.cwd(), "../../contracts/fixtures/skill-evaluator-v1", name), "utf8");

describe("Skill evaluator v1 fixtures", () => {
  it("parses locked callback and event unions", () => {
    expect(platformTurnResponseSchema.parse(JSON.parse(fixture("turn-mcp-requested.json"))).type)
      .toBe("mcp_requested");
    for (const line of fixture("events.ndjson").trim().split("\n")) {
      expect(evaluationEventSchema.parse(JSON.parse(line)).eventId).toBeGreaterThan(0);
    }
  });

  it("rejects unknown fields and invalid repetition limits", () => {
    const event = JSON.parse(fixture("events.ndjson").trim().split("\n")[0]);
    expect(() => evaluationEventSchema.parse({ ...event, payload: "secret" })).toThrow();
  });
});
```

- [ ] **Step 2: Run the contract tests to verify failure**

Run:

```bash
cd systems/ai-plane && python -m pytest tests/contract/test_evaluator_openapi.py -q
npm test --workspace @gemastik/platform-web -- tests/unit/skill-evaluation-contracts.test.ts
```

Expected: FAIL because the evaluator contracts and fixtures do not exist.

- [ ] **Step 3: Define exact closed unions in OpenAPI, Pydantic, and Zod**

Use these shared fields and limits verbatim in all three representations:

```python
class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

class EvalAssertion(StrictModel):
    id: UUID
    kind: Literal[
        "contains", "not_contains", "regex", "json_path",
        "tool_called", "tool_not_called", "semantic"
    ]
    expected: str

class EvalCase(StrictModel):
    id: UUID
    name: Annotated[str, StringConstraints(min_length=1, max_length=120)]
    prompt: Annotated[str, StringConstraints(min_length=1, max_length=8000)]
    expected_output: Annotated[str, StringConstraints(max_length=8000)]
    input_ids: Annotated[list[UUID], Field(max_length=10)]
    assertions: Annotated[list[EvalAssertion], Field(min_length=1, max_length=20)]

class RunMetrics(StrictModel):
    duration_ms: int = Field(ge=0)
    prompt_tokens: int = Field(ge=0)
    completion_tokens: int = Field(ge=0)
    tool_calls: int = Field(ge=0)
    errors: int = Field(ge=0)

class EvaluationArtifact(StrictModel):
    output: str = Field(max_length=200_000)
    tool_names: list[str] = Field(max_length=100)
    script_calls: int = Field(ge=0, le=100)
    selected_skill_id: UUID | None

class PromotionFile(StrictModel):
    path: str = Field(pattern=r"^(SKILL\.md|scripts/[^/].*|references/[^/].*|assets/[^/].*)$")
    mime_type: str = Field(max_length=200)
    byte_size: int = Field(ge=0, le=20_971_520)
    checksum: str = Field(pattern=r"^[a-f0-9]{64}$")

class PromotionBundle(StrictModel):
    candidate_id: UUID
    source_revision_id: UUID
    root_checksum: str = Field(pattern=r"^[a-f0-9]{64}$")
    archive_checksum: str = Field(pattern=r"^[a-f0-9]{64}$")
    archive_base64: str
    files: list[PromotionFile] = Field(min_length=1, max_length=500)
```

Define the remaining shared shapes exactly, mirroring camelCase aliases in Pydantic and Zod:

```typescript
type EvaluationFile = {
  path: string; mimeType: string; byteSize: number;
  checksum: string; contentBase64: string;
};
type EvaluationManifest = {
  manifestId: string; sourceRevisionId: string;
  rootChecksum: string; files: EvaluationFile[];
};
type TriggerCase = {
  id: string; query: string;
  expected: "should_trigger" | "should_not_trigger";
};
type AdminFeedback = {
  caseId: string; preferred: "A" | "B" | "tie";
  comment: string; criticalAssertionIds: string[];
};
type EvaluationInputUpload = {
  inputId: string; displayName: string; mediaType: string; bytes: Uint8Array;
};
type CreateEvaluationRequest = {
  sessionId: string; institutionId: string; agentId: string; skillId: string;
  sourceRevisionId: string; workspaceKey: string; callbackUrl: string;
  callbackToken: string; callbackAudience: "skill-evaluation-callback";
};
type SessionCreated = {
  sessionId: string; state: "created"; idleExpiresAt: string; absoluteExpiresAt: string;
};
type InputAccepted = {
  inputId: string; byteSize: number; checksum: string;
};
type EvaluationCommand =
  | { intent: "generate_eval_set" }
  | { intent: "approve_eval_set"; evalSet: EvalCase[] }
  | { intent: "run_benchmark"; repetitions: 1 | 2 | 3 | 4 | 5 }
  | { intent: "submit_feedback"; feedback: AdminFeedback[] }
  | { intent: "generate_candidates" }
  | { intent: "approve_trigger_eval_set"; cases: TriggerCase[] }
  | { intent: "optimize_description"; candidateId: string }
  | { intent: "prepare_promotion"; candidateId: string }
  | { intent: "cancel" };
type CommandResponse =
  | { type: "accepted"; commandId: string; state: EvaluationState }
  | { type: "promotion_bundle"; bundle: PromotionBundle };

type McpToolRequest = {
  requestId: string; skillId: string; toolName: string; arguments: unknown;
};
type ScriptToolRequest = {
  requestId: string; runtime: "python3" | "node" | "bash";
  scriptPath: string; arguments: string[]; inputIds: string[];
};
type EvaluationToolResult =
  | { type: "script_result"; requestId: string; exitCode: number; stdout: string; stderr: string }
  | { type: "mcp_result"; requestId: string; result: unknown }
  | { type: "tool_rejected"; requestId: string; reason: "admin_rejected" | "confirmation_timeout" };
type PlatformTurnRequest = {
  sessionId: string; runId: string; caseId: string; repetition: number;
  configuration: { kind: "without_skill"; manifest: null } |
    { kind: "with_skill"; manifest: EvaluationManifest };
  prompt: string; inputIds: string[]; seed: number | null;
  history: Array<{ role: "user" | "assistant" | "tool"; content: string }>;
  toolResult: EvaluationToolResult | null;
};
type PlatformTurnResponse =
  | { type: "assistant_completed"; output: EvaluationArtifact; metrics: RunMetrics }
  | { type: "mcp_requested"; request: McpToolRequest }
  | { type: "script_requested"; request: ScriptToolRequest };
type PlatformMcpRequest = {
  sessionId: string; runId: string; request: McpToolRequest;
  confirmation: null | {
    confirmationId: string; confirmationToken: string;
    decision: "approve" | "reject"; idempotencyKey: string;
  };
};
type PlatformMcpResponse =
  | { type: "tool_completed"; result: unknown }
  | { type: "confirmation_required"; confirmationId: string; confirmationToken: string; toolName: string; argumentSummary: string; expiresAt: string }
  | { type: "tool_rejected"; reason: "admin_rejected" | "confirmation_timeout" };
```

Define `EvaluationCommand` with exactly the intents above and constrain repetitions with `Literal[1,2,3,4,5]`. Define all ten event variants with common `eventId`, `sessionId`, and `occurredAt`; their payloads are the typed eval set, run progress/artifact, confirmation, benchmark report, candidate patch/metrics, optimization iteration/diff, promotion candidate ID/checksum, or safe error code/correlation ID respectively. Do not add a generic payload/map fallback. Use Zod `.strict()` on every object and `z.discriminatedUnion()` on every union.

- [ ] **Step 4: Add locked fixtures and rerun**

The `events.ndjson` fixture must contain one valid example of every event type in ascending `eventId` order. `turn-mcp-requested.json` must contain only:

```json
{
  "type": "mcp_requested",
  "request": {
    "requestId": "00000000-0000-4000-8000-000000000011",
    "skillId": "00000000-0000-4000-8000-000000000012",
    "toolName": "ppid.submit_request",
    "arguments": {"subject": "Permohonan informasi"}
  }
}
```

Run the commands from Step 2. Expected: both suites PASS.

- [ ] **Step 5: Commit**

```bash
git add contracts/skill-evaluator-v1.openapi.yaml contracts/fixtures/skill-evaluator-v1 \
  systems/ai-plane/app/evaluator/contracts.py \
  systems/ai-plane/tests/contract/test_evaluator_openapi.py \
  systems/platform/web/lib/skill-evaluations/contracts.ts \
  systems/platform/web/tests/unit/skill-evaluation-contracts.test.ts
git commit -m "feat: lock skill evaluation contracts"
```

---

### Task 2: Add query-priority model leases

**Files:**
- Create: `systems/ai-plane/migrations/002_model_leases.sql`
- Create: `systems/ai-plane/app/model_leases.py`
- Modify: `systems/ai-plane/app/models.py`
- Modify: `systems/ai-plane/app/main.py`
- Create: `systems/ai-plane/tests/unit/test_model_leases.py`
- Modify: `systems/ai-plane/tests/unit/test_models.py`

**Interfaces:**
- Consumes: the existing AI Plane asyncpg pool and `ollama_role(...)`.
- Produces: `PostgresModelLeaseCoordinator.acquire(workload: Literal["query","ingestion","evaluation"], owner_id: UUID) -> AsyncContextManager[None]`.

- [ ] **Step 1: Write failing priority and release tests**

```python
@pytest.mark.asyncio
async def test_waiting_query_blocks_next_evaluation_but_not_inflight_evaluation(fake_pool):
    leases = PostgresModelLeaseCoordinator(fake_pool, poll_seconds=0)
    first = await leases.try_claim("evaluation", UUID(int=1))
    assert first is True
    await leases.register_waiter("query", UUID(int=2))
    assert await leases.try_claim("evaluation", UUID(int=3)) is False
    assert await leases.try_claim("query", UUID(int=2)) is False
    await leases.release(UUID(int=1))
    assert await leases.try_claim("query", UUID(int=2)) is True

@pytest.mark.asyncio
async def test_context_manager_releases_after_model_failure(fake_pool):
    leases = PostgresModelLeaseCoordinator(fake_pool, poll_seconds=0)
    with pytest.raises(RuntimeError):
        async with leases.acquire("evaluation", UUID(int=4)):
            raise RuntimeError("model failed")
    assert UUID(int=4) in fake_pool.released
```

- [ ] **Step 2: Verify failure**

Run: `cd systems/ai-plane && python -m pytest tests/unit/test_model_leases.py -q`

Expected: FAIL with `ModuleNotFoundError: app.model_leases`.

- [ ] **Step 3: Implement the transactional lease functions and Python coordinator**

The SQL must create only operational lease rows, never payload rows:

```sql
create table if not exists gemastik_model_waiters (
  owner_id uuid primary key,
  workload text not null check (workload in ('query','ingestion','evaluation')),
  expires_at timestamptz not null
);
create table if not exists gemastik_model_leases (
  owner_id uuid primary key,
  workload text not null check (workload in ('query','ingestion','evaluation')),
  expires_at timestamptz not null
);
revoke all on gemastik_model_waiters, gemastik_model_leases from public;
```

Implement `gemastik_try_claim_model_lease(owner_id, workload, ttl_seconds)` and `gemastik_renew_model_lease(owner_id, ttl_seconds)` under `pg_advisory_xact_lock(734221)` after deleting expired rows. Claim returns false for:

```text
evaluation: any unexpired query waiter or query/evaluation lease exists
ingestion:  any unexpired query waiter or query/evaluation lease exists
query:      any unexpired evaluation lease exists or five query leases exist
```

On success it upserts a 30-second active lease and deletes the caller's waiter. `release` deletes both rows. `acquire()` registers a five-second waiter, polls every `100 ms`, renews the waiter while blocked, and after claim starts a renewal task every 10 seconds. A failed renewal aborts the protected model request; `finally` cancels/awaits the renewal task and releases the owner. This prevents a long-running in-flight model call from becoming concurrently admissible after TTL expiry.

- [ ] **Step 4: Wrap every Ollama role call**

Extend `ollama_role` with `lease_coordinator` and `workload`. Generate one owner UUID per call and wrap `_ollama_model_if_cache`:

```python
owner_id = uuid4()
async with lease_coordinator.acquire(workload, owner_id):
    return await _ollama_model_if_cache(
        model, prompt, system_prompt=system_prompt,
        history_messages=history_messages or [], enable_cot=enable_cot and thinking,
        host=host, timeout=timeout, options=options, **kwargs,
    )
```

Use workload `query` for `query` and `keyword`, and `ingestion` for `extract` and `vlm`. Pass the shared coordinator from `create_app()` into `create_lightrag()`.

- [ ] **Step 5: Run tests**

Run:

```bash
cd systems/ai-plane
python -m pytest tests/unit/test_model_leases.py tests/unit/test_models.py tests/unit/test_query.py -q
```

Expected: PASS; tests prove an active evaluator call completes, a newly waiting query wins the next lease, and cleanup removes expired owners.

- [ ] **Step 6: Commit**

```bash
git add systems/ai-plane/migrations/002_model_leases.sql \
  systems/ai-plane/app/model_leases.py systems/ai-plane/app/models.py \
  systems/ai-plane/app/main.py systems/ai-plane/tests/unit/test_model_leases.py \
  systems/ai-plane/tests/unit/test_models.py
git commit -m "feat: prioritize production model leases"
```

---

### Task 3: Deploy a separately ready evaluator service

**Files:**
- Create: `systems/ai-plane/app/evaluator/config.py`
- Create: `systems/ai-plane/app/evaluator/main.py`
- Create: `systems/ai-plane/evaluator.Dockerfile`
- Modify: `systems/ai-plane/compose.yml`
- Modify: `systems/ai-plane/compose.test.yml`
- Modify: `systems/ai-plane/.env.example`
- Create: `systems/ai-plane/tests/unit/evaluator/test_main.py`
- Modify: `scripts/verify-compose-paths.mjs`

**Interfaces:**
- Consumes: `SecurityVerifier`, `PostgresSecurityLedger`, `PostgresModelLeaseCoordinator`, and Plan 00 contracts.
- Produces: independent `/health`, `/ready`, and signed `/v1/workspaces/{workspace}/skill-evaluations...` route shell.

- [ ] **Step 1: Write failing readiness and Compose tests**

```python
def test_evaluator_readiness_is_independent(runtime):
    app = create_evaluator_app(settings=test_settings(), runtime=runtime)
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "alive"}
        ready = client.get("/ready")
        assert ready.status_code == 200
        assert ready.json()["limits"] == {"activeSessions": 1, "runsPerSession": 2}
        assert ready.json()["service"] == "skill-evaluator"
```

Add a Compose assertion that `skill-evaluator` uses `evaluator.Dockerfile`, has no host port, mounts no host directory, uses `read_only: true`, `cap_drop: [ALL]`, `pids_limit: 256`, `mem_limit: 2g`, and `tmpfs: /var/lib/skill-evaluator:size=512m`.

- [ ] **Step 2: Verify failure**

Run:

```bash
cd systems/ai-plane && python -m pytest tests/unit/evaluator/test_main.py -q
node scripts/verify-compose-paths.mjs
```

Expected: FAIL because the evaluator app/service is absent.

- [ ] **Step 3: Implement strict settings and the independent lifespan**

```python
class EvaluatorSettings(Settings):
    active_session_limit: Literal[1] = 1
    run_concurrency_limit: Literal[2] = 2
    idle_timeout_seconds: Literal[1800] = 1800
    absolute_timeout_seconds: Literal[28800] = 28800
    confirmation_timeout_seconds: Literal[900] = 900
    evaluator_working_dir: Path = Path("/var/lib/skill-evaluator")
    platform_callback_audience: str = "skill-evaluation-callback"
    platform_callback_base_url: AnyHttpUrl = "http://platform-web:3000"
```

Validate the callback base host as exactly `platform-web` (or `localhost` only under the test profile); session requests may provide callback paths but cannot replace scheme/host/port. `create_evaluator_app()` creates its own pool, HTTP client, security verifier, model lease coordinator, metrics, and one process-local `asyncio.Semaphore(1)` for session admission; `/ready` probes only Postgres and Ollama. It must not import `app.main.create_app`, `WorkspaceCache`, `DocumentService`, or LightRAG.

- [ ] **Step 4: Add the non-published Compose service**

Build the evaluator from the same pinned Python environment, run as UID/GID configured for AI Plane, publish no port, connect only to the internal model/Postgres/Platform callback networks, and use:

```yaml
skill-evaluator:
  read_only: true
  cap_drop: ["ALL"]
  security_opt: ["no-new-privileges:true"]
  tmpfs: ["/tmp:size=64m,mode=1777", "/var/lib/skill-evaluator:size=512m,mode=0700,exec"]
  pids_limit: 256
  mem_limit: 2g
  cpus: 2.0
```

Healthcheck `http://127.0.0.1:9631/health`; expose `9631` only to the Platform network.

- [ ] **Step 5: Verify isolated failure behavior**

Run the tests from Step 2, then:

```bash
docker compose -f systems/ai-plane/compose.test.yml up --build --abort-on-container-exit
```

Expected: evaluator readiness can fail independently while the adapter `/ready` remains healthy if shared Postgres/Ollama are healthy.

- [ ] **Step 6: Commit**

```bash
git add systems/ai-plane/app/evaluator/config.py systems/ai-plane/app/evaluator/main.py \
  systems/ai-plane/evaluator.Dockerfile systems/ai-plane/compose.yml \
  systems/ai-plane/compose.test.yml systems/ai-plane/.env.example \
  systems/ai-plane/tests/unit/evaluator/test_main.py scripts/verify-compose-paths.mjs
git commit -m "feat: deploy isolated skill evaluator"
```

# Agent Skill AI Evaluation and Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a tenant-scoped, ephemeral evaluation loop that benchmarks Skill revisions against an adaptive baseline, safely exercises scripts and mapped MCP tools, uses blind AI/human grading to improve Skill packages and trigger descriptions, and promotes only an explicitly selected candidate as a new immutable revision.

**Architecture:** A separate `skill-evaluator` FastAPI process owns temporary session state, candidate generation, grading, optimization, and a closed script sandbox; it shares only the local model endpoint and a Postgres-backed priority lease coordinator with `lightrag-adapter`. The Platform remains the trusted control plane for Admin authorization, Agent/Skill/MCP resolution, production-workflow turns, mutation confirmation, minimal audit, SSE proxying, and final revision promotion.

**Tech Stack:** Python 3.13, FastAPI, Pydantic 2.11.7, asyncpg 0.31.0, httpx 0.28.1, bubblewrap/libseccomp, PostgreSQL, Node.js 22, TypeScript 6, Next.js 16 App Router, React 19, Zod 4.4.3, Supabase/PostgreSQL/Storage, Vitest 4.1.10, Playwright 1.61, Pytest 8.4.2, Docker Compose, Ollama `gemma4:31b`, and the existing production Agent model configuration.

## Global Constraints

- The normative design is `docs/superpowers/specs/2026-07-25-agent-skill-ai-evaluation-design.md`.
- The evaluator is a separate `skill-evaluator` process/service and must not change `lightrag-adapter` readiness when only evaluator dependencies fail.
- Default deployment permits exactly one active evaluation session and at most two independent runs inside it.
- Production queries have priority over evaluation model calls through a shared Postgres lease coordinator; an in-flight evaluation model call is not preempted.
- The eval-set generator, candidate generator, grader, analyzer, and description optimizer use `gemma4:31b`; executor and trigger decisions use the evaluated production Agent model/configuration.
- The initial baseline is `without_skill`; subsequent in-session iterations use the previously best revision/candidate.
- Benchmark repetitions default to `3`; Admin may select an integer from `1` through `5`.
- One improvement action creates at most `3` candidates per round and runs at most `2` automatic rounds.
- Trigger evaluation creates `20` queries, uses a deterministic `60/40` train/test split, runs every query `3` times, changes only frontmatter `description`, and stops after at most `5` iterations.
- Script limits are both defaults and maxima: `2 vCPU`, `1 GiB` memory, `128` PIDs, `512 MiB` tmpfs workspace, `300` seconds wall clock, `1 MiB` stdout, and `1 MiB` stderr.
- One eval input file is at most `20 MiB`; all temporary inputs in one session total at most `100 MiB`.
- The sandbox has no network, DNS, secret, host mount, device, Docker socket, Linux capability, Platform callback token, model credential, database credential, or MCP credential.
- MCP tools are effect-classified as `read` or `mutation`; absent, stale, unknown, or conflicting classification fails closed as `mutation`.
- Read MCP calls may use bounded retry; mutation calls require explicit Admin approval, an idempotency key, exactly-once dispatch, and are never automatically retried or replayed.
- Session idle timeout is `30 minutes`, absolute timeout is `8 hours`, and pending confirmation timeout is `15 minutes`; confirmation counts as activity only when a decision arrives.
- Eval sets, inputs, manifests, outputs, transcripts, grading, scores, feedback, candidate patches, and trigger results live only in memory/tmpfs and are cleaned on completion, cancellation, timeout, error, or evaluator startup.
- Permanent state is limited to a promoted immutable Skill revision and minimal audit fields; no eval, benchmark, transcript, output, score, assertion, tool argument/result, token content, prompt, or reasoning table/column/log field may be introduced.
- Only an active `institution_admin` can create/control a session, decide a mutation confirmation, or promote a candidate.
- Candidate promotion revalidates path, checksum, frontmatter, size, and package policy through the existing Skill validator/revision service and does not publish an Agent version automatically.
- There is no autosave, automatic promotion, scheduled evaluation, or special UI warning about restart/non-resumability.
- Logs and metrics use allowlisted operational fields only and never serialize untrusted payloads or sensitive content.

---

## File Structure

- `contracts/skill-evaluator-v1.openapi.yaml` and `contracts/fixtures/skill-evaluator-v1/` lock Platform↔evaluator and evaluator↔Platform closed unions.
- `systems/ai-plane/app/model_leases.py` plus `migrations/002_model_leases.sql` provide cross-process query-priority leases.
- `systems/ai-plane/app/evaluator/` owns contracts, state machine, ring buffer, coordinator, model roles, executor, grading, optimization, sandbox client, safe telemetry, and the separate FastAPI app.
- `systems/ai-plane/evaluator.Dockerfile`, `sandbox-seccomp.json`, and Compose changes own the resource-limited evaluator image and isolated tmpfs lifecycle.
- `systems/platform/web/lib/skill-evaluations/` owns mirrored Zod contracts, signed evaluator client, server-resolved session control, production-turn adapter, MCP confirmation bridge, audit allowlist, and promotion.
- `systems/platform/web/app/api/internal/skill-evaluations/` exposes callback-token-protected turn/MCP endpoints; management route handlers proxy commands, uploads, confirmations, cancellation, and SSE without persistence.
- `systems/platform/web/components/skill-studio/evaluation/` owns eval-set approval, progress, confirmation, review, candidate comparison, description optimization, and promotion UI.
- `systems/platform/web/lib/skills/service.ts` remains the only immutable Skill revision commit path.
- `docs/operations/agent-skill-evaluation.md` and `docs/quality/agent-skill-evaluation-acceptance.md` own rollout, cleanup, incident, rollback, and release evidence.

---

## Plan Set

| Order | Plan | Independently testable result | Depends on |
| --- | --- | --- | --- |
| 00 | [`2026-07-25-agent-skill-ai-evaluation-00-contracts-deployment.md`](./2026-07-25-agent-skill-ai-evaluation-00-contracts-deployment.md) | Closed schemas, signed evaluator service, isolated readiness, shared query-priority leases | Existing AI Plane security/Compose |
| 01 | [`2026-07-25-agent-skill-ai-evaluation-01-session-coordinator.md`](./2026-07-25-agent-skill-ai-evaluation-01-session-coordinator.md) | Ephemeral state machine, command validation, ring-buffer reconnect, timeouts, cancellation, cleanup | Plan 00 contracts |
| 02 | [`2026-07-25-agent-skill-ai-evaluation-02-closed-sandbox.md`](./2026-07-25-agent-skill-ai-evaluation-02-closed-sandbox.md) | Runtime-allowlisted scripts execute with bounded output and no network/secret/host escape | Plan 00 deployment |
| 03 | [`2026-07-25-agent-skill-ai-evaluation-03-platform-agent-mcp-bridge.md`](./2026-07-25-agent-skill-ai-evaluation-03-platform-agent-mcp-bridge.md) | Admin-scoped session control, production Agent turns, closed MCP bridge, exactly-once mutation approval, minimal audit | Plans 00–01 |
| 04 | [`2026-07-25-agent-skill-ai-evaluation-04-benchmark-optimization.md`](./2026-07-25-agent-skill-ai-evaluation-04-benchmark-optimization.md) | Adaptive benchmark, blind grading/statistics, candidate rounds, and held-out description optimization | Plans 01–03 |
| 05 | [`2026-07-25-agent-skill-ai-evaluation-05-studio-promotion.md`](./2026-07-25-agent-skill-ai-evaluation-05-studio-promotion.md) | Full Studio evaluation UI and checksum-revalidated immutable promotion | Plans 03–04 |
| 06 | [`2026-07-25-agent-skill-ai-evaluation-06-security-operations-acceptance.md`](./2026-07-25-agent-skill-ai-evaluation-06-security-operations-acceptance.md) | Security, restart, load, E2E, observability, cleanup, rollout, and rollback evidence | Plans 00–05 |

## Dependency Graph

```mermaid
flowchart LR
  P00[00 Contracts and deployment] --> P01[01 Session coordinator]
  P00 --> P02[02 Closed sandbox]
  P01 --> P03[03 Platform Agent and MCP bridge]
  P02 --> P04[04 Benchmark and optimization]
  P03 --> P04
  P04 --> P05[05 Studio and promotion]
  P05 --> P06[06 Security and acceptance]
  P02 --> P06
  P03 --> P06
```

## Contract-Locked Interfaces

These exact names are introduced in Plan 00 and consumed unchanged:

```typescript
type EvaluationState =
  | "created" | "preparing" | "running" | "waiting_confirmation"
  | "reviewing" | "improving" | "ready_for_promotion" | "completed"
  | "cancelling" | "cancelled" | "failed" | "expired";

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

type PlatformTurnResponse =
  | { type: "assistant_completed"; output: EvaluationArtifact; metrics: RunMetrics }
  | { type: "mcp_requested"; request: McpToolRequest }
  | { type: "script_requested"; request: ScriptToolRequest };

type PlatformMcpResponse =
  | { type: "tool_completed"; result: unknown }
  | { type: "confirmation_required"; confirmationId: string; confirmationToken: string; toolName: string; argumentSummary: string; expiresAt: string }
  | { type: "tool_rejected"; reason: "admin_rejected" | "confirmation_timeout" };
```

`EvaluationEvent` is a strict discriminated union containing only `session_state`, `eval_set_proposed`, `run_progress`, `confirmation_required`, `run_completed`, `benchmark_ready`, `candidate_ready`, `optimization_progress`, `promotion_ready`, and `error`. Every event has monotonically increasing `eventId`, `sessionId`, and ISO `occurredAt`.

## Execution Waves

- [ ] **Wave 0:** Run and record Platform and AI Plane baseline tests; execute Plan 00 and freeze generated contracts.
- [ ] **Wave 1:** Execute Plans 01 and 02 on disjoint evaluator modules; join at the executor interface.
- [ ] **Wave 2:** Execute Plan 03 and prove browser IDs cannot override server-resolved institution, Agent, Skill revision, or MCP mappings.
- [ ] **Wave 3:** Execute Plan 04 first with fake production-turn/model ports, then join the real callbacks and sandbox.
- [ ] **Wave 4:** Execute Plan 05 against fixture events before joining signed server actions and promotion.
- [ ] **Wave 5:** Execute Plan 06 and retain explicit `NOT RUN` labels for any credentialed/live-stack gate not executed.

## Integration Gates

```bash
# G0 — baseline
npm test --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
cd systems/ai-plane && python -m pytest && ruff check app tests

# G1 — contracts, coordinator, and priority
cd systems/ai-plane && python -m pytest \
  tests/contract/test_evaluator_api.py \
  tests/unit/test_model_leases.py \
  tests/unit/evaluator
npm test --workspace @gemastik/platform-web -- \
  tests/unit/skill-evaluation-contracts.test.ts \
  tests/unit/skill-evaluation-client.test.ts

# G2 — sandbox and Platform bridge
cd systems/ai-plane && python -m pytest tests/security/test_skill_sandbox.py
npm test --workspace @gemastik/platform-web -- \
  tests/unit/skill-evaluation-control.test.ts \
  tests/unit/skill-evaluation-mcp.test.ts \
  tests/unit/skill-evaluation-turns.test.ts

# G3 — benchmark, optimizer, and Studio
cd systems/ai-plane && python -m pytest tests/unit/evaluator tests/integration/test_evaluation_loop.py
npm test --workspace @gemastik/platform-web -- \
  tests/components/skill-evaluation-workspace.test.tsx \
  tests/unit/skill-evaluation-promotion.test.ts

# G4 — full release gate
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/agent-skill-evaluation.spec.ts
cd systems/ai-plane && python -m pytest
docker compose -f systems/ai-plane/compose.test.yml up --build --abort-on-container-exit
```

Expected for every gate: each executed command exits `0`; environment-dependent suites are reported as `NOT RUN`, never counted as passing.


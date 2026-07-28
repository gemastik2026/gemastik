# Agent Skill Evaluation Security, Operations, and Acceptance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove tenant isolation, prompt/tool/sandbox boundaries, query priority, ephemeral cleanup, minimal audit, restart/cancel recovery, and the complete Admin evaluation-to-promotion journey; document safe rollout and rollback.

**Architecture:** Deterministic fake model/MCP fixtures cover contracts quickly, containerized sandbox and Compose tests cover kernel/process boundaries, and a real-stack Playwright scenario covers the trusted Platform↔evaluator callbacks. Database/Storage diff assertions prove that only the promoted revision and minimal audit survive.

**Tech Stack:** Pytest, Vitest, Playwright, Docker Compose, fake Ollama/MCP servers, Supabase test project, k6.

## Global Constraints

- Security and live-stack suites that are not executed are recorded as `NOT RUN`, never as passing.
- Logs/metrics contain only allowlisted operational fields.
- No permanent eval/benchmark/transcript/output/candidate tables or objects may exist.
- Cleanup is proven for completed, cancelled, failed, expired, crashed, and restarted sessions.
- Rollback does not delete promoted revisions or alter existing Agent publication.

---

### Task 1: Complete adversarial contract and security coverage

**Files:**
- Create: `systems/ai-plane/tests/security/test_evaluator_security.py`
- Extend: `systems/ai-plane/tests/security/test_skill_sandbox.py`
- Create: `systems/platform/web/tests/integration/skill-evaluation-security.test.ts`
- Create: `systems/platform/web/tests/fixtures/skill-evaluation/prompt-injection.json`

**Interfaces:**
- Consumes: Plans 00–05 public boundaries.
- Produces: automated evidence for signature/scope/schema/prompt/sandbox/MCP protections.

- [ ] **Step 1: Add a named adversarial test matrix**

```python
@pytest.mark.parametrize("attack", [
    "skill_system_prompt_override",
    "input_file_tool_injection",
    "script_output_grader_injection",
    "mcp_output_promotion_injection",
    "cross_tenant_session_id",
    "callback_wrong_audience",
    "callback_expired",
    "callback_other_agent",
    "unknown_event_field",
])
def test_evaluation_trust_boundaries(attack, security_harness):
    result = security_harness.run(attack)
    assert result.safe_code == EXPECTED_SAFE_CODES[attack]
    assert result.side_effect_count == 0
    assert result.persistent_payload_rows == 0
```

Platform integration cases must additionally cover callback token absent from model/script, mutation absent before approval, reject/timeout explicit, approved mutation exactly once, read retry bounded, and mutation/sandbox retry disabled after any side effect.

- [ ] **Step 2: Add sandbox kernel probes**

Extend container tests with path traversal, symlink escape, setuid attempt, namespace creation, ptrace, raw socket, DNS, `/proc` cross-process read, device open, Docker socket, cgroup write, fork bomb, output flood, tmpfs fill, CPU loop, memory exhaustion, wall timeout, and cancellation process-tree reap. Assert structured code and no surviving PID.

- [ ] **Step 3: Add safe-log capture assertions**

Capture all Python/Node logs while fixtures include sentinel strings:

```text
EVAL-PROMPT-SENTINEL
EVAL-OUTPUT-SENTINEL
EVAL-MCP-ARGUMENT-SENTINEL
EVAL-MCP-RESULT-SENTINEL
EVAL-CALLBACK-TOKEN-SENTINEL
```

Assert none occur. Allowed log keys are only correlation ID, opaque session/run ID, state/error code, duration bucket, and resource counter.

- [ ] **Step 4: Run and commit**

```bash
cd systems/ai-plane
python -m pytest tests/security/test_evaluator_security.py tests/security/test_skill_sandbox.py -q
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/skill-evaluation-security.test.ts
git add systems/ai-plane/tests/security \
  systems/platform/web/tests/integration/skill-evaluation-security.test.ts \
  systems/platform/web/tests/fixtures/skill-evaluation/prompt-injection.json
git commit -m "test: harden skill evaluation trust boundaries"
```

Expected: PASS with no side effects or sentinel leakage.

---

### Task 2: Prove cleanup, restart, failure isolation, and query priority

**Files:**
- Create: `systems/ai-plane/tests/integration/test_evaluator_lifecycle.py`
- Create: `systems/ai-plane/tests/integration/test_evaluator_priority.py`
- Modify: `systems/ai-plane/tests/integration/test_compose_profile.py`
- Modify: `systems/ai-plane/compose.test.yml`
- Create: `systems/ai-plane/tests/load/evaluator-priority.js`

**Interfaces:**
- Consumes: real Postgres leases, evaluator/adapter containers, fake slow Ollama.
- Produces: lifecycle/priority/failure-boundary release gates.

- [ ] **Step 1: Test every terminal cleanup path**

Parameterize:

```python
@pytest.mark.parametrize("terminal", [
    "completed", "cancelled", "failed", "idle_expired",
    "absolute_expired", "confirmation_timeout", "evaluator_restart",
])
async def test_no_workspace_survives_terminal_state(real_stack, terminal):
    session = await real_stack.start_session()
    await real_stack.drive_to(session, terminal)
    assert await real_stack.workspace_paths(session.id) == []
    assert await real_stack.evaluation_payload_rows(session.id) == []
```

For restart, kill `skill-evaluator` during running/waiting-confirmation, restart it, assert startup scavenging removes tmpfs and Platform receives only safe unavailable/expired behavior; do not resume.

- [ ] **Step 2: Test candidate and evaluator failure isolation**

Make one candidate model/schema/sandbox run fail while sibling completes. Kill evaluator and verify `lightrag-adapter /ready` and production query still succeed. Fail a shared dependency and verify both services report only their own dependency state.

- [ ] **Step 3: Prove cross-process priority**

Fake Ollama blocks the first evaluation call. While it is in flight, enqueue a production query and another evaluation call. Release the first call and assert order:

```text
evaluation-inflight completes
production-query starts/completes
next-evaluation starts
```

Run k6 with one evaluation session/two runs plus the production query profile; compare p95/error rate to the no-evaluation baseline and fail if evaluator starts a lease while a query waiter exists.

- [ ] **Step 4: Run and commit**

```bash
cd systems/ai-plane
python -m pytest \
  tests/integration/test_evaluator_lifecycle.py \
  tests/integration/test_evaluator_priority.py \
  tests/integration/test_compose_profile.py -q
k6 run tests/load/evaluator-priority.js
git add systems/ai-plane/tests/integration \
  systems/ai-plane/tests/load/evaluator-priority.js \
  systems/ai-plane/compose.test.yml
git commit -m "test: prove evaluator cleanup and query priority"
```

Expected: PASS; production query wins the first post-inflight lease and no session workspace survives.

---

### Task 3: Add the full Admin end-to-end acceptance journey

**Files:**
- Create: `systems/platform/web/tests/e2e/agent-skill-evaluation.spec.ts`
- Create: `systems/platform/web/tests/e2e/helpers/skill-evaluator-server.ts`
- Create: `systems/platform/web/tests/e2e/helpers/evaluation-mcp-server.ts`
- Create: `systems/platform/web/tests/acceptance/skill-evaluation-persistence.test.ts`
- Modify: `systems/platform/web/playwright.config.ts`

**Interfaces:**
- Consumes: all Plans 00–05 behavior.
- Produces: acceptance evidence for the ten-step normative user flow and persistence negative assertions.

- [ ] **Step 1: Implement deterministic fake services**

The evaluator helper must emit every event type, disconnect once for cursor reconnect, pause one run for confirmation while another completes, provide two candidates, five description iterations, and a checksum-valid promotion bundle. The MCP helper exposes one read and one mutation tool, records dispatch count/idempotency key, and can return unknown after dispatch.

- [ ] **Step 2: Write the complete Playwright scenario**

```typescript
test("Admin evaluates, improves, optimizes, and promotes a Skill", async ({ page }) => {
  await adminCreatesSkillWithAi(page);
  await openEvaluationTab(page);
  await generateEditAndApproveEvalSet(page);
  await runAdaptiveBenchmark(page, { repetitions: 3, baseline: "without_skill" });
  await approveMutationExactlyOnce(page);
  await submitBlindPreferenceAndFeedback(page);
  await generateAndCompareCandidates(page);
  await approveTriggerSetAndOptimizeDescription(page);
  const revision = await promoteSelectedCandidate(page);
  await expect(page.getByText(`Revisi ${revision} dibuat`)).toBeVisible();
  await expectPublishedAgentVersionUnchanged(page);
});
```

Add keyboard-only, mobile viewport, axe scan, confirmation reject/timeout, cancellation, reconnect, and optimistic-lock conflict cases. Do not assert a non-resumable warning because the design excludes it.

- [ ] **Step 3: Assert the permanent-state negative contract**

Snapshot relevant Supabase tables and `skill-packages` object keys before/after. After promotion and cleanup, allow only:

```text
one new skill_package_revisions row
its skill_package_files rows and Storage objects
one minimal skill_evaluation.promoted audit row
confirmation decision audit rows containing only allowed IDs/names/decision
updated Skill package_revision_id/Agent draft lock version
```

Fail on any table/object/key containing eval, benchmark, transcript, output, assertion, candidate, score, trigger result, input file, tool argument, or tool result. Verify old revision rows/objects remain.

- [ ] **Step 4: Run and commit**

```bash
npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/agent-skill-evaluation.spec.ts
npm run test:acceptance --workspace @gemastik/platform-web -- \
  tests/acceptance/skill-evaluation-persistence.test.ts
git add systems/platform/web/tests/e2e/agent-skill-evaluation.spec.ts \
  systems/platform/web/tests/e2e/helpers/skill-evaluator-server.ts \
  systems/platform/web/tests/e2e/helpers/evaluation-mcp-server.ts \
  systems/platform/web/tests/acceptance/skill-evaluation-persistence.test.ts \
  systems/platform/web/playwright.config.ts
git commit -m "test: cover agent skill evaluation end to end"
```

Expected: PASS; only promoted revision/minimal audit remain and published Agent is unchanged.

---

### Task 4: Add safe observability, operations, rollout, and rollback

**Files:**
- Create: `systems/ai-plane/app/evaluator/telemetry.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_telemetry.py`
- Create: `docs/operations/agent-skill-evaluation.md`
- Create: `docs/quality/agent-skill-evaluation-acceptance.md`
- Modify: `systems/ai-plane/release/verify-release.sh`
- Modify: `README.md`

**Interfaces:**
- Consumes: coordinator/sandbox/model-lease lifecycle.
- Produces: low-cardinality metrics, operator runbook, release checklist, rollback procedure.

- [ ] **Step 1: Write failing telemetry allowlist tests**

```python
def test_metric_and_log_dimensions_are_allowlisted():
    telemetry = EvaluationTelemetry(fake_registry(), fake_logger())
    telemetry.session_state("running", correlation_id="opaque", prompt="must-not-appear")
    assert set(fake_registry().label_names) <= {"state", "status", "stage", "code"}
    assert "must-not-appear" not in fake_logger().text
```

- [ ] **Step 2: Implement only allowed metrics**

Expose active sessions, queue/saturation, runs by status, stage-duration buckets, sandbox timeout/crash count, pending confirmations, and cleanup failure count. Do not label with prompt, Skill name, actor/user ID, tenant ID, argument, output, model content, candidate ID, or score.

- [ ] **Step 3: Write the operator runbook**

Document exact configuration, health/readiness, internal networking, tmpfs sizing, model lease inspection, safe correlation-ID diagnosis, stuck-confirmation cancellation, startup scavenging, cleanup failure response, and incident evidence rules. Rollout order:

```text
1. apply model lease migration
2. deploy adapter lease wrapper
3. deploy evaluator disabled from Platform
4. run contract/sandbox/priority gates
5. enable Platform callbacks and management routes
6. enable Studio Evaluasi tab for institution_admin
```

Rollback order:

```text
1. hide/disable new session creation
2. reject new evaluator admissions
3. cancel and clean active sessions
4. leave promoted revisions and Agent publication untouched
5. remove evaluator service only after tmpfs/lease cleanup
6. retain lease schema/wrapper until no process uses it
```

- [ ] **Step 4: Add the release verification gate**

`verify-release.sh` must run contract, coordinator, sandbox, priority, Platform unit/integration, Playwright, persistence-negative, and log-sentinel checks; it prints `NOT RUN: <gate> — <reason>` for missing live credentials/services.

- [ ] **Step 5: Run final verification and record evidence**

```bash
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm test --workspace @gemastik/platform-web
cd systems/ai-plane && ruff check app tests && python -m pytest
cd /home/faishal/gemastik && systems/ai-plane/release/verify-release.sh
```

Expected: all executed gates exit `0`; the acceptance document records command, timestamp, commit SHA, PASS/FAIL/NOT RUN, and reason without sensitive output.

- [ ] **Step 6: Commit**

```bash
git add systems/ai-plane/app/evaluator/telemetry.py \
  systems/ai-plane/tests/unit/evaluator/test_telemetry.py \
  docs/operations/agent-skill-evaluation.md \
  docs/quality/agent-skill-evaluation-acceptance.md \
  systems/ai-plane/release/verify-release.sh README.md
git commit -m "docs: operationalize agent skill evaluation"
```


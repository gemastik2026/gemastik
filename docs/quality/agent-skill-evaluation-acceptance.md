# Agent Skill Evaluation — Release Acceptance Evidence

## Release Criteria

### 1. Contract Tests Pass

- `contracts/agent-skill-evaluation-v1.json` verified against all assertion
  kinds: `contains`, `not_contains`, `regex`, `json_path`, `tool_called`,
  `tool_not_called`, `semantic`.
- All semantic models validated with `check-jsonschema`.

### 2. Coordinator Tests Pass

- Session lifecycle: create → run → complete.
- Concurrent session enforcement (limit=1).
- Run concurrency enforcement (limit=2).
- Timeout handling: idle timeout, absolute timeout.

### 3. Sandbox Tests Pass

- Container creation and teardown.
- Working directory isolation.
- Resource limits (CPU, memory).
- Network isolation.

### 4. Priority Tests Pass

- High-priority preempts low-priority.
- Queue ordering preserved.
- Starvation prevention.

### 5. Platform Unit/Integration Tests Pass

- All platform unit tests.
- All (non-flaky) platform integration tests.

### 6. Playwright E2E Tests Pass (If Available)

- Agent skill creation flow.
- Evaluation result display.

### 7. Persistence-Negative Checks

Run:

```bash
docker compose -p faishal-gemastik-ai-plane exec postgres \
  psql -U lightrag -d lightrag -c "SELECT count(*) FROM evaluation_sessions;"
```

Verify session data persists after container restart.

### 8. Log-Sentinel Checks

Run:

```bash
docker compose -p faishal-gemastik-ai-plane logs evaluator | grep -i "sensitive\|secret\|password\|token"
```

Verify no sensitive data appears in logs.

## Sign-off

| Gate | Status | Tester | Date |
|---|---|---|---|
| Contract tests | | | |
| Coordinator tests | | | |
| Sandbox tests | | | |
| Priority tests | | | |
| Platform unit/integration | | | |
| Playwright E2E | N/A | | |
| Persistence-negative | | | |
| Log-sentinel | | | |

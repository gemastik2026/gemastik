# Agent Skill Evaluation Session Coordinator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement an ephemeral, reconnectable evaluation session state machine with strict command transitions, bounded concurrency, input limits, confirmation pauses, cancellation, expiry, and idempotent cleanup.

**Architecture:** Each admitted session is one in-memory aggregate backed by a private tmpfs directory and bounded monotonic event ring. A coordinator serializes commands under a per-session lock, schedules at most two independent runs, and owns all timeout/cleanup transitions; restart cleanup removes stale tmpfs directories without reconstructing sessions.

**Tech Stack:** Python 3.13, asyncio, FastAPI, Pydantic, tmpfs, Pytest.

## Global Constraints

- State transitions match the normative state machine exactly.
- One active session and two independent runs are hard maxima.
- Event IDs increase monotonically per session and reconnect returns events strictly after the supplied cursor.
- Idle/absolute/confirmation timeouts are `1800`, `28800`, and `900` seconds.
- One input is at most `20 MiB`; session input total is at most `100 MiB`.
- Session artifacts never leave memory/tmpfs and cleanup is idempotent in every terminal path and on startup.

---

### Task 1: Implement the state machine and command matrix

**Files:**
- Create: `systems/ai-plane/app/evaluator/state.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_state.py`

**Interfaces:**
- Consumes: `EvaluationState` and `EvaluationCommand` from Plan 00.
- Produces: `EvaluationSession.apply(command, now) -> list[DomainEffect]`, `RunState`, and `InvalidTransition`.

- [ ] **Step 1: Write a table-driven failing transition test**

```python
VALID = [
    ("created", "generate_eval_set", "preparing"),
    ("preparing", "approve_eval_set", "preparing"),
    ("preparing", "run_benchmark", "running"),
    ("reviewing", "run_benchmark", "running"),
    ("reviewing", "generate_candidates", "improving"),
    ("reviewing", "approve_trigger_eval_set", "reviewing"),
    ("reviewing", "optimize_description", "improving"),
    ("ready_for_promotion", "prepare_promotion", "ready_for_promotion"),
]

@pytest.mark.parametrize(("before", "intent", "after"), VALID)
def test_valid_command_transitions(before, intent, after, command_factory):
    session = evaluation_session(state=before)
    effects = session.apply(command_factory(intent), NOW)
    assert session.state == after
    assert effects

@pytest.mark.parametrize("state", ["created", "running", "waiting_confirmation", "reviewing", "improving"])
def test_cancel_is_idempotent_from_active_states(state):
    session = evaluation_session(state=state)
    session.apply(CancelCommand(intent="cancel"), NOW)
    assert session.state == "cancelling"
    session.finish_cancellation()
    assert session.state == "cancelled"
    session.finish_cancellation()
    assert session.state == "cancelled"
```

- [ ] **Step 2: Verify failure**

Run: `cd systems/ai-plane && python -m pytest tests/unit/evaluator/test_state.py -q`

Expected: FAIL with `ModuleNotFoundError: app.evaluator.state`.

- [ ] **Step 3: Implement explicit transitions and invariants**

```python
COMMAND_STATES: dict[str, frozenset[str]] = {
    "generate_eval_set": frozenset({"created", "reviewing"}),
    "approve_eval_set": frozenset({"preparing", "reviewing"}),
    "run_benchmark": frozenset({"preparing", "reviewing"}),
    "submit_feedback": frozenset({"reviewing"}),
    "generate_candidates": frozenset({"reviewing"}),
    "approve_trigger_eval_set": frozenset({"reviewing"}),
    "optimize_description": frozenset({"reviewing"}),
    "prepare_promotion": frozenset({"ready_for_promotion"}),
    "cancel": frozenset({
        "created", "preparing", "running", "waiting_confirmation",
        "reviewing", "improving", "ready_for_promotion"
    }),
}

TERMINAL = frozenset({"completed", "cancelled", "failed", "expired"})
```

Store `created_at`, `last_activity_at`, approved eval/trigger sets, source/best manifest IDs, candidate IDs, feedback, active run IDs, and pending confirmations. `touch()` is called by commands, event consumption, and received confirmation decisions; merely waiting does not touch. Reject duplicate case/assertion IDs, unapproved benchmark/trigger commands, repetitions outside `1..5`, a third concurrent run, and all commands in terminal states.

Define run states `queued | running | waiting_confirmation | completed | failed | cancelled`. A pending mutation changes only that run to `waiting_confirmation`; the other independent run continues while the session reports `waiting_confirmation`. After approve/reject/timeout, that run returns to `running` or completes with explicit rejection, without exceeding the two-run semaphore.

- [ ] **Step 4: Run tests and commit**

Run: `cd systems/ai-plane && python -m pytest tests/unit/evaluator/test_state.py -q`

Expected: PASS across every valid and invalid state/command pair.

```bash
git add systems/ai-plane/app/evaluator/state.py systems/ai-plane/tests/unit/evaluator/test_state.py
git commit -m "feat: add evaluation state machine"
```

---

### Task 2: Add the event ring and reconnect stream

**Files:**
- Create: `systems/ai-plane/app/evaluator/events.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_events.py`
- Modify: `systems/ai-plane/app/evaluator/main.py`
- Create: `systems/ai-plane/tests/contract/test_evaluator_api.py`

**Interfaces:**
- Consumes: strict `EvaluationEvent`.
- Produces: `EventRing.publish(event)`, `EventRing.after(cursor)`, `EventRing.stream(cursor, signal)`, and GET event streaming.

- [ ] **Step 1: Write failing monotonic/reconnect tests**

```python
@pytest.mark.asyncio
async def test_ring_assigns_monotonic_ids_and_replays_after_cursor():
    ring = EventRing(capacity=256)
    one = await ring.publish(state_event("created"))
    two = await ring.publish(state_event("preparing"))
    assert (one.event_id, two.event_id) == (1, 2)
    assert [event.event_id for event in ring.after(1)] == [2]

def test_cursor_older_than_ring_fails_safely():
    ring = EventRing(capacity=2)
    for state in ("created", "preparing", "running"):
        ring.publish_nowait(state_event(state))
    with pytest.raises(EventCursorExpired):
        ring.after(0)
```

- [ ] **Step 2: Implement a bounded ring with wait/notify**

```python
class EventRing:
    def __init__(self, capacity: int = 512) -> None:
        self._events: deque[EvaluationEvent] = deque(maxlen=capacity)
        self._next_id = 1
        self._condition = asyncio.Condition()

    async def publish(self, event: EvaluationEvent) -> EvaluationEvent:
        async with self._condition:
            assigned = event.model_copy(update={"event_id": self._next_id})
            self._next_id += 1
            self._events.append(assigned)
            self._condition.notify_all()
            return assigned
```

`after(cursor)` rejects a cursor older than the retained first ID with `EVENT_CURSOR_EXPIRED`; otherwise it returns only IDs `> cursor`. The SSE endpoint accepts `Last-Event-ID` or `?cursor=`, emits `id:`, `event: evaluation`, and one JSON `data:` line, and touches idle activity after each successfully yielded event. It never writes events to disk or access logs.

- [ ] **Step 3: Add signed API contract tests**

Test create, invalid signature, nonce replay, invalid workspace binding, invalid-state command `409`, cursor reconnect, expired cursor `410`, and unknown event/command field `422` using the existing `SecurityVerifier` header fixture.

- [ ] **Step 4: Verify and commit**

```bash
cd systems/ai-plane
python -m pytest tests/unit/evaluator/test_events.py tests/contract/test_evaluator_api.py -q
git add systems/ai-plane/app/evaluator/events.py systems/ai-plane/app/evaluator/main.py \
  systems/ai-plane/tests/unit/evaluator/test_events.py \
  systems/ai-plane/tests/contract/test_evaluator_api.py
git commit -m "feat: stream ephemeral evaluation events"
```

Expected: PASS; reconnect never duplicates cursor event and stale cursors receive a safe code/correlation ID.

---

### Task 3: Add admission, temporary inputs, timeout, cancellation, and cleanup

**Files:**
- Create: `systems/ai-plane/app/evaluator/coordinator.py`
- Create: `systems/ai-plane/app/evaluator/workspace.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_coordinator.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_workspace.py`
- Modify: `systems/ai-plane/app/evaluator/main.py`

**Interfaces:**
- Consumes: `EvaluationSession`, `EventRing`, evaluator settings, and a `SessionWorker` protocol.
- Produces: `EvaluationCoordinator.create/get/command/confirm/cancel/cleanup`, multipart input storage, and startup scavenging.

- [ ] **Step 1: Write failing limit and cleanup tests**

```python
@pytest.mark.asyncio
async def test_admission_rejects_second_session_without_partial_workspace(tmp_path):
    coordinator = coordinator_at(tmp_path, active_session_limit=1)
    await coordinator.create(create_request(UUID(int=1)))
    with pytest.raises(EvaluationError, match="EVALUATION_CAPACITY_FULL"):
        await coordinator.create(create_request(UUID(int=2)))
    assert sorted(path.name for path in tmp_path.iterdir()) == [str(UUID(int=1))]

@pytest.mark.asyncio
async def test_input_and_total_limits_are_fail_closed(tmp_path):
    workspace = TemporaryWorkspace(tmp_path, UUID(int=3))
    with pytest.raises(EvaluationError, match="INPUT_FILE_TOO_LARGE"):
        await workspace.add_input("large.pdf", b"x" * (20 * 1024 * 1024 + 1))
    for index in range(5):
        await workspace.add_input(f"{index}.bin", b"x" * (20 * 1024 * 1024))
    with pytest.raises(EvaluationError, match="SESSION_INPUT_LIMIT"):
        await workspace.add_input("overflow.bin", b"x")

@pytest.mark.asyncio
async def test_terminal_cleanup_is_idempotent(coordinator):
    await coordinator.cancel(SESSION_ID)
    await coordinator.cleanup(SESSION_ID)
    await coordinator.cleanup(SESSION_ID)
    assert not coordinator.workspace_path(SESSION_ID).exists()
```

- [ ] **Step 2: Implement atomic workspace writes**

Create directories with mode `0700`, sanitize filenames to opaque UUID storage names, write through `open(..., "xb")`, `fsync`, then atomic rename. Keep only this in memory:

```python
@dataclass(frozen=True)
class TemporaryInput:
    input_id: UUID
    display_name: str
    media_type: str
    byte_size: int
    checksum: str
    path: Path
```

Reject symlinks, non-regular files, declared/actual length mismatch, an item over `20_971_520` bytes, and aggregate over `104_857_600` bytes.

- [ ] **Step 3: Implement coordinator lifecycle**

The coordinator uses a global admission lock and per-session command lock. It starts one watchdog task per session, expires idle/absolute sessions, converts a `900`-second pending confirmation to explicit rejection, and cancels all run tasks/process handles before recursively deleting only the validated path `working_dir / str(session_id)`.

Startup calls:

```python
for child in working_dir.iterdir():
    if child.is_dir() and UUID(child.name):
        await remove_tree_without_following_symlinks(child)
```

Never use shell deletion, globs, or follow symlinks. Cleanup publishes a terminal state before closing the event stream, except startup cleanup where no stream survives.

- [ ] **Step 4: Wire routes and run focused tests**

Wire create, inputs, commands, events, confirmations, and DELETE to coordinator methods. `DELETE` and `cancel` are idempotent; capacity full returns retryable `429` and creates no session.

Run:

```bash
cd systems/ai-plane
python -m pytest \
  tests/unit/evaluator/test_state.py \
  tests/unit/evaluator/test_events.py \
  tests/unit/evaluator/test_workspace.py \
  tests/unit/evaluator/test_coordinator.py \
  tests/contract/test_evaluator_api.py -q
```

Expected: PASS, including completed/cancelled/failed/expired/startup cleanup.

- [ ] **Step 5: Commit**

```bash
git add systems/ai-plane/app/evaluator/coordinator.py \
  systems/ai-plane/app/evaluator/workspace.py systems/ai-plane/app/evaluator/main.py \
  systems/ai-plane/tests/unit/evaluator/test_coordinator.py \
  systems/ai-plane/tests/unit/evaluator/test_workspace.py
git commit -m "feat: coordinate ephemeral evaluation sessions"
```

from datetime import datetime, timezone
from uuid import UUID, uuid4

import pytest

from app.evaluator.state import EvaluationSession, DomainEffect, InvalidTransition, RunState

NOW = datetime(2026, 7, 25, tzinfo=timezone.utc)
SESSION_ID = UUID(int=1)


def evaluation_session(state="created", **kwargs):
    return EvaluationSession(
        session_id=SESSION_ID,
        state=state,
        created_at=NOW,
        last_activity_at=NOW,
        run_concurrency_limit=2,
        **kwargs,
    )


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
def test_valid_command_transitions(before, intent, after):
    session = evaluation_session(state=before)
    effects = session.apply({"intent": intent}, NOW)
    assert session.state == after
    assert effects


@pytest.mark.parametrize("state", ["created", "running", "waiting_confirmation", "reviewing", "improving"])
def test_cancel_is_idempotent_from_active_states(state):
    session = evaluation_session(state=state)
    session.apply({"intent": "cancel"}, NOW)
    assert session.state == "cancelling"
    session.finish_cancellation()
    assert session.state == "cancelled"
    session.finish_cancellation()
    assert session.state == "cancelled"


def test_created_cancels_via_cancelling():
    session = evaluation_session(state="created")
    session.apply({"intent": "cancel"}, NOW)
    assert session.state == "cancelling"


def test_ready_for_promotion_cancels_via_cancelling():
    session = evaluation_session(state="ready_for_promotion")
    session.apply({"intent": "cancel"}, NOW)
    assert session.state == "cancelling"


INVALID = [
    ("created", "run_benchmark"),
    ("created", "approve_eval_set"),
    ("created", "submit_feedback"),
    ("created", "generate_candidates"),
    ("created", "approve_trigger_eval_set"),
    ("created", "optimize_description"),
    ("created", "prepare_promotion"),
    ("preparing", "generate_eval_set"),
    ("preparing", "generate_candidates"),
    ("preparing", "submit_feedback"),
    ("preparing", "approve_trigger_eval_set"),
    ("preparing", "optimize_description"),
    ("preparing", "prepare_promotion"),
    ("running", "generate_eval_set"),
    ("running", "approve_eval_set"),
    ("running", "run_benchmark"),
    ("running", "generate_candidates"),
    ("running", "approve_trigger_eval_set"),
    ("running", "optimize_description"),
    ("running", "prepare_promotion"),
    ("reviewing", "generate_eval_set"),
    ("reviewing", "approve_eval_set"),
    ("reviewing", "prepare_promotion"),
    ("improving", "generate_eval_set"),
    ("improving", "approve_eval_set"),
    ("improving", "submit_feedback"),
    ("improving", "generate_candidates"),
    ("improving", "approve_trigger_eval_set"),
    ("improving", "optimize_description"),
    ("improving", "prepare_promotion"),
    ("ready_for_promotion", "generate_eval_set"),
    ("ready_for_promotion", "approve_eval_set"),
    ("ready_for_promotion", "run_benchmark"),
    ("ready_for_promotion", "submit_feedback"),
    ("ready_for_promotion", "generate_candidates"),
    ("ready_for_promotion", "approve_trigger_eval_set"),
    ("ready_for_promotion", "optimize_description"),
    ("completed", "generate_eval_set"),
    ("cancelled", "run_benchmark"),
    ("failed", "cancel"),
    ("expired", "prepare_promotion"),
]


@pytest.mark.parametrize(("state", "intent"), INVALID)
def test_invalid_commands_raise_exception(state, intent):
    session = evaluation_session(state=state)
    with pytest.raises(InvalidTransition):
        session.apply({"intent": intent}, NOW)


def test_domain_effects_include_state_changed():
    session = evaluation_session(state="preparing")
    effects = session.apply({"intent": "run_benchmark"}, NOW)
    assert any(e.kind == "state_changed" for e in effects)
    state_change = [e for e in effects if e.kind == "state_changed"][0]
    assert state_change.payload == {
        "from": "preparing",
        "to": "running",
        "intent": "run_benchmark",
    }


def test_run_benchmark_creates_run_states():
    cases = [
        {"id": UUID(int=1), "name": "Case A"},
        {"id": UUID(int=2), "name": "Case B"},
    ]
    session = evaluation_session(state="preparing", approved_eval_set=cases)
    effects = session.apply({"intent": "run_benchmark", "repetitions": 2}, NOW)
    run_effects = [e for e in effects if e.kind == "run_started"]
    assert len(run_effects) == 4  # 2 cases × 2 reps
    assert len(session.active_runs) == 4


def test_terminal_state_rejects_all_commands():
    for terminal in ("completed", "cancelled", "failed", "expired"):
        session = evaluation_session(state=terminal)
        with pytest.raises(InvalidTransition, match="terminal"):
            session.apply({"intent": "cancel"}, NOW)


def test_missing_intent_raises():
    session = evaluation_session()
    with pytest.raises(InvalidTransition, match="MISSING_INTENT"):
        session.apply({}, NOW)


def test_unknown_intent_raises():
    session = evaluation_session()
    with pytest.raises(InvalidTransition):
        session.apply({"intent": "nonexistent"}, NOW)

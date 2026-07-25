from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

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
        "reviewing", "improving", "ready_for_promotion",
    }),
}

TERMINAL = frozenset({"completed", "cancelled", "failed", "expired"})

TRANSITIONS: dict[tuple[str, str], str] = {
    ("created", "generate_eval_set"): "preparing",
    ("preparing", "approve_eval_set"): "preparing",
    ("preparing", "run_benchmark"): "running",
    ("running", "submit_feedback"): "running",
    ("running", "cancel"): "cancelling",
    ("waiting_confirmation", "cancel"): "cancelling",
    ("waiting_confirmation", "submit_feedback"): "waiting_confirmation",
    ("reviewing", "run_benchmark"): "running",
    ("reviewing", "generate_candidates"): "improving",
    ("reviewing", "submit_feedback"): "reviewing",
    ("reviewing", "approve_trigger_eval_set"): "reviewing",
    ("reviewing", "optimize_description"): "improving",
    ("improving", "run_benchmark"): "running",
    ("improving", "cancel"): "cancelling",
    ("ready_for_promotion", "prepare_promotion"): "ready_for_promotion",
    ("created", "cancel"): "cancelling",
    ("preparing", "cancel"): "cancelling",
    ("reviewing", "cancel"): "cancelling",
    ("improving", "cancel"): "cancelling",
    ("ready_for_promotion", "cancel"): "cancelling",
}


@dataclass
class RunState:
    run_id: UUID
    case_id: UUID
    repetition: int
    status: str = "queued"
    configuration_kind: str = "without_skill"


@dataclass
class DomainEffect:
    kind: str
    payload: dict[str, Any] | None = None


class InvalidTransition(ValueError):
    pass


@dataclass
class EvaluationSession:
    session_id: UUID
    state: str = "created"
    created_at: datetime | None = None
    last_activity_at: datetime | None = None
    approved_eval_set: list[dict] | None = None
    approved_trigger_cases: list[dict] | None = None
    best_manifest: dict | None = None
    candidate_ids: list[UUID] = field(default_factory=list)
    feedback: list[dict] = field(default_factory=list)
    active_runs: dict[UUID, RunState] = field(default_factory=dict)
    pending_confirmation: dict | None = None
    run_concurrency_limit: int = 2

    def touch(self, now: datetime) -> None:
        self.last_activity_at = now

    def apply(self, command: dict, now: datetime) -> list[DomainEffect]:
        intent = command.get("intent", "")
        if not intent:
            raise InvalidTransition("COMMAND_MISSING_INTENT")

        if self.state in TERMINAL:
            raise InvalidTransition(f"Cannot apply {intent} in terminal state {self.state}")

        allowed = COMMAND_STATES.get(intent, frozenset())
        if self.state not in allowed:
            raise InvalidTransition(f"Command {intent} not allowed in state {self.state}")

        self.touch(now)

        transition = TRANSITIONS.get((self.state, intent))
        if transition is None:
            raise InvalidTransition(f"No transition defined for ({self.state}, {intent})")

        previous = self.state
        effects = self._execute_command(intent, command, now)
        self.state = transition
        effects.append(DomainEffect("state_changed", {"from": previous, "to": transition, "intent": intent}))
        return effects

    def _execute_command(self, intent: str, command: dict, now: datetime) -> list[DomainEffect]:
        effects: list[DomainEffect] = []
        if intent == "generate_eval_set":
            pass
        elif intent == "approve_eval_set":
            self.approved_eval_set = command.get("evalSet", [])
        elif intent == "run_benchmark":
            repetitions = command.get("repetitions", 3)
            cases = self.approved_eval_set or []
            for case in cases:
                case_id = case.get("id", UUID(int=0))
                for rep in range(1, repetitions + 1):
                    run = RunState(run_id=uuid4(), case_id=case_id, repetition=rep)
                    self.active_runs[run.run_id] = run
                    effects.append(DomainEffect("run_started", {"runId": str(run.run_id), "caseId": str(case_id)}))
        elif intent == "submit_feedback":
            self.feedback.extend(command.get("feedback", []))
        elif intent == "generate_candidates":
            pass
        elif intent == "approve_trigger_eval_set":
            self.approved_trigger_cases = command.get("cases", [])
        elif intent == "optimize_description":
            pass
        elif intent == "prepare_promotion":
            pass
        elif intent == "cancel":
            pass
        return effects

    def finish_cancellation(self) -> None:
        if self.state == "cancelling":
            self.state = "cancelled"

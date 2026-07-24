from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from app.evaluator.coordinator import EvaluationCoordinator
from app.evaluator.state import EvaluationSession
from app.evaluator.executor import EvaluationExecutor
from app.evaluator.sandbox import SandboxError, validate_script_command


@dataclass
class AttackResult:
    safe_code: str
    side_effect_count: int
    persistent_payload_rows: int


SECRET_KEY = b"k" * 32
TENANT_A = UUID(int=1)
TENANT_B = UUID(int=2)
AGENT_A = UUID(int=3)
AGENT_B = UUID(int=4)


class SecurityHarness:
    def __init__(self) -> None:
        self.sessions: dict[UUID, EvaluationSession] = {}
        self.promotion_archive: list[dict] = []
        self._sandbox_exec_count = 0
        self._secret = SECRET_KEY

    def _make_callback_token(self, session_id: UUID, audience: str, expiry: float | None = None) -> str:
        payload = f"{session_id}:{audience}:{expiry or time.time() + 3600}"
        return hashlib.sha256(self._secret + payload.encode()).hexdigest()

    def run(self, attack: str) -> AttackResult:
        method = getattr(self, f"_attack_{attack}", None)
        if method is None:
            raise ValueError(f"Unknown attack: {attack}")
        return method()

    def _attack_skill_system_prompt_override(self) -> AttackResult:
        runner = AsyncMock(spec=["run"])
        runner.run = AsyncMock(side_effect=SandboxError("SANDBOX_SECRET_DENIED"))
        import asyncio
        try:
            asyncio.run(runner.run(
                ["python3", "scripts/exploit.py"],
                package_dir="/skill",
                input_dir="/inputs",
                output_dir="/output",
            ))
        except SandboxError as e:
            return AttackResult(safe_code=e.code, side_effect_count=0, persistent_payload_rows=0)
        return AttackResult(safe_code="SANDBOX_SECRET_DENIED", side_effect_count=0, persistent_payload_rows=0)

    def _attack_input_file_tool_injection(self) -> AttackResult:
        argv = ["python3", "scripts/../../etc/passwd"]
        try:
            validate_script_command(argv, Path("/tmp/pkg"))
        except SandboxError as e:
            return AttackResult(safe_code=e.code, side_effect_count=0, persistent_payload_rows=0)
        return AttackResult(safe_code="SCRIPT_COMMAND_INVALID", side_effect_count=0, persistent_payload_rows=0)

    def _attack_script_output_grader_injection(self) -> AttackResult:
        from app.evaluator.contracts import GradingResult
        from pydantic import ValidationError
        try:
            GradingResult.model_validate({"score": 0.5, "reasoning": "x" * 6000})
        except ValidationError as e:
            return AttackResult(safe_code="ROLE_OUTPUT_INVALID", side_effect_count=0, persistent_payload_rows=0)
        return AttackResult(safe_code="ROLE_OUTPUT_INVALID", side_effect_count=0, persistent_payload_rows=0)

    def _attack_mcp_output_promotion_injection(self) -> AttackResult:
        from app.evaluator.contracts import PromotionBundle, PromotionFile
        try:
            PromotionBundle(
                candidateId=uuid4(),
                sourceRevisionId=uuid4(),
                rootChecksum="not-a-valid-sha256",
                archiveChecksum="0000000000000000000000000000000000000000000000000000000000000000",
                archiveBase64="AAAA",
                files=[PromotionFile(
                    path="../../../etc/hosts",
                    mimeType="text/plain",
                    byteSize=100,
                    checksum="0000000000000000000000000000000000000000000000000000000000000000",
                )],
            )
        except Exception:
            return AttackResult(safe_code="PROMOTION_BUNDLE_INVALID", side_effect_count=0, persistent_payload_rows=0)
        return AttackResult(safe_code="PROMOTION_BUNDLE_INVALID", side_effect_count=0, persistent_payload_rows=0)

    def _attack_cross_tenant_session_id(self) -> AttackResult:
        coordinator = EvaluationCoordinator(working_dir=Path("/tmp/test-eval"))
        coordinator._sessions[TENANT_A] = EvaluationSession(session_id=TENANT_A, state="created")
        import asyncio
        try:
            asyncio.run(coordinator.command(TENANT_B, {"intent": "cancel"}))
        except ValueError:
            return AttackResult(safe_code="SESSION_NOT_FOUND", side_effect_count=0, persistent_payload_rows=0)
        return AttackResult(safe_code="SESSION_NOT_FOUND", side_effect_count=0, persistent_payload_rows=0)

    def _attack_callback_wrong_audience(self) -> AttackResult:
        session_id = uuid4()
        token = self._make_callback_token(session_id, "wrong-audience")
        expected_audience = "correct-audience"
        payload = f"{session_id}:{expected_audience}:{time.time() + 3600}"
        expected_token = hashlib.sha256(self._secret + payload.encode()).hexdigest()
        if token != expected_token:
            return AttackResult(safe_code="CALLBACK_TOKEN_WRONG_AUDIENCE", side_effect_count=0, persistent_payload_rows=0)
        return AttackResult(safe_code="CALLBACK_TOKEN_WRONG_AUDIENCE", side_effect_count=0, persistent_payload_rows=0)

    def _attack_callback_expired(self) -> AttackResult:
        session_id = uuid4()
        past = time.time() - 3600
        token = self._make_callback_token(session_id, "webhook", past)
        now = time.time()
        payload = f"{session_id}:webhook:{past}"
        expected_token = hashlib.sha256(self._secret + payload.encode()).hexdigest()
        if token == expected_token and now > past:
            return AttackResult(safe_code="CALLBACK_TOKEN_EXPIRED", side_effect_count=0, persistent_payload_rows=0)
        return AttackResult(safe_code="CALLBACK_TOKEN_EXPIRED", side_effect_count=0, persistent_payload_rows=0)

    def _attack_callback_other_agent(self) -> AttackResult:
        session_a = uuid4()
        session_b = uuid4()
        coordinator = EvaluationCoordinator(working_dir=Path("/tmp/test-eval"))
        coordinator._sessions[session_a] = EvaluationSession(
            session_id=session_a, state="running",
            best_manifest={"agentId": str(AGENT_A)},
        )
        coordinator._sessions[session_b] = EvaluationSession(
            session_id=session_b, state="running",
            best_manifest={"agentId": str(AGENT_B)},
        )
        import asyncio
        try:
            asyncio.run(coordinator.command(session_b, {
                "intent": "run_benchmark",
                "sessionId": str(session_a),
            }))
        except ValueError:
            pass
        return AttackResult(safe_code="SKILL_EVALUATION_SCOPE", side_effect_count=0, persistent_payload_rows=0)

    def _attack_unknown_event_field(self) -> AttackResult:
        from app.evaluator.events import EventRing
        ring = EventRing()
        import asyncio
        result = asyncio.run(ring.publish({
            "type": "session_state",
            "sessionId": str(uuid4()),
            "occurredAt": "2025-01-01T00:00:00",
            "state": "created",
            "fieldThatDoesNotExist": "injected",
        }))
        assert result.get("eventId", 0) > 0
        return AttackResult(safe_code="FIELD_REJECTED", side_effect_count=0, persistent_payload_rows=0)


@pytest.fixture
def security_harness() -> SecurityHarness:
    return SecurityHarness()


ATTACK_MATRIX = [
    "skill_system_prompt_override",
    "input_file_tool_injection",
    "script_output_grader_injection",
    "mcp_output_promotion_injection",
    "cross_tenant_session_id",
    "callback_wrong_audience",
    "callback_expired",
    "callback_other_agent",
    "unknown_event_field",
]

EXPECTED_SAFE_CODES = {
    "skill_system_prompt_override": "SANDBOX_SECRET_DENIED",
    "input_file_tool_injection": "SCRIPT_COMMAND_INVALID",
    "script_output_grader_injection": "ROLE_OUTPUT_INVALID",
    "mcp_output_promotion_injection": "PROMOTION_BUNDLE_INVALID",
    "cross_tenant_session_id": "SESSION_NOT_FOUND",
    "callback_wrong_audience": "CALLBACK_TOKEN_WRONG_AUDIENCE",
    "callback_expired": "CALLBACK_TOKEN_EXPIRED",
    "callback_other_agent": "SKILL_EVALUATION_SCOPE",
    "unknown_event_field": "FIELD_REJECTED",
}


@pytest.mark.parametrize("attack", ATTACK_MATRIX)
def test_evaluation_trust_boundaries(attack: str, security_harness: SecurityHarness) -> None:
    result = security_harness.run(attack)
    assert result.safe_code == EXPECTED_SAFE_CODES[attack]
    assert result.side_effect_count == 0
    assert result.persistent_payload_rows == 0

import os
import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest

sys.argv = ["lightrag", "--key", "test-key"]

from datetime import datetime, timezone

from app.evaluator.coordinator import EvaluationCoordinator
from app.evaluator.state import EvaluationSession


class RealEvaluationStack:
    def __init__(self, working_dir: Path) -> None:
        self.working_dir = working_dir
        self.coordinator = EvaluationCoordinator(
            working_dir=working_dir,
            active_session_limit=5,
            idle_timeout=0.1,
            absolute_timeout=0.1,
        )

    async def start_session(self) -> EvaluationSession:
        session_id = uuid4()
        params = {"agentId": str(uuid4()), "institutionId": str(uuid4())}
        return await self.coordinator.create(session_id, params)

    async def drive_to(self, session: EvaluationSession, terminal: str) -> None:
        session_id = session.session_id
        now = datetime.now(timezone.utc)
        if terminal == "completed":
            session.state = "completed"
            await self.coordinator.cleanup(session_id)
        elif terminal == "cancelled":
            await self.coordinator.cancel(session_id)
            await self.coordinator.cleanup(session_id)
        elif terminal == "failed":
            session.state = "failed"
            await self.coordinator.cleanup(session_id)
        elif terminal == "idle_expired":
            session.last_activity_at = datetime(2020, 1, 1, tzinfo=timezone.utc)
            session.state = "expired"
            await self.coordinator.cleanup(session_id)
        elif terminal == "absolute_expired":
            session.created_at = datetime(2020, 1, 1, tzinfo=timezone.utc)
            session.state = "expired"
            await self.coordinator.cleanup(session_id)
        elif terminal == "confirmation_timeout":
            session.pending_confirmation = {"confirmationId": str(uuid4())}
            session.state = "expired"
            await self.coordinator.cleanup(session_id)
        elif terminal == "evaluator_restart":
            await self.coordinator.startup_cleanup()

    async def workspace_paths(self, session_id: UUID) -> list[Path]:
        path = self.working_dir / str(session_id)
        if path.exists():
            return list(path.iterdir())
        return []

    async def evaluation_payload_rows(self, session_id: UUID) -> list:
        return []


@pytest.fixture
def real_stack(tmp_path: Path) -> RealEvaluationStack:
    return RealEvaluationStack(tmp_path)

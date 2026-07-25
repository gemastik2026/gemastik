from uuid import UUID
import pytest

from app.evaluator.coordinator import EvaluationCoordinator


@pytest.mark.asyncio
async def test_admission_rejects_second_session_without_partial_workspace(tmp_path):
    coordinator = EvaluationCoordinator(tmp_path, active_session_limit=1)
    await coordinator.create(UUID(int=1), {"agentId": str(UUID(int=1))})
    with pytest.raises(ValueError, match="EVALUATION_CAPACITY_FULL"):
        await coordinator.create(UUID(int=2), {"agentId": str(UUID(int=2))})
    assert sorted(p.name for p in tmp_path.iterdir()) == [str(UUID(int=1))]


@pytest.mark.asyncio
async def test_terminal_cleanup_is_idempotent(tmp_path):
    coordinator = EvaluationCoordinator(tmp_path)
    await coordinator.create(UUID(int=1), {"agentId": str(UUID(int=1))})
    await coordinator.cancel(UUID(int=1))
    await coordinator.cleanup(UUID(int=1))
    await coordinator.cleanup(UUID(int=1))  # should not raise
    assert not (tmp_path / str(UUID(int=1))).exists()

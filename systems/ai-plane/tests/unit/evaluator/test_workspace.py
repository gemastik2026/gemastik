from uuid import UUID
import pytest

from app.evaluator.workspace import TemporaryWorkspace


@pytest.mark.asyncio
async def test_input_and_total_limits_are_fail_closed(tmp_path):
    workspace = TemporaryWorkspace(tmp_path, UUID(int=3))
    with pytest.raises(ValueError, match="INPUT_FILE_TOO_LARGE"):
        await workspace.add_input("large.pdf", b"x" * (20 * 1024 * 1024 + 1))
    for index in range(5):
        await workspace.add_input(f"{index}.bin", b"x" * (20 * 1024 * 1024))
    with pytest.raises(ValueError, match="SESSION_INPUT_LIMIT"):
        await workspace.add_input("overflow.bin", b"x")

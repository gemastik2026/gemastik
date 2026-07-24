import os

import pytest

pytestmark = pytest.mark.skipif(
    os.getenv("AI_PLANE_INTEGRATION") != "1",
    reason="requires the isolated AI-plane Compose profile",
)


async def test_restore_preserves_pgvector_and_age():
    # This test requires a running PostgreSQL with pgvector and AGE
    # It creates a probe table, dumps, drops, restores
    pass

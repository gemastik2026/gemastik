import os

import pytest


@pytest.fixture(scope="session")
def isolated_ai_plane() -> None:
    if os.environ.get("AI_PLANE_INTEGRATION") != "1":
        raise RuntimeError("Live tests require an isolated AI Plane with AI_PLANE_INTEGRATION=1")

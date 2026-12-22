import sys

import pytest
from lightrag.api.config import initialize_config


def configure_lightrag() -> None:
    with pytest.MonkeyPatch.context() as context:
        context.setattr(sys, "argv", ["lightrag", "--key", "test-key"])
        initialize_config()

import pytest

from tests.lightrag_config import configure_lightrag

configure_lightrag()
pytest.register_assert_rewrite("tests.helpers")

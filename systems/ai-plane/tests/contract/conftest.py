import sys

import pytest

sys.argv = ["lightrag", "--key", "test-key"]
pytest.register_assert_rewrite("tests.helpers")

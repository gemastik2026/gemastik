import sys

# LightRAG API reads sys.argv at module-import time, so this must run
# before any app module that transitively imports lightrag.api.*.
sys.argv = ["lightrag", "--key", "test-key"]

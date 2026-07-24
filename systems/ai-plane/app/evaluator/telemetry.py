from __future__ import annotations

import logging
from typing import Any

ALLOWED_LABELS = frozenset({"state", "status", "stage", "code"})


class EvaluationTelemetry:
    def __init__(self, registry: Any, logger: logging.Logger) -> None:
        self._registry = registry
        self._logger = logger

    def session_state(
        self, state: str, correlation_id: str = "", **kwargs: Any
    ) -> None:
        safe = {k: v for k, v in kwargs.items() if k in ALLOWED_LABELS}
        self._logger.info("session_state", extra={"state": state, **safe})

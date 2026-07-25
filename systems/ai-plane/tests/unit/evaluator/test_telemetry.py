from __future__ import annotations

import logging


class FakeRegistry:
    def __init__(self) -> None:
        self.label_names: set[str] = set()

    def labels(self, **kwargs: str) -> FakeRegistry:
        self.label_names.update(kwargs.keys())
        return self

    def inc(self, *args: object, **kwargs: object) -> None:
        pass


class FakeLogger:
    def __init__(self) -> None:
        self.text = ""

    def info(self, msg: str, extra: dict[str, object] | None = None) -> None:
        self.text = str(extra or {})


def test_metric_and_log_dimensions_are_allowlisted():
    from app.evaluator.telemetry import EvaluationTelemetry

    registry = FakeRegistry()
    logger = FakeLogger()

    telemetry = EvaluationTelemetry(registry, logger)
    telemetry.session_state(
        "running", correlation_id="opaque", prompt="must-not-appear"
    )

    assert registry.label_names <= {"state", "status", "stage", "code"}
    assert "must-not-appear" not in logger.text

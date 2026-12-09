import logging

from app.telemetry import RedactingFilter


def test_log_filter_removes_secrets_content_and_platform_identifiers() -> None:
    record = logging.LogRecord(
        "adapter",
        logging.ERROR,
        __file__,
        1,
        "Bearer secret NIK=3173 raw policy body institutionId=111",
        (),
        None,
    )
    assert RedactingFilter().filter(record)
    rendered = record.getMessage()
    for forbidden in ["secret", "3173", "raw policy body", "institutionId"]:
        assert forbidden not in rendered
    assert rendered == "[REDACTED]"


def test_log_filter_removes_stage_timer_dimensions() -> None:
    record = logging.LogRecord(
        "adapter",
        logging.INFO,
        __file__,
        1,
        "stage=query duration_ms=123 outcome=ok model=gemma4:26b "
        "prompt=test-prompt document=test-doc image=test-image "
        "embedding=test-embed workspace_key=test-key "
        "authorization=Bearer-token signing=test-signing",
        (),
        None,
    )
    assert RedactingFilter().filter(record)
    rendered = record.getMessage()
    for forbidden in [
        "prompt",
        "document",
        "image",
        "embedding",
        "workspace_key",
        "authorization",
        "signing",
    ]:
        assert forbidden not in rendered
    assert rendered == "[REDACTED]"

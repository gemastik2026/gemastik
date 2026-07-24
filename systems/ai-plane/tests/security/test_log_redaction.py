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

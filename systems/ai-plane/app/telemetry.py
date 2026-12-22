import logging
import re
from collections import Counter
from typing import override

FORBIDDEN = re.compile(
    r"(?i)(bearer|authorization|nik|citizen|vault|institutionid|agentid|"
    r"sourceid|revisionid|document body|raw policy|"
    r"prompt|document|image|embedding|signing|workspace_key)"
)


class RedactingFilter(logging.Filter):
    @override
    def filter(self, record: logging.LogRecord) -> bool:
        rendered = record.getMessage()
        if FORBIDDEN.search(rendered):
            record.msg = "[REDACTED]"
            record.args = ()
        return True


def configure_safe_logging() -> None:
    redactor = RedactingFilter()
    root = logging.getLogger()
    for handler in root.handlers:
        handler.addFilter(redactor)
    for name in ("uvicorn", "uvicorn.error"):
        logging.getLogger(name).addFilter(redactor)
    for name in ("lightrag", "ollama", "httpx", "httpcore"):
        logging.getLogger(name).disabled = True


class Metrics:
    def __init__(self) -> None:
        self.counts: Counter[tuple[str, str]] = Counter()

    def increment(self, operation: str, outcome: str) -> None:
        self.counts[(operation, outcome)] += 1

    def snapshot(self) -> dict[str, int]:
        return {
            f"{operation}.{outcome}": value
            for (operation, outcome), value in sorted(self.counts.items())
        }

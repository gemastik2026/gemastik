import json
from pathlib import Path

from app.evaluator.contracts import EvaluationEvent, PlatformTurnResponse, SessionCreated
from pydantic import TypeAdapter

FIXTURES = Path(__file__).resolve().parents[4] / "contracts" / "fixtures" / "skill-evaluator-v1"


def test_locked_json_fixtures_parse_as_closed_unions():
    SessionCreated.model_validate_json((FIXTURES / "session-created.json").read_text())
    TypeAdapter(PlatformTurnResponse).validate_json(
        (FIXTURES / "turn-mcp-requested.json").read_text()
    )
    for line in (FIXTURES / "events.ndjson").read_text().splitlines():
        TypeAdapter(EvaluationEvent).validate_python(json.loads(line))


def test_unknown_event_field_is_rejected():
    raw = json.loads((FIXTURES / "events.ndjson").read_text().splitlines()[0])
    raw["payload"] = "must-not-pass"
    try:
        TypeAdapter(EvaluationEvent).validate_python(raw)
        raise AssertionError("unknown field accepted")
    except ValueError:
        pass

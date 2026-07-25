import json
import re
from uuid import UUID

from app.evaluator.contracts import StrictModel


class AssertionGrade(StrictModel):
    assertion_id: UUID
    passed: bool
    evidence: str


def evaluate_assertion(assertion: dict, output: str, tool_names: list[str], blind_grader=None) -> AssertionGrade:
    kind = assertion.get("kind", "")
    expected = assertion.get("expected", "")
    assertion_id = assertion.get("id", UUID(int=0))

    if kind == "contains":
        passed = expected in output
        evidence = f"Expected text {'found' if passed else 'not found'} in output"
    elif kind == "not_contains":
        passed = expected not in output
        evidence = f"Unexpected text {'not present' if passed else 'present'}"
    elif kind == "regex":
        try:
            passed = bool(re.search(expected, output))
            evidence = f"Regex {'matched' if passed else 'did not match'}"
        except re.error:
            passed = False
            evidence = "Malformed regex pattern"
    elif kind == "json_path":
        try:
            data = json.loads(output)
            passed = expected in str(data)
            evidence = f"JSON path {'found' if passed else 'not found'}"
        except json.JSONDecodeError:
            passed = False
            evidence = "Output is not valid JSON"
    elif kind == "tool_called":
        passed = expected in tool_names
        evidence = f"Tool '{expected}' {'was' if passed else 'was not'} called"
    elif kind == "tool_not_called":
        passed = expected not in tool_names
        evidence = f"Tool '{expected}' {'was not' if passed else 'was'} called"
    elif kind == "semantic":
        if blind_grader:
            grade = blind_grader({"output": output, "expected": expected, "assertion_id": str(assertion_id)})
            passed = grade.get("passed", False)
            evidence = grade.get("evidence", "Semantic evaluation completed")
        else:
            passed = False
            evidence = "Semantic grader not available"
    else:
        passed = False
        evidence = f"Unknown assertion kind: {kind}"

    return AssertionGrade(assertion_id=assertion_id, passed=passed, evidence=evidence[:1000])

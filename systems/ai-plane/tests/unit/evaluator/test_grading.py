from uuid import UUID

import pytest

from app.evaluator.grading import AssertionGrade, evaluate_assertion


def test_contains_passes_when_expected_in_output():
    grade = evaluate_assertion(
        {"id": UUID(int=1), "kind": "contains", "expected": "hello"},
        "hello world",
        [],
    )
    assert grade.passed is True
    assert "found" in grade.evidence


def test_contains_fails_when_expected_not_in_output():
    grade = evaluate_assertion(
        {"id": UUID(int=1), "kind": "contains", "expected": "goodbye"},
        "hello world",
        [],
    )
    assert grade.passed is False
    assert "not found" in grade.evidence


def test_not_contains_passes_when_expected_not_in_output():
    grade = evaluate_assertion(
        {"id": UUID(int=2), "kind": "not_contains", "expected": "bad"},
        "good content",
        [],
    )
    assert grade.passed is True
    assert "not present" in grade.evidence


def test_not_contains_fails_when_expected_in_output():
    grade = evaluate_assertion(
        {"id": UUID(int=2), "kind": "not_contains", "expected": "bad"},
        "this is bad content",
        [],
    )
    assert grade.passed is False
    assert "present" in grade.evidence


def test_regex_passes_when_pattern_matches():
    grade = evaluate_assertion(
        {"id": UUID(int=3), "kind": "regex", "expected": r"hello\s+world"},
        "hello    world",
        [],
    )
    assert grade.passed is True
    assert "matched" in grade.evidence


def test_regex_fails_when_pattern_does_not_match():
    grade = evaluate_assertion(
        {"id": UUID(int=3), "kind": "regex", "expected": r"^\d+$"},
        "abc123",
        [],
    )
    assert grade.passed is False
    assert "did not match" in grade.evidence


def test_regex_handles_malformed_pattern():
    grade = evaluate_assertion(
        {"id": UUID(int=3), "kind": "regex", "expected": r"[invalid"},
        "hello",
        [],
    )
    assert grade.passed is False
    assert "Malformed regex" in grade.evidence


def test_json_path_passes_when_path_found():
    grade = evaluate_assertion(
        {"id": UUID(int=4), "kind": "json_path", "expected": "name"},
        '{"name": "test", "value": 42}',
        [],
    )
    assert grade.passed is True
    assert "found" in grade.evidence


def test_json_path_fails_when_path_not_found():
    grade = evaluate_assertion(
        {"id": UUID(int=4), "kind": "json_path", "expected": "missing_key"},
        '{"name": "test"}',
        [],
    )
    assert grade.passed is False
    assert "not found" in grade.evidence


def test_json_path_fails_on_invalid_json():
    grade = evaluate_assertion(
        {"id": UUID(int=4), "kind": "json_path", "expected": "name"},
        "not valid json",
        [],
    )
    assert grade.passed is False
    assert "not valid JSON" in grade.evidence


def test_tool_called_passes_when_tool_was_called():
    grade = evaluate_assertion(
        {"id": UUID(int=5), "kind": "tool_called", "expected": "search"},
        "",
        ["search", "read"],
    )
    assert grade.passed is True
    assert "was called" in grade.evidence


def test_tool_called_fails_when_tool_not_called():
    grade = evaluate_assertion(
        {"id": UUID(int=5), "kind": "tool_called", "expected": "write"},
        "",
        ["search", "read"],
    )
    assert grade.passed is False
    assert "was not called" in grade.evidence


def test_tool_not_called_passes_when_tool_absent():
    grade = evaluate_assertion(
        {"id": UUID(int=6), "kind": "tool_not_called", "expected": "delete"},
        "",
        ["search", "read"],
    )
    assert grade.passed is True
    assert "was not" in grade.evidence


def test_tool_not_called_fails_when_tool_present():
    grade = evaluate_assertion(
        {"id": UUID(int=6), "kind": "tool_not_called", "expected": "search"},
        "",
        ["search", "read"],
    )
    assert grade.passed is False
    assert "was called" in grade.evidence


def test_semantic_without_blind_grader_returns_false():
    grade = evaluate_assertion(
        {"id": UUID(int=7), "kind": "semantic", "expected": "similar meaning"},
        "some output",
        [],
    )
    assert grade.passed is False
    assert "not available" in grade.evidence


def test_semantic_with_blind_grader_uses_grader_result():
    def fake_grader(params):
        return {"passed": True, "evidence": "Semantic match confirmed"}

    grade = evaluate_assertion(
        {"id": UUID(int=7), "kind": "semantic", "expected": "similar meaning"},
        "some output",
        [],
        blind_grader=fake_grader,
    )
    assert grade.passed is True
    assert "confirmed" in grade.evidence


def test_semantic_grader_receives_expected_params():
    def fake_grader(params):
        assert params["output"] == "some output"
        assert params["expected"] == "similar meaning"
        assert params["assertion_id"] == str(UUID(int=7))
        return {"passed": False, "evidence": "checked"}

    evaluate_assertion(
        {"id": UUID(int=7), "kind": "semantic", "expected": "similar meaning"},
        "some output",
        [],
        blind_grader=fake_grader,
    )


def test_unknown_kind_returns_false():
    grade = evaluate_assertion(
        {"id": UUID(int=99), "kind": "unknown_type", "expected": ""},
        "output",
        [],
    )
    assert grade.passed is False
    assert "Unknown assertion kind" in grade.evidence


def test_evidence_truncated_to_1000_chars():
    long_expected = "x" * 2000
    grade = evaluate_assertion(
        {"id": UUID(int=1), "kind": "contains", "expected": long_expected},
        "short",
        [],
    )
    assert len(grade.evidence) <= 1000


def test_assertion_grade_is_strict_model():
    grade = AssertionGrade(assertion_id=UUID(int=1), passed=True, evidence="ok")
    assert grade.assertion_id == UUID(int=1)
    assert grade.passed is True
    assert grade.evidence == "ok"

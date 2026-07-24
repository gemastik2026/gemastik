from uuid import UUID

import pytest

from app.evaluator.benchmark import (
    BenchmarkReport,
    CaseResult,
    MetricSummary,
    analyze_cases,
    delta,
    select_baseline,
    summarize,
)
from app.evaluator.grading import AssertionGrade


class TestSummarize:
    def test_empty_list_returns_zeros(self):
        result = summarize([])
        assert result == MetricSummary(mean=0.0, minimum=0.0, maximum=0.0, stddev=0.0)

    def test_single_value_returns_zero_stddev(self):
        result = summarize([5.0])
        assert result == MetricSummary(mean=5.0, minimum=5.0, maximum=5.0, stddev=0.0)

    def test_multiple_values_uses_population_stddev(self):
        result = summarize([1.0, 2.0, 3.0])
        assert result.mean == 2.0
        assert result.minimum == 1.0
        assert result.maximum == 3.0
        assert result.stddev == pytest.approx(0.8164965809)

    def test_identical_values_have_zero_stddev(self):
        result = summarize([4.0, 4.0, 4.0])
        assert result.stddev == 0.0


class TestDelta:
    def test_delta_subtracts_baseline_from_candidate(self):
        candidate = MetricSummary(mean=10.0, minimum=5.0, maximum=15.0, stddev=2.0)
        baseline = MetricSummary(mean=3.0, minimum=1.0, maximum=5.0, stddev=1.0)
        result = delta(candidate, baseline)
        assert result.mean == 7.0
        assert result.minimum == 4.0
        assert result.maximum == 10.0
        assert result.stddev == 1.0

    def test_delta_with_identical_summaries(self):
        s = MetricSummary(mean=5.0, minimum=2.0, maximum=8.0, stddev=1.5)
        result = delta(s, s)
        assert result.mean == 0.0
        assert result.minimum == 0.0
        assert result.maximum == 0.0
        assert result.stddev == 0.0


class TestSelectBaseline:
    def test_no_best_manifest_uses_without_skill(self):
        result = select_baseline(best_manifest=None)
        assert result["kind"] == "without_skill"
        assert result["manifest"] is None

    def test_with_best_manifest_uses_with_skill(self):
        manifest = {"manifest_id": "test", "revision": "abc123"}
        result = select_baseline(best_manifest=manifest)
        assert result["kind"] == "with_skill"
        assert result["manifest"] == manifest


class TestAnalyzeCases:
    def test_non_discriminative_detects_all_pass_assertions(self):
        aid = UUID(int=10)
        results = [
            CaseResult(
                case_id=UUID(int=1),
                assertion_grades=[AssertionGrade(assertion_id=aid, passed=True, evidence="ok")],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="without_skill",
            ),
            CaseResult(
                case_id=UUID(int=2),
                assertion_grades=[AssertionGrade(assertion_id=aid, passed=True, evidence="ok")],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="with_skill",
            ),
        ]
        report = analyze_cases(results)
        assert str(aid) in report["non_discriminative_assertion_ids"]

    def test_non_discriminative_detects_all_fail_assertions(self):
        aid = UUID(int=11)
        results = [
            CaseResult(
                case_id=UUID(int=1),
                assertion_grades=[AssertionGrade(assertion_id=aid, passed=False, evidence="fail")],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="without_skill",
            ),
        ]
        report = analyze_cases(results)
        assert str(aid) in report["non_discriminative_assertion_ids"]

    def test_discriminative_assertions_not_reported(self):
        aid = UUID(int=12)
        results = [
            CaseResult(
                case_id=UUID(int=1),
                assertion_grades=[AssertionGrade(assertion_id=aid, passed=True, evidence="ok")],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="without_skill",
            ),
            CaseResult(
                case_id=UUID(int=2),
                assertion_grades=[AssertionGrade(assertion_id=aid, passed=False, evidence="fail")],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="with_skill",
            ),
        ]
        report = analyze_cases(results)
        assert str(aid) not in report["non_discriminative_assertion_ids"]

    def test_high_variance_detected_when_stdev_exceeds_threshold(self):
        cid = UUID(int=42)
        results = [
            CaseResult(
                case_id=cid,
                assertion_grades=[
                    AssertionGrade(assertion_id=UUID(int=1), passed=True, evidence="ok"),
                    AssertionGrade(assertion_id=UUID(int=2), passed=False, evidence="fail"),
                    AssertionGrade(assertion_id=UUID(int=3), passed=True, evidence="ok"),
                    AssertionGrade(assertion_id=UUID(int=4), passed=False, evidence="fail"),
                ],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="without_skill",
            ),
        ]
        report = analyze_cases(results)
        assert str(cid) in report["high_variance_case_ids"]

    def test_low_variance_not_reported(self):
        cid = UUID(int=43)
        results = [
            CaseResult(
                case_id=cid,
                assertion_grades=[
                    AssertionGrade(assertion_id=UUID(int=1), passed=True, evidence="ok"),
                    AssertionGrade(assertion_id=UUID(int=2), passed=True, evidence="ok"),
                ],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="without_skill",
            ),
        ]
        report = analyze_cases(results)
        assert str(cid) not in report["high_variance_case_ids"]

    def test_single_assertion_never_high_variance(self):
        cid = UUID(int=44)
        results = [
            CaseResult(
                case_id=cid,
                assertion_grades=[AssertionGrade(assertion_id=UUID(int=1), passed=True, evidence="ok")],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="without_skill",
            ),
        ]
        report = analyze_cases(results)
        assert str(cid) not in report["high_variance_case_ids"]

    def test_both_keys_present_in_report(self):
        results = [
            CaseResult(
                case_id=UUID(int=1),
                assertion_grades=[AssertionGrade(assertion_id=UUID(int=1), passed=True, evidence="ok")],
                duration_ms=100, prompt_tokens=10, completion_tokens=20,
                tool_calls=0, errors=0, script_calls=0, configuration="without_skill",
            ),
        ]
        report = analyze_cases(results)
        assert "non_discriminative_assertion_ids" in report
        assert "high_variance_case_ids" in report


class TestMetricSummaryDataclass:
    def test_metric_summary_construction(self):
        s = MetricSummary(mean=1.5, minimum=0.5, maximum=2.5, stddev=0.8)
        assert s.mean == 1.5
        assert s.minimum == 0.5
        assert s.maximum == 2.5
        assert s.stddev == 0.8

    def test_benchmark_report_construction(self):
        report = BenchmarkReport(
            configurations=[{"kind": "without_skill"}],
            assertion_grades=[],
            high_variance_case_ids=["case-1"],
            non_discriminative_assertion_ids=["assert-1"],
            trade_offs=["Pass rate: 50.0%"],
            ordering="indeterminate",
        )
        assert report.ordering == "indeterminate"
        assert report.trade_offs == ["Pass rate: 50.0%"]


class TestCaseResultDataclass:
    def test_case_result_construction(self):
        grade = AssertionGrade(assertion_id=UUID(int=1), passed=True, evidence="ok")
        result = CaseResult(
            case_id=UUID(int=42),
            assertion_grades=[grade],
            duration_ms=200,
            prompt_tokens=15,
            completion_tokens=30,
            tool_calls=2,
            errors=0,
            script_calls=1,
            configuration="with_skill",
        )
        assert result.case_id == UUID(int=42)
        assert result.assertion_grades == [grade]
        assert result.duration_ms == 200
        assert result.configuration == "with_skill"

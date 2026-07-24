import math
import statistics
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from app.evaluator.grading import evaluate_assertion


@dataclass
class MetricSummary:
    mean: float
    minimum: float
    maximum: float
    stddev: float


@dataclass
class CaseResult:
    case_id: UUID
    assertion_grades: list
    duration_ms: int
    prompt_tokens: int
    completion_tokens: int
    tool_calls: int
    errors: int
    script_calls: int
    configuration: str


@dataclass
class BenchmarkReport:
    configurations: list[dict]
    assertion_grades: list
    high_variance_case_ids: list[str]
    non_discriminative_assertion_ids: list[str]
    trade_offs: list[str]
    ordering: str


def summarize(values: list[float]) -> MetricSummary:
    if not values:
        return MetricSummary(mean=0.0, minimum=0.0, maximum=0.0, stddev=0.0)
    return MetricSummary(
        mean=statistics.mean(values),
        minimum=min(values),
        maximum=max(values),
        stddev=statistics.pstdev(values) if len(values) > 1 else 0.0,
    )


def delta(candidate: MetricSummary, baseline: MetricSummary) -> MetricSummary:
    return MetricSummary(
        mean=candidate.mean - baseline.mean,
        minimum=candidate.minimum - baseline.minimum,
        maximum=candidate.maximum - baseline.maximum,
        stddev=candidate.stddev - baseline.stddev,
    )


def select_baseline(best_manifest: Any | None) -> dict:
    if best_manifest is None:
        return {"kind": "without_skill", "manifest": None}
    return {"kind": "with_skill", "manifest": best_manifest}


def analyze_cases(results: list[CaseResult]) -> dict:
    non_discriminative = []
    high_variance = []

    by_assertion: dict[str, list[bool]] = {}
    by_case: dict[str, list[float]] = {}

    for r in results:
        for g in r.assertion_grades:
            key = str(g.assertion_id)
            if key not in by_assertion:
                by_assertion[key] = []
            by_assertion[key].append(g.passed)
        by_case[str(r.case_id)] = by_case.get(str(r.case_id), []) + [1.0 if g.passed else 0.0 for g in r.assertion_grades]

    for aid, passes in by_assertion.items():
        if all(passes) or not any(passes):
            non_discriminative.append(aid)

    for cid, scores in by_case.items():
        if len(scores) > 1:
            if statistics.pstdev(scores) > 0.4:
                high_variance.append(cid)

    return {
        "non_discriminative_assertion_ids": non_discriminative,
        "high_variance_case_ids": high_variance,
    }


async def run_benchmark(
    eval_set: list[dict],
    executor: Any,
    configurations: list[dict],
    repetitions: int,
    blind_grader=None,
) -> BenchmarkReport:
    all_results: list[CaseResult] = []

    for case in eval_set:
        case_id = case.get("id", UUID(int=0))
        for config in configurations:
            for rep in range(repetitions):
                artifact = await executor.run_case(configuration=config, case=case, repetition=rep + 1)
                grades = [
                    evaluate_assertion(a, artifact.get("output", ""), artifact.get("toolNames", []), blind_grader)
                    for a in case.get("assertions", [])
                ]
                all_results.append(CaseResult(
                    case_id=case_id,
                    assertion_grades=grades,
                    duration_ms=artifact.get("metrics", {}).get("durationMs", 0),
                    prompt_tokens=artifact.get("metrics", {}).get("promptTokens", 0),
                    completion_tokens=artifact.get("metrics", {}).get("completionTokens", 0),
                    tool_calls=artifact.get("metrics", {}).get("toolCalls", 0),
                    errors=artifact.get("metrics", {}).get("errors", 0),
                    script_calls=artifact.get("scriptCalls", 0),
                    configuration=config.get("kind", "without_skill"),
                ))

    analysis = analyze_cases(all_results)
    total_grades = sum(len(r.assertion_grades) for r in all_results)
    pass_rate = sum(g.passed for r in all_results for g in r.assertion_grades) / max(total_grades, 1)

    return BenchmarkReport(
        configurations=configurations,
        assertion_grades=[g for r in all_results for g in r.assertion_grades],
        high_variance_case_ids=analysis["high_variance_case_ids"],
        non_discriminative_assertion_ids=analysis["non_discriminative_assertion_ids"],
        trade_offs=[f"Pass rate: {pass_rate:.1%}"],
        ordering="indeterminate",
    )

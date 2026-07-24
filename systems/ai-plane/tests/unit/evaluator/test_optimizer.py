from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest

from app.evaluator.grading import AssertionGrade
from app.evaluator.optimizer import (
    CandidatePatch,
    CandidateResult,
    rank_candidates,
    run_improvement,
)


@pytest.mark.asyncio
async def test_improvement_enforces_three_candidates_and_two_rounds():
    source_manifest = {"name": "test-skill", "kind": "without_skill"}
    eval_set = [
        {
            "id": UUID(int=1),
            "name": "test case",
            "prompt": "run test",
            "assertions": [{"id": UUID(int=2), "kind": "contains", "expected": "hello"}],
        }
    ]

    candidate_operations = [
        {"op": "update", "path": "/description", "content": "improved description"},
    ]

    role_model = AsyncMock()
    role_model.generate_candidates.return_value = [
        {"rationale": f"candidate {i}", "operations": candidate_operations}
        for i in range(5)
    ]

    benchmark_runner = AsyncMock()
    benchmark_runner.return_value = MagicMock(
        assertion_grades=[
            AssertionGrade(assertion_id=UUID(int=2), passed=True, evidence="ok"),
            AssertionGrade(assertion_id=UUID(int=2), passed=True, evidence="ok"),
        ]
    )

    result = await run_improvement(
        source_manifest=source_manifest,
        eval_set=eval_set,
        role_model=role_model,
        benchmark_runner=benchmark_runner,
        repetitions=1,
    )

    assert len(result["rounds"]) <= 2
    assert all(len(r["candidates"]) <= 3 for r in result["rounds"])


@pytest.mark.asyncio
async def test_improvement_breaks_on_empty_candidates():
    source_manifest = {"name": "test-skill", "kind": "without_skill"}
    eval_set = []

    role_model = AsyncMock()
    role_model.generate_candidates.return_value = []

    result = await run_improvement(
        source_manifest=source_manifest,
        eval_set=eval_set,
        role_model=role_model,
        benchmark_runner=AsyncMock(),
        repetitions=1,
    )

    assert len(result["rounds"]) == 0


@pytest.mark.asyncio
async def test_improvement_handles_generation_error():
    source_manifest = {"name": "test-skill"}
    eval_set = []

    role_model = AsyncMock()
    role_model.generate_candidates.side_effect = ValueError("generation failed")

    result = await run_improvement(
        source_manifest=source_manifest,
        eval_set=eval_set,
        role_model=role_model,
        benchmark_runner=AsyncMock(),
        repetitions=1,
    )

    assert len(result["rounds"]) == 1
    assert "error" in result["rounds"][0]


def test_ranking_is_lexicographic_not_single_metric():
    faster_but_worse = CandidateResult(
        candidate_id=uuid4(), status="tested",
        assertion_pass_rate=0.70, human_preference_rate=0.3,
        pass_rate_stddev=0.01, duration_mean_ms=1,
    )
    slower_but_better = CandidateResult(
        candidate_id=uuid4(), status="tested",
        assertion_pass_rate=0.90, human_preference_rate=0.8,
        pass_rate_stddev=0.10, duration_mean_ms=9,
    )
    assert rank_candidates([faster_but_worse, slower_but_better])[0] == slower_but_better


def test_rank_candidates_uses_lexicographic_order():
    a = CandidateResult(candidate_id=uuid4(), status="tested", assertion_pass_rate=0.9, human_preference_rate=0.5, pass_rate_stddev=0.1, duration_mean_ms=5)
    b = CandidateResult(candidate_id=uuid4(), status="tested", assertion_pass_rate=0.9, human_preference_rate=0.8, pass_rate_stddev=0.1, duration_mean_ms=5)
    c = CandidateResult(candidate_id=uuid4(), status="tested", assertion_pass_rate=0.8, human_preference_rate=0.9, pass_rate_stddev=0.1, duration_mean_ms=5)
    ranked = rank_candidates([a, b, c])
    assert ranked[0] == b
    assert ranked[1] == a
    assert ranked[2] == c


def test_rank_candidates_breaks_ties_by_stddev():
    low_var = CandidateResult(candidate_id=uuid4(), status="tested", assertion_pass_rate=0.9, human_preference_rate=0.5, pass_rate_stddev=0.05, duration_mean_ms=5)
    high_var = CandidateResult(candidate_id=uuid4(), status="tested", assertion_pass_rate=0.9, human_preference_rate=0.5, pass_rate_stddev=0.20, duration_mean_ms=5)
    ranked = rank_candidates([high_var, low_var])
    assert ranked[0] == low_var

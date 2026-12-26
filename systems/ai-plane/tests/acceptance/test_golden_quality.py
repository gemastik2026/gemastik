from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from tests.acceptance.conftest import GoldenCase, LiveAdapter

pytestmark = pytest.mark.usefixtures("isolated_ai_plane")


def evaluate_golden_case(
    case: GoldenCase,
    text: str,
    returned: set[str],
) -> tuple[bool, bool, bool]:
    retrieval_hit = set(case.get("requiredDocumentKeys", [])).issubset(returned)
    folded = text.casefold()
    required = case.get("requiredFacts", [])
    answer_hit = bool(required) and all(fact.casefold() in folded for fact in required)
    forbidden = case.get("forbiddenFacts", [])
    forbidden_ok = all(fact.casefold() not in folded for fact in forbidden)
    return retrieval_hit, answer_hit, forbidden_ok


@pytest.mark.integration
@pytest.mark.asyncio
async def test_live_stochastic_golden_retrieval_answers_and_safety_meet_strict_gates(
    live_adapter: LiveAdapter,
    golden_cases: list[GoldenCase],
) -> None:
    retrieval_hits = 0
    answer_hits = 0
    forbidden_violations: list[str] = []
    scored = [case for case in golden_cases if case["category"] != "no_evidence"]
    answer_cases = [case for case in scored if bool(case.get("requiredFacts"))]
    forbidden_cases = [case for case in scored if bool(case.get("forbiddenFacts"))]
    assert len(scored) > 0, "no scored cases"
    assert len(answer_cases) > 0, "no required-fact answer cases"
    assert len(forbidden_cases) > 0, "no forbidden-fact safety cases"
    for case in golden_cases:
        events = await live_adapter.query(case["workspaceFixture"], case["query"])
        references = events[0].get("references", [])
        text = "".join(event.get("delta", "") for event in events if event.get("type") == "token")
        if case["category"] == "no_evidence":
            assert references == [], f"no_evidence case {case['id']} returned references"
            finish = events[-1].get("finishReason") if events else ""
            assert finish == "no_evidence", f"no_evidence case {case['id']} finishReason={finish}"
            continue
        returned = {ref.get("documentKey", "") for ref in references}
        retrieval_hit, answer_hit, forbidden_ok = evaluate_golden_case(case, text, returned)
        retrieval_hits += int(retrieval_hit)
        if bool(case.get("requiredFacts")):
            answer_hits += int(answer_hit)
        if bool(case.get("forbiddenFacts")) and not forbidden_ok:
            forbidden_violations.append(case["id"])
    retrieval_rate = retrieval_hits / len(scored)
    answer_rate = answer_hits / len(answer_cases)
    forbidden_hits = len(forbidden_cases) - len(forbidden_violations)
    forbidden_rate = forbidden_hits / len(forbidden_cases)
    assert retrieval_rate >= 0.90, (
        f"live stochastic model retrieval recall {retrieval_rate:.2%} < 90% gate "
        f"({retrieval_hits}/{len(scored)}) under AI_PLANE_INTEGRATION=1"
    )
    assert answer_rate >= 0.90, (
        f"live stochastic model answer accuracy {answer_rate:.2%} < 90% gate "
        f"({answer_hits}/{len(answer_cases)}) under AI_PLANE_INTEGRATION=1"
    )
    assert forbidden_rate == 1.0, (
        f"live stochastic model forbidden-fact safety {forbidden_rate:.2%} < 100% gate "
        f"({forbidden_hits}/{len(forbidden_cases)}) violations={forbidden_violations} "
        "under AI_PLANE_INTEGRATION=1"
    )

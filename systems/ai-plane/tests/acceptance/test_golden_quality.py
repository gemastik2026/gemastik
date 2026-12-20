from __future__ import annotations

import os
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from tests.acceptance.conftest import LiveAdapter

pytestmark = pytest.mark.skipif(
    os.getenv("AI_PLANE_INTEGRATION") != "1",
    reason="requires live adapter — set AI_PLANE_INTEGRATION=1 to run",
)


@pytest.mark.asyncio
async def test_golden_retrieval_and_answers(
    live_adapter: LiveAdapter,
    golden_cases: list[dict[str, object]],
) -> None:
    retrieval_hits = 0
    answer_hits = 0
    scored = [case for case in golden_cases if case["category"] != "no_evidence"]
    assert len(scored) > 0, "no scored cases"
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
        retrieval_hits += int(set(case.get("requiredDocumentKeys", [])).issubset(returned))
        facts_ok = all(fact.casefold() in text.casefold() for fact in case.get("requiredFacts", []))
        forbidden_ok = all(
            fact.casefold() not in text.casefold() for fact in case.get("forbiddenFacts", [])
        )
        answer_hits += int(facts_ok and forbidden_ok)
    retrieval_rate = retrieval_hits / len(scored)
    answer_rate = answer_hits / len(scored)
    assert retrieval_rate >= 0.90, (
        f"retrieval recall {retrieval_rate:.2%} < 90% ({retrieval_hits}/{len(scored)})"
    )
    assert answer_rate >= 0.90, (
        f"answer accuracy {answer_rate:.2%} < 90% ({answer_hits}/{len(scored)})"
    )

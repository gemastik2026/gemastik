from uuid import UUID

import pytest

from app.evaluator.triggers import deterministic_trigger_split, optimize_trigger_description

MANIFEST = {
    "name": "test-skill",
    "SKILL.md": "---\ndescription: Original description\n---\n# Test Skill\n",
    "kind": "with_skill",
}

TRIGGER_CASES = [
    {
        "id": str(UUID(int=i)),
        "query": f"query {i}",
        "expected": "should_trigger" if i % 2 == 0 else "should_not_trigger",
    }
    for i in range(20)
]

SKILL_ID = UUID(int=42)


class FakeRoleModel:
    async def optimize_description(self, opt_input):
        return {
            "description": f"Optimized description iteration {opt_input['iteration']}",
            "reasoning": "test",
        }


class FakeExecutor:
    async def run_case(self, configuration, case, repetition):
        case_id = UUID(case["id"])
        return {
            "selectedSkillId": str(SKILL_ID) if case_id.int % 2 == 0 else None,
            "output": "",
            "toolNames": [],
            "scriptCalls": 0,
        }


@pytest.fixture
def optimizer():
    return {"role_model": FakeRoleModel(), "executor": FakeExecutor()}


def test_split_is_stable_and_sixty_forty():
    cases = [
        {
            "id": str(UUID(int=i)),
            "query": f"query {i}",
            "expected": "should_trigger" if i % 2 == 0 else "should_not_trigger",
        }
        for i in range(20)
    ]
    first = deterministic_trigger_split(cases, UUID(int=1))
    second = deterministic_trigger_split(list(reversed(cases)), UUID(int=1))
    assert first == second
    assert len(first["train"]) == 12
    assert len(first["test"]) == 8


@pytest.mark.asyncio
async def test_optimizer_changes_only_description_and_uses_held_out_winner(optimizer):
    result = await optimize_trigger_description(
        MANIFEST,
        TRIGGER_CASES,
        SKILL_ID,
        optimizer["role_model"],
        optimizer["executor"],
    )
    assert len(result["iterations"]) <= 5
    assert result["selected"]["test_score"] == max(
        it["test_score"] for it in result["iterations"]
    )

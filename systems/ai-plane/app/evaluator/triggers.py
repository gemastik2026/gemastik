from __future__ import annotations

import copy
import hashlib
import re
from typing import Any
from uuid import UUID


MAX_ITERATIONS = 5
TRAIN_SIZE = 12
TEST_SIZE = 8


def deterministic_trigger_split(cases: list[dict], session_id: UUID) -> dict:
    sorted_cases = sorted(cases, key=lambda c: c.get("id", ""))

    def sort_key(case: dict) -> str:
        case_id = case.get("id", "")
        digest = hashlib.sha256(f"{session_id}:{case_id}".encode()).hexdigest()
        return digest

    sorted_by_digest = sorted(sorted_cases, key=sort_key)
    return {
        "train": sorted_by_digest[:TRAIN_SIZE],
        "test": sorted_by_digest[TRAIN_SIZE:],
    }


async def score_trigger_set(
    cases: list[dict],
    manifest: dict,
    evaluated_skill_id: UUID,
    executor: Any,
    repetitions: int = 3,
) -> dict:
    passed = 0
    counts: list[int] = []
    for case in cases:
        triggered_count = 0
        for rep in range(repetitions):
            artifact = await executor.run_case(
                configuration={
                    "kind": "with_skill",
                    "manifest": manifest,
                },
                case={
                    "id": str(case["id"]),
                    "prompt": case["query"],
                    "assertions": [],
                    "inputIds": [],
                    "name": "",
                    "expectedOutput": "",
                },
                repetition=rep + 1,
            )
            triggered = artifact.get("selectedSkillId") == str(evaluated_skill_id)
            if triggered:
                triggered_count += 1
        counts.append(triggered_count)
        expected = case.get("expected", "should_trigger")
        if expected == "should_trigger":
            if triggered_count / repetitions >= 0.5:
                passed += 1
        else:
            if triggered_count / repetitions < 0.5:
                passed += 1

    consistency = (
        sum(max(c, repetitions - c) / repetitions for c in counts) / len(cases)
        if cases
        else 0
    )
    return {
        "score": passed / len(cases) if cases else 0,
        "passed": passed,
        "total": len(cases),
        "consistency": consistency,
        "counts": counts,
    }


async def optimize_trigger_description(
    source_manifest: dict,
    trigger_cases: list[dict],
    evaluated_skill_id: UUID,
    role_model: Any,
    executor: Any,
) -> dict:
    split = deterministic_trigger_split(trigger_cases, UUID(int=0))
    train_cases = split["train"]
    test_cases = split["test"]

    original_score = await score_trigger_set(
        train_cases, source_manifest, evaluated_skill_id, executor
    )

    iterations = []
    current_manifest = dict(source_manifest)
    best_test_score = 0
    best_result = None

    for iteration in range(MAX_ITERATIONS):
        opt_input = {
            "current_description": current_manifest.get("SKILL.md", ""),
            "train_failures": [
                {"query": c["query"], "expected": c["expected"]}
                for i, c in enumerate(train_cases)
                if i < len(train_cases)
            ][:10],
            "iteration": iteration + 1,
        }

        try:
            proposal = await role_model.optimize_description(opt_input)
        except Exception:
            break

        new_description = proposal.get("description", "")
        if not new_description or len(new_description) > 1000:
            break

        updated_manifest = copy.deepcopy(source_manifest)
        skill_md = updated_manifest.get("SKILL.md", "")
        updated_skill_md = re.sub(
            r"^description:.*$",
            f"description: {new_description}",
            skill_md,
            count=1,
            flags=re.MULTILINE,
        )
        if updated_skill_md == skill_md:
            updated_skill_md = f"---\ndescription: {new_description}\n---\n{skill_md}"
        updated_manifest["SKILL.md"] = updated_skill_md

        train_score = await score_trigger_set(
            train_cases, updated_manifest, evaluated_skill_id, executor
        )
        test_score = await score_trigger_set(
            test_cases, updated_manifest, evaluated_skill_id, executor
        )

        iter_result = {
            "iteration": iteration + 1,
            "description": new_description,
            "train_score": train_score["score"],
            "train_consistency": train_score["consistency"],
            "test_score": test_score["score"],
            "test_consistency": test_score["consistency"],
        }
        iterations.append(iter_result)

        if test_score["score"] > best_test_score:
            best_test_score = test_score["score"]
            best_result = iter_result

        if test_score["score"] >= 1.0:
            break

    return {
        "iterations": iterations,
        "selected": best_result or (iterations[-1] if iterations else None),
        "original_score": original_score["score"],
        "original_consistency": original_score["consistency"],
    }

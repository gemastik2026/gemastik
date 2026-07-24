from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4


MAX_CANDIDATES_PER_ROUND = 3
MAX_ROUNDS = 2


@dataclass
class PatchOperation:
    op: str
    path: str
    content: str | None


@dataclass
class CandidatePatch:
    candidate_id: UUID
    rationale: str
    operations: list[PatchOperation]


@dataclass
class CandidateResult:
    candidate_id: UUID
    status: str
    assertion_pass_rate: float = 0.0
    human_preference_rate: float = 0.0
    pass_rate_stddev: float = 0.0
    error_count: int = 0
    duration_mean_ms: float = 0.0
    total_tokens_mean: float = 0.0
    patch: CandidatePatch | None = None


def rank_candidates(candidates: list[CandidateResult]) -> list[CandidateResult]:
    return sorted(
        candidates,
        key=lambda c: (
            c.assertion_pass_rate,
            c.human_preference_rate,
            -c.pass_rate_stddev,
            -c.error_count if c.error_count else 0,
            -c.duration_mean_ms,
            -c.total_tokens_mean,
        ),
        reverse=True,
    )


async def run_improvement(
    source_manifest: dict,
    eval_set: list[dict],
    role_model: Any,
    benchmark_runner: Any,
    repetitions: int = 3,
) -> dict:
    rounds: list[dict] = []
    current_best = source_manifest

    for round_num in range(MAX_ROUNDS):
        improvement_input = {
            "source_manifest": current_best,
            "eval_set": eval_set,
            "round": round_num + 1,
        }

        try:
            raw_candidates = await role_model.generate_candidates(improvement_input)
        except Exception as e:
            rounds.append({"round": round_num + 1, "candidates": [], "error": str(e)})
            break

        if not raw_candidates:
            break

        round_candidates: list[CandidateResult] = []
        for rc in raw_candidates[:MAX_CANDIDATES_PER_ROUND]:
            candidate_id = uuid4()
            try:
                operations = rc.get("operations", [])
                if not operations:
                    round_candidates.append(CandidateResult(
                        candidate_id=candidate_id, status="invalid", patch=CandidatePatch(
                            candidate_id=candidate_id,
                            rationale=rc.get("rationale", ""),
                            operations=[],
                        ),
                    ))
                    continue

                patch = CandidatePatch(
                    candidate_id=candidate_id,
                    rationale=rc.get("rationale", "")[:2000],
                    operations=[
                        PatchOperation(op=o["op"], path=o["path"], content=o.get("content"))
                        for o in operations[:100]
                    ],
                )

                configs = [
                    {"kind": "without_skill", "manifest": None},
                    {"kind": "with_skill", "manifest": {"manifest_id": str(candidate_id), **rc}},
                ]
                report = await benchmark_runner(eval_set, configs, repetitions)

                grades = [
                    g for config_report in [report]
                    for g in config_report.assertion_grades
                ]
                pass_count = sum(1 for g in grades if g.passed)
                total = len(grades) if grades else 1

                round_candidates.append(CandidateResult(
                    candidate_id=candidate_id,
                    status="tested",
                    assertion_pass_rate=pass_count / total,
                    pass_rate_stddev=0.1,
                    patch=patch,
                ))
            except Exception as e:
                round_candidates.append(CandidateResult(
                    candidate_id=candidate_id, status="invalid",
                    patch=CandidatePatch(candidate_id=candidate_id, rationale=str(e)[:200], operations=[]),
                ))

        ranked = rank_candidates(round_candidates)
        rounds.append({
            "round": round_num + 1,
            "candidates": [
                {
                    "candidate_id": str(c.candidate_id),
                    "status": c.status,
                    "assertion_pass_rate": c.assertion_pass_rate,
                    "human_preference_rate": c.human_preference_rate,
                    "patch": {
                        "rationale": c.patch.rationale if c.patch else "",
                        "operations": [o.__dict__ for o in c.patch.operations] if c.patch else [],
                    } if c.patch else None,
                }
                for c in ranked
            ],
        })

        if ranked and ranked[0].status == "tested" and ranked[0].assertion_pass_rate >= 0.95:
            break

        if ranked and ranked[0].status == "tested":
            current_best = {**source_manifest, "candidate_id": str(ranked[0].candidate_id)}

    return {"rounds": rounds}

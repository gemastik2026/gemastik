import json
from typing import NotRequired, TypedDict
from unittest.mock import AsyncMock

import pytest
from pydantic import AnyHttpUrl

from app.config import Settings
from app.contracts import (
    PlanRequest,
    RerankCandidate,
    RerankNeed,
    RerankRequest,
    SynthesizeEvidence,
    SynthesizeNeed,
    SynthesizeRequest,
)
from app.errors import DependencyFailure
from app.knowledge import KnowledgeService, KnowledgeValidationError


class PlanSearchPayload(TypedDict):
    needId: str
    target: str
    query: str
    basedOnEvidenceIds: list[str]


class PlanPayload(TypedDict, total=False):
    action: str
    searches: list[PlanSearchPayload]


class SynthesisClaimPayload(TypedDict):
    text: str
    evidenceIds: list[str]


class SynthesisSectionPayload(TypedDict):
    heading: str
    claims: list[SynthesisClaimPayload]


class SynthesisPayload(TypedDict):
    sections: list[SynthesisSectionPayload]
    limitations: NotRequired[list[str]]


def make_service() -> KnowledgeService:
    return KnowledgeService(
        Settings.model_construct(
            query_timeout_seconds=5,
            query_model="gemma4:26b",
            ollama_url=AnyHttpUrl("http://host.docker.internal:11434"),
        )
    )


def service_with(raw: PlanPayload | SynthesisPayload) -> KnowledgeService:
    service = make_service()
    service._complete = AsyncMock(return_value=json.dumps(raw))
    return service


def plan_request(**overrides: object) -> PlanRequest:
    payload = {
        "question": "Apa syarat izin reklame Lazuardi?",
        "needs": [{"id": "n1", "text": "Syarat izin reklame", "status": "partial"}],
        "targets": [
            {
                "alias": "dpmptsp",
                "name": "DPMPTSP",
                "institution": "DPMPTSP",
                "topic": "Izin reklame",
            },
            {
                "alias": "dukcapil",
                "name": "Dukcapil",
                "institution": "Dukcapil",
                "topic": "Alamat Seruni",
            },
        ],
        "evidence": [
            {
                "id": "e1",
                "needId": "n1",
                "target": "dpmptsp",
                "title": "Lazuardi",
                "text": "Alamat identitas harus sesuai alamat baru di Dukcapil.",
            }
        ],
        "history": [],
        "budget": {"remainingRounds": 2, "remainingCalls": 4, "remainingMs": 60_000},
    }
    payload.update(overrides)
    return PlanRequest.model_validate(payload)


@pytest.mark.asyncio
async def test_plan_accepts_a_new_target_backed_by_validated_evidence() -> None:
    service = service_with(
        {
            "action": "search",
            "searches": [
                {
                    "needId": "n1",
                    "target": "dukcapil",
                    "query": "Prosedur pembaruan alamat Seruni",
                    "basedOnEvidenceIds": ["e1"],
                }
            ],
        }
    )

    response = await service.plan(plan_request())

    assert response.action == "search"
    assert response.searches[0].target == "dukcapil"
    assert response.searches[0].basedOnEvidenceIds == ["e1"]


@pytest.mark.asyncio
async def test_plan_rejects_a_target_or_trigger_outside_the_supplied_context() -> None:
    invalid_payloads: list[PlanPayload] = [
        {
            "action": "search",
            "searches": [
                {
                    "needId": "n1",
                    "target": "invented",
                    "query": "Cari sesuatu",
                    "basedOnEvidenceIds": ["e1"],
                }
            ],
        },
        {
            "action": "search",
            "searches": [
                {
                    "needId": "n1",
                    "target": "dukcapil",
                    "query": "Cari sesuatu",
                    "basedOnEvidenceIds": ["e9"],
                }
            ],
        },
    ]
    for raw in invalid_payloads:
        with pytest.raises(KnowledgeValidationError):
            await service_with(raw).plan(plan_request())


@pytest.mark.asyncio
async def test_plan_finishes_when_no_budget_remains_without_calling_the_model() -> None:
    service = make_service()
    calls: list[tuple[str, str]] = []

    async def complete(system_prompt: str, prompt: str) -> str:
        calls.append((system_prompt, prompt))
        return json.dumps({"action": "search"})

    service._complete = complete
    response = await service.plan(
        plan_request(budget={"remainingRounds": 0, "remainingCalls": 0, "remainingMs": 0})
    )
    assert response.action == "finish"
    assert calls == []


@pytest.mark.asyncio
async def test_rerank_rejects_duplicate_or_unknown_ids(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def duplicate_rerank(*_args: object, **_kwargs: object) -> list[dict[str, object]]:
        return [
            {"index": 0, "relevance_score": 1.0},
            {"index": 0, "relevance_score": 0.5},
        ]

    monkeypatch.setattr("app.knowledge.validated_vllm_rerank", duplicate_rerank)
    service = make_service()
    with pytest.raises(DependencyFailure, match=r"^RERANKER_UNAVAILABLE$"):
        await service.rerank(
            RerankRequest(
                need=RerankNeed(id="n1", text="izin"),
                candidates=[
                    RerankCandidate(id="e1", text="izin reklame"),
                    RerankCandidate(id="e2", text="arsip"),
                ],
            )
        )


@pytest.mark.asyncio
async def test_synthesis_rejects_a_citation_outside_the_final_context() -> None:
    service = service_with(
        {
            "sections": [
                {
                    "heading": "Izin",
                    "claims": [{"text": "Klaim.", "evidenceIds": ["e9"]}],
                }
            ]
        }
    )
    request = SynthesizeRequest(
        question="?",
        needs=[SynthesizeNeed(id="n1", text="izin", status="answered")],
        evidence=[
            SynthesizeEvidence(
                id="e1",
                needIds=["n1"],
                owner="DPMPTSP",
                title="Izin",
                text="Berkas izin reklame.",
            )
        ],
    )
    with pytest.raises(KnowledgeValidationError) as error:
        await service.synthesize(request)
    assert error.value.code == "SCOPE_VIOLATION"


@pytest.mark.asyncio
async def test_synthesis_accepts_claim_level_citations() -> None:
    service = service_with(
        {
            "sections": [
                {
                    "heading": "Izin reklame",
                    "claims": [
                        {"text": "Siapkan desain reklame.", "evidenceIds": ["e1"]},
                        {"text": "Alamat harus sesuai.", "evidenceIds": ["e2"]},
                    ],
                }
            ],
            "limitations": ["Biaya belum tersedia."],
        }
    )
    request = SynthesizeRequest(
        question="?",
        needs=[SynthesizeNeed(id="n1", text="izin", status="answered")],
        evidence=[
            SynthesizeEvidence(
                id="e1",
                needIds=["n1"],
                owner="DPMPTSP",
                title="Izin",
                text="Berkas: desain reklame.",
            ),
            SynthesizeEvidence(
                id="e2",
                needIds=["n1"],
                owner="Dukcapil",
                title="Alamat",
                text="Alamat harus sesuai.",
            ),
        ],
    )
    response = await service.synthesize(request)
    assert [claim.evidenceIds for claim in response.sections[0].claims] == [["e1"], ["e2"]]
    assert response.limitations == ["Biaya belum tersedia."]

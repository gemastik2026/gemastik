import json
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from app.evaluator.contracts import EvalCase
from app.evaluator.roles import RoleModel

MANIFEST = {
    "name": "test-skill",
    "description": "A skill for testing",
    "triggers": ["test"],
    "scripts": {"main.py": "print('hello')"},
    "kind": "without_skill",
}

GRADE_INPUT = {
    "prompt": "What is the capital of France?",
    "response": "The capital of France is Paris.",
    "expected": "Paris",
}


class FakeLeaseCoordinator:
    @asynccontextmanager
    async def acquire(self, workload, owner_id):
        yield


class FakeOllamaClient:
    def __init__(self):
        self.last_request = None
        self._response_data = {"response": '{"cases": []}'}

    @property
    def response(self):
        return self._response_data

    @response.setter
    def response(self, value):
        self._response_data = value

    async def post(self, url, **kwargs):
        self.last_request = kwargs.get("json", {})
        return _FakeResponse(self._response_data)


class _FakeResponse:
    def __init__(self, data):
        self._data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self._data


@pytest.fixture
def fake_ollama():
    return FakeOllamaClient()


def fake_leases():
    return FakeLeaseCoordinator()


@pytest.mark.asyncio
async def test_grader_prompt_has_no_labels_generator_transcript_or_tools(fake_ollama):
    fake_ollama.response = {
        "response": json.dumps({
            "score": 0.95,
            "reasoning": "Good response.",
        })
    }
    model = RoleModel(fake_ollama, fake_leases())
    await model.grade_artifact(GRADE_INPUT)
    sent = fake_ollama.last_request
    assert sent["model"] == "gemma4:31b"
    serialized = json.dumps(sent)
    assert "baseline" not in serialized.lower()
    assert "candidate" not in serialized.lower()
    assert "generator_transcript" not in serialized


@pytest.mark.asyncio
async def test_invalid_structured_output_fails_without_free_text_fallback(fake_ollama):
    fake_ollama.response = {"response": '{"unexpected":true}'}
    with pytest.raises(ValueError, match="ROLE_OUTPUT_INVALID"):
        await RoleModel(fake_ollama, fake_leases()).generate_eval_set(MANIFEST)


@pytest.mark.asyncio
async def test_generate_eval_set_returns_parsed_cases(fake_ollama):
    fake_ollama.response = {
        "response": json.dumps({
            "cases": [
                {
                    "id": "00000000-0000-0000-0000-000000000001",
                    "name": "test case",
                    "prompt": "run test",
                    "expectedOutput": "",
                    "inputIds": [],
                    "assertions": [
                        {
                            "id": "00000000-0000-0000-0000-000000000002",
                            "kind": "contains",
                            "expected": "hello",
                        }
                    ],
                }
            ]
        })
    }
    cases = await RoleModel(fake_ollama, fake_leases()).generate_eval_set(MANIFEST)
    assert len(cases) == 1
    assert cases[0]["name"] == "test case"


@pytest.mark.asyncio
async def test_grade_artifact_returns_grading_result(fake_ollama):
    fake_ollama.response = {
        "response": json.dumps({
            "score": 0.95,
            "reasoning": "The response matches the expected output.",
        })
    }
    result = await RoleModel(fake_ollama, fake_leases()).grade_artifact(GRADE_INPUT)
    assert result["score"] == 0.95
    assert "reasoning" in result


@pytest.mark.asyncio
async def test_ollama_transport_failure_raises(fake_ollama):
    real_post = fake_ollama.post

    async def failing_post(url, **kwargs):
        raise httpx.TransportError("connection refused")

    fake_ollama.post = failing_post
    with pytest.raises(httpx.TransportError):
        await RoleModel(fake_ollama, fake_leases()).generate_eval_set(MANIFEST)
    fake_ollama.post = real_post


@pytest.mark.asyncio
async def test_analyze_benchmark_returns_analysis(fake_ollama):
    fake_ollama.response = {
        "response": json.dumps({
            "preferred": "A",
            "confidence": 0.85,
            "reasoning": "Configuration A performed better.",
        })
    }
    result = await RoleModel(fake_ollama, fake_leases()).analyze_benchmark({"results": []})
    assert result["preferred"] == "A"
    assert result["confidence"] == 0.85


@pytest.mark.asyncio
async def test_generate_candidates_returns_list(fake_ollama):
    fake_ollama.response = {
        "response": json.dumps({
            "candidates": [
                {
                    "description": "Improve error handling",
                    "changes": ["Add try/except blocks"],
                }
            ]
        })
    }
    candidates = await RoleModel(fake_ollama, fake_leases()).generate_candidates({"benchmark": {}})
    assert len(candidates) == 1
    assert candidates[0]["description"] == "Improve error handling"


@pytest.mark.asyncio
async def test_optimize_description_returns_proposal(fake_ollama):
    fake_ollama.response = {
        "response": json.dumps({
            "description": "Improved trigger description",
            "reasoning": "This matches user intent better.",
        })
    }
    result = await RoleModel(fake_ollama, fake_leases()).optimize_description({"current": "test"})
    assert result["description"] == "Improved trigger description"
    assert "reasoning" in result

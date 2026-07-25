import json
from uuid import uuid4

from pydantic import ValidationError

from app.evaluator.contracts import (
    BenchmarkAnalysis,
    CandidateBatch,
    DescriptionProposal,
    GradingResult,
    StrictModel,
    SuggestedEvalSet,
)


class RoleModel:
    def __init__(self, ollama_client, lease_coordinator, model: str = "gemma4:31b"):
        self._ollama = ollama_client
        self._leases = lease_coordinator
        self._model = model

    async def _call(self, system_prompt: str, user_prompt: str, schema: type[StrictModel]) -> StrictModel:
        payload = {
            "model": self._model,
            "system": system_prompt,
            "prompt": user_prompt,
            "stream": False,
            "format": schema.model_json_schema(),
            "options": {"temperature": 0.1},
        }
        async with self._leases.acquire("evaluation", uuid4()):
            response = await self._ollama.post("/api/generate", json=payload)
        response.raise_for_status()
        data = response.json()
        raw = data.get("response", "")
        try:
            parsed = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            raise ValueError("ROLE_OUTPUT_INVALID")
        try:
            return schema.model_validate(parsed)
        except ValidationError:
            raise ValueError("ROLE_OUTPUT_INVALID")

    async def generate_eval_set(self, manifest: dict) -> list[dict]:
        from app.evaluator.prompts import EVAL_SET_GENERATOR_PROMPT

        prompt = f"Generate evaluation cases for skill: {json.dumps(manifest)[:2000]}"
        result = await self._call(EVAL_SET_GENERATOR_PROMPT, prompt, SuggestedEvalSet)
        return [case.model_dump(mode="json") for case in result.cases]

    async def grade_artifact(self, grading_input: dict) -> dict:
        from app.evaluator.prompts import GRADER_PROMPT

        result = await self._call(GRADER_PROMPT, json.dumps(grading_input), GradingResult)
        return result.model_dump(mode="json")

    async def analyze_benchmark(self, analysis_input: dict) -> dict:
        from app.evaluator.prompts import ANALYZER_PROMPT

        result = await self._call(ANALYZER_PROMPT, json.dumps(analysis_input), BenchmarkAnalysis)
        return result.model_dump(mode="json")

    async def generate_candidates(self, improvement_input: dict) -> list[dict]:
        from app.evaluator.prompts import CANDIDATE_GENERATOR_PROMPT

        result = await self._call(CANDIDATE_GENERATOR_PROMPT, json.dumps(improvement_input), CandidateBatch)
        return [c.model_dump(mode="json") for c in result.candidates]

    async def optimize_description(self, optimization_input: dict) -> dict:
        from app.evaluator.prompts import DESCRIPTION_OPTIMIZER_PROMPT

        result = await self._call(DESCRIPTION_OPTIMIZER_PROMPT, json.dumps(optimization_input), DescriptionProposal)
        return result.model_dump(mode="json")

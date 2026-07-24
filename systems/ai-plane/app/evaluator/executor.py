from __future__ import annotations

from uuid import UUID


class EvaluationExecutor:
    def __init__(self, platform, sandbox_runner, max_steps: int = 32) -> None:
        self._platform = platform
        self._sandbox = sandbox_runner
        self._max_steps = max_steps

    async def run_case(
        self,
        configuration: dict,
        case: dict,
        repetition: int,
    ) -> dict:
        turn = {
            "sessionId": "",
            "runId": str(UUID(int=0)),
            "caseId": case.get("id", ""),
            "repetition": repetition,
            "configuration": configuration,
            "prompt": case.get("prompt", ""),
            "inputIds": case.get("inputIds", []),
            "seed": None,
            "history": [],
            "toolResult": None,
        }

        script_calls = 0

        for step in range(self._max_steps):
            response = await self._platform.run_turn(turn)

            if response.get("type") == "assistant_completed":
                output = response.get("output", {})
                output["scriptCalls"] = script_calls
                output["metrics"] = response.get("metrics", {})
                return output

            elif response.get("type") == "script_requested":
                request = response.get("request", {})
                script_path = request.get("scriptPath", "")
                runtime = request.get("runtime", "python3")
                arguments = request.get("arguments", [])

                argv = [runtime, script_path] + arguments
                try:
                    result = await self._sandbox.run(
                        argv,
                        package_dir="/skill",
                        input_dir="/inputs",
                        output_dir="/output",
                    )
                    turn["toolResult"] = {
                        "type": "script_result",
                        "requestId": request.get("requestId", ""),
                        "exitCode": result.get("exitCode", 0),
                        "stdout": result.get("stdout", ""),
                        "stderr": result.get("stderr", ""),
                    }
                except Exception as e:
                    turn["toolResult"] = {
                        "type": "script_result",
                        "requestId": request.get("requestId", ""),
                        "exitCode": -1,
                        "stdout": "",
                        "stderr": str(e),
                    }
                script_calls += 1

            elif response.get("type") == "mcp_requested":
                request = response.get("request", {})
                mcp_result = await self._platform.run_mcp(request)
                turn["toolResult"] = mcp_result

            else:
                raise ValueError(f"UNKNOWN_TURN_RESPONSE: {response.get('type')}")

        raise ValueError("TURN_STEP_LIMIT")

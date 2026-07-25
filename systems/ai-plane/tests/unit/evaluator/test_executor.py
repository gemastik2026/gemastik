from uuid import UUID
import pytest

from app.evaluator.executor import EvaluationExecutor


@pytest.mark.asyncio
async def test_script_request_is_local_and_result_returns_to_turn():
    class FakePlatform:
        def __init__(self):
            self.turn_requests = []
            self.responses = []

        async def run_turn(self, turn):
            self.turn_requests.append(turn)
            return self.responses.pop(0)

        async def run_mcp(self, request):
            return {"type": "tool_completed", "result": "ok"}

    class FakeSandbox:
        def __init__(self):
            self.last_environment = {}

        async def run(self, argv, package_dir, input_dir, output_dir, limits=None):
            self.last_environment["callbackToken"] = "test"
            return {"exitCode": 0, "stdout": "ok", "stderr": ""}

    fake_platform = FakePlatform()
    fake_platform.responses = [
        {
            "type": "script_requested",
            "request": {
                "requestId": str(UUID(int=5)),
                "runtime": "python3",
                "scriptPath": "scripts/summarize.py",
                "arguments": [],
                "inputIds": [],
            },
        },
        {
            "type": "assistant_completed",
            "output": {
                "output": "done",
                "toolNames": [],
                "scriptCalls": 0,
                "selectedSkillId": None,
            },
            "metrics": {
                "durationMs": 100,
                "promptTokens": 10,
                "completionTokens": 20,
                "toolCalls": 0,
                "errors": 0,
            },
        },
    ]
    executor = EvaluationExecutor(fake_platform, FakeSandbox())
    artifact = await executor.run_case(
        configuration={"kind": "without_skill", "manifest": None},
        case={
            "id": str(UUID(int=2)),
            "prompt": "test",
            "assertions": [],
            "inputIds": [],
            "name": "test",
            "expectedOutput": "",
        },
        repetition=1,
    )
    assert artifact["output"] == "done"
    assert artifact["scriptCalls"] == 1


@pytest.mark.asyncio
async def test_assistant_completed_returns_artifact_directly():
    class FakePlatform:
        async def run_turn(self, turn):
            return {
                "type": "assistant_completed",
                "output": {"output": "hello world", "toolNames": [], "scriptCalls": 0, "selectedSkillId": None},
                "metrics": {"durationMs": 50, "promptTokens": 5, "completionTokens": 10, "toolCalls": 0, "errors": 0},
            }

        async def run_mcp(self, request):
            return {"type": "tool_completed", "result": "ok"}

    class FakeSandbox:
        async def run(self, argv, package_dir, input_dir, output_dir, limits=None):
            return {"exitCode": 0, "stdout": "", "stderr": ""}

    executor = EvaluationExecutor(FakePlatform(), FakeSandbox())
    artifact = await executor.run_case(
        configuration={"kind": "without_skill", "manifest": None},
        case={"id": str(UUID(int=2)), "prompt": "hello", "assertions": [], "inputIds": [], "name": "test", "expectedOutput": ""},
        repetition=1,
    )
    assert artifact["output"] == "hello world"
    assert artifact["scriptCalls"] == 0


@pytest.mark.asyncio
async def test_unknown_turn_response_raises_error():
    class FakePlatform:
        async def run_turn(self, turn):
            return {"type": "unknown_type", "data": "bad"}

        async def run_mcp(self, request):
            return {"type": "tool_completed", "result": "ok"}

    class FakeSandbox:
        async def run(self, argv, package_dir, input_dir, output_dir, limits=None):
            return {"exitCode": 0, "stdout": "", "stderr": ""}

    executor = EvaluationExecutor(FakePlatform(), FakeSandbox())
    with pytest.raises(ValueError, match="UNKNOWN_TURN_RESPONSE"):
        await executor.run_case(
            configuration={"kind": "without_skill", "manifest": None},
            case={"id": str(UUID(int=2)), "prompt": "hello", "assertions": [], "inputIds": [], "name": "test", "expectedOutput": ""},
            repetition=1,
        )


@pytest.mark.asyncio
async def test_turn_step_limit_exceeded():
    class FakePlatform:
        def __init__(self):
            self.count = 0

        async def run_turn(self, turn):
            self.count += 1
            return {
                "type": "script_requested",
                "request": {"requestId": str(UUID(int=5)), "runtime": "python3", "scriptPath": "scripts/test.py", "arguments": [], "inputIds": []},
            }

        async def run_mcp(self, request):
            return {"type": "tool_completed", "result": "ok"}

    class FakeSandbox:
        async def run(self, argv, package_dir, input_dir, output_dir, limits=None):
            return {"exitCode": 0, "stdout": "ok", "stderr": ""}

    executor = EvaluationExecutor(FakePlatform(), FakeSandbox(), max_steps=3)
    with pytest.raises(ValueError, match="TURN_STEP_LIMIT"):
        await executor.run_case(
            configuration={"kind": "without_skill", "manifest": None},
            case={"id": str(UUID(int=2)), "prompt": "loop", "assertions": [], "inputIds": [], "name": "test", "expectedOutput": ""},
            repetition=1,
        )


@pytest.mark.asyncio
async def test_sandbox_crash_returns_error_in_tool_result():
    class FakePlatform:
        def __init__(self):
            self.turns = []

        async def run_turn(self, turn):
            self.turns.append(turn)
            if len(self.turns) == 1:
                return {
                    "type": "script_requested",
                    "request": {"requestId": str(UUID(int=5)), "runtime": "python3", "scriptPath": "scripts/crash.py", "arguments": [], "inputIds": []},
                }
            return {
                "type": "assistant_completed",
                "output": {"output": "after crash", "toolNames": [], "scriptCalls": 0, "selectedSkillId": None},
                "metrics": {"durationMs": 50, "promptTokens": 5, "completionTokens": 10, "toolCalls": 0, "errors": 0},
            }

        async def run_mcp(self, request):
            return {"type": "tool_completed", "result": "ok"}

    class FakeSandbox:
        async def run(self, argv, package_dir, input_dir, output_dir, limits=None):
            raise RuntimeError("sandbox crashed")

    executor = EvaluationExecutor(FakePlatform(), FakeSandbox())
    artifact = await executor.run_case(
        configuration={"kind": "without_skill", "manifest": None},
        case={"id": str(UUID(int=2)), "prompt": "crash test", "assertions": [], "inputIds": [], "name": "test", "expectedOutput": ""},
        repetition=1,
    )
    assert artifact["output"] == "after crash"
    assert artifact["scriptCalls"] == 1


@pytest.mark.asyncio
async def test_mcp_request_forwarded_to_platform():
    class FakePlatform:
        def __init__(self):
            self.mcp_requests = []
            self.turn_count = 0

        async def run_turn(self, turn):
            self.turn_count += 1
            if self.turn_count == 1:
                return {
                    "type": "mcp_requested",
                    "request": {"requestId": str(UUID(int=5)), "skillId": str(UUID(int=1)), "toolName": "search", "arguments": {"q": "test"}},
                }
            return {
                "type": "assistant_completed",
                "output": {"output": "mcp done", "toolNames": [], "scriptCalls": 0, "selectedSkillId": None},
                "metrics": {"durationMs": 50, "promptTokens": 5, "completionTokens": 10, "toolCalls": 0, "errors": 0},
            }

        async def run_mcp(self, request):
            self.mcp_requests.append(request)
            return {"type": "tool_completed", "result": "found"}

    class FakeSandbox:
        async def run(self, argv, package_dir, input_dir, output_dir, limits=None):
            return {"exitCode": 0, "stdout": "", "stderr": ""}

    fake_platform = FakePlatform()
    executor = EvaluationExecutor(fake_platform, FakeSandbox())
    artifact = await executor.run_case(
        configuration={"kind": "without_skill", "manifest": None},
        case={"id": str(UUID(int=2)), "prompt": "mcp test", "assertions": [], "inputIds": [], "name": "test", "expectedOutput": ""},
        repetition=1,
    )
    assert artifact["output"] == "mcp done"
    assert len(fake_platform.mcp_requests) == 1
    assert fake_platform.mcp_requests[0]["toolName"] == "search"

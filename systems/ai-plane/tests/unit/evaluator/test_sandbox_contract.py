from pathlib import Path

import pytest

from app.evaluator.sandbox import (
    SandboxError,
    SandboxLimits,
    validate_script_command,
)


def test_limits_are_fixed_and_cannot_be_raised():
    assert SandboxLimits() == SandboxLimits(
        cpu_count=2, memory_bytes=1_073_741_824, pids=128,
        workspace_bytes=536_870_912, wall_seconds=300,
        stdout_bytes=1_048_576, stderr_bytes=1_048_576,
    )
    with pytest.raises(ValueError):
        SandboxLimits(memory_bytes=1_073_741_825)


@pytest.mark.parametrize("command", [
    ["/bin/sh", "-c", "id"],
    ["../../bin/python", "scripts/run.py"],
    ["python3", "../escape.py"],
])
def test_command_and_path_escape_are_rejected(command):
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(command, Path("/workspace/package"))


def test_valid_commands_are_accepted(tmp_path):
    pkg = tmp_path / "package"
    script_dir = pkg / "scripts"
    script_dir.mkdir(parents=True)
    script_file = script_dir / "summarize.py"
    script_file.write_text("print('hello')")
    runtime_path, resolved = validate_script_command(
        ["python3", "scripts/summarize.py"],
        pkg,
    )
    assert runtime_path == Path("/usr/local/bin/python3")
    assert resolved == script_file.resolve()


def test_missing_runtime_is_rejected():
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(
            ["ruby", "scripts/run.rb"],
            Path("/workspace/package"),
        )


def test_script_outside_scripts_dir_is_rejected(tmp_path):
    pkg = tmp_path / "package"
    pkg.mkdir(parents=True)
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(
            ["python3", "run.py"],
            pkg,
        )


def test_excessively_long_argv_is_rejected():
    long_arg = "a" * 5000
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(
            ["python3", long_arg],
            Path("/workspace/package"),
        )


def test_too_many_argv_items_is_rejected():
    cmd = ["python3"] + ["a"] * 64
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(
            cmd,
            Path("/workspace/package"),
        )

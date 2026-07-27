# Agent Skill Evaluation Closed Sandbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Execute allowlisted Skill scripts as non-root processes with no network, secret, host resource, device, container socket, or callback credential access and with hard CPU/memory/PID/filesystem/time/output limits.

**Architecture:** The evaluator invokes a single typed sandbox runner that validates the package path and executable against an image-owned allowlist, then starts bubblewrap with new namespaces, a read-only minimal runtime root, a read-only package bind, and a per-call output directory inside evaluator tmpfs. Python applies rlimits/CPU affinity before exec, asynchronously bounds stdout/stderr, and kills the entire process group on timeout/cancel/error.

**Tech Stack:** Python 3.13, asyncio subprocesses, bubblewrap, libseccomp, Linux namespaces/rlimits, Docker Compose, Pytest.

## Global Constraints

- Limits are fixed maxima: `2 vCPU`, `1 GiB`, `128` PIDs, `512 MiB`, `300` seconds, `1 MiB` stdout, and `1 MiB` stderr.
- Root/package are read-only; only the per-call output path in evaluator tmpfs is writable.
- No network namespace interface/DNS, secret environment, host mount, device, Docker socket, capability, callback token, database/model/MCP credential.
- Executables/interpreters come only from the evaluator image allowlist.
- Limit overflow returns a structured error and kills the whole process tree; output is never silently truncated.

---

### Task 1: Define the script request/result boundary

**Files:**
- Create: `systems/ai-plane/app/evaluator/sandbox.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_sandbox_contract.py`

**Interfaces:**
- Consumes: `ScriptToolRequest` from Plan 00.
- Produces: `SandboxLimits`, `SandboxResult`, `SandboxError`, and `SandboxRunner.run(request, package_dir, input_dir, output_dir, signal)`.

- [ ] **Step 1: Write failing validation tests**

```python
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
```

- [ ] **Step 2: Implement strict request validation**

Allow exactly:

```python
RUNTIME_ALLOWLIST = {
    "python3": "/usr/local/bin/python3",
    "node": "/usr/local/bin/node",
    "bash": "/usr/bin/bash",
}
SCRIPT_ROOT = PurePosixPath("scripts")
ENV_ALLOWLIST = {
    "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TZ": "UTC",
    "HOME": "/nonexistent", "PATH": "/runtime/bin",
}
```

The second argv item must normalize under `scripts/` with no `..`, NUL, absolute path, symlink component, or non-regular target. Reject more than `64` argv items, one item over `4096` bytes, and aggregate argv over `32768` bytes. Script requests cannot supply environment variables or limit overrides.

- [ ] **Step 3: Run and commit**

```bash
cd systems/ai-plane && python -m pytest tests/unit/evaluator/test_sandbox_contract.py -q
git add systems/ai-plane/app/evaluator/sandbox.py \
  systems/ai-plane/tests/unit/evaluator/test_sandbox_contract.py
git commit -m "feat: define closed script sandbox contract"
```

Expected: PASS.

---

### Task 2: Build the namespace and seccomp runner

**Files:**
- Create: `systems/ai-plane/sandbox-seccomp.json`
- Create: `systems/ai-plane/scripts/compile-sandbox-seccomp.py`
- Modify: `systems/ai-plane/evaluator.Dockerfile`
- Modify: `systems/ai-plane/app/evaluator/sandbox.py`
- Create: `systems/ai-plane/tests/security/test_skill_sandbox.py`

**Interfaces:**
- Consumes: Task 1 validation and evaluator tmpfs.
- Produces: a bubblewrap argv with isolated user/mount/PID/IPC/UTS/cgroup/network namespaces and compiled deny-by-default seccomp filter.

- [ ] **Step 1: Write failing escape and resource tests**

```python
@pytest.mark.asyncio
@pytest.mark.parametrize(("fixture", "code"), [
    ("network.py", "SANDBOX_NETWORK_DENIED"),
    ("dns.py", "SANDBOX_NETWORK_DENIED"),
    ("read_env.py", "SANDBOX_SECRET_DENIED"),
    ("host_mount.py", "SANDBOX_PATH_DENIED"),
    ("docker_socket.py", "SANDBOX_PATH_DENIED"),
    ("device.py", "SANDBOX_PATH_DENIED"),
    ("fork_bomb.py", "SANDBOX_PID_LIMIT"),
    ("output_flood.py", "SANDBOX_STDOUT_LIMIT"),
    ("filesystem_fill.py", "SANDBOX_WORKSPACE_LIMIT"),
    ("sleep.py", "SANDBOX_TIMEOUT"),
])
async def test_closed_sandbox_failures(runner, fixture, code, sandbox_fixture):
    with pytest.raises(SandboxError, match=code):
        await runner.run(sandbox_fixture(fixture))
    assert runner.live_processes == set()
```

Add success fixtures for Python, Node, and Bash that read package/input files and write only `/output`.

- [ ] **Step 2: Generate a deterministic bubblewrap command**

The command must include:

```python
argv = [
    "/usr/bin/bwrap",
    "--die-with-parent", "--new-session",
    "--unshare-user", "--unshare-pid", "--unshare-ipc",
    "--unshare-uts", "--unshare-cgroup", "--unshare-net",
    "--uid", "65534", "--gid", "65534",
    "--clearenv",
    "--ro-bind", "/opt/sandbox-root", "/",
    "--ro-bind", str(package_dir), "/skill",
    "--ro-bind", str(input_dir), "/inputs",
    "--bind", str(output_dir), "/output",
    "--proc", "/proc", "--dev", "/dev",
    "--chdir", "/skill",
    "--seccomp", str(seccomp_fd),
    runtime_path, f"/skill/{script_path}", *arguments,
]
```

`/opt/sandbox-root/dev` exposes only null/zero/random/urandom through bubblewrap's minimal `/dev`; there is no block/GPU device. The root contains only the three runtime closures and CA/DNS files are omitted. Do not bind evaluator `/tmp`, `/var/lib/skill-evaluator`, `/run`, `/sys`, or the container root.

- [ ] **Step 3: Apply process limits before exec**

```python
def sandbox_preexec(limits: SandboxLimits) -> None:
    os.setsid()
    resource.setrlimit(resource.RLIMIT_AS, (limits.memory_bytes, limits.memory_bytes))
    resource.setrlimit(resource.RLIMIT_NPROC, (limits.pids, limits.pids))
    resource.setrlimit(resource.RLIMIT_FSIZE, (limits.workspace_bytes, limits.workspace_bytes))
    resource.setrlimit(resource.RLIMIT_CPU, (limits.wall_seconds, limits.wall_seconds))
    available = sorted(os.sched_getaffinity(0))
    os.sched_setaffinity(0, set(available[:limits.cpu_count]))
```

Read stdout/stderr in `64 KiB` chunks; when total exceeds `1_048_576`, kill `os.killpg(pid, SIGKILL)`, await reap, delete output, and raise the corresponding limit error. Use `asyncio.timeout(300)` and the same process-group kill for timeout, cancellation, evaluator shutdown, and client disconnect.

- [ ] **Step 4: Compile a deny-by-default seccomp profile**

`compile-sandbox-seccomp.py` converts the checked-in JSON allowlist into BPF during image build. Permit only runtime-required file/memory/signal/clock/process syscalls; explicitly deny socket/connect/bind/listen/accept, mount/pivot_root, ptrace, bpf, perf_event_open, keyctl, userfaultfd, io_uring_setup, clone with namespace flags, and device-control ioctls. The test suite inspects the built profile and executes negative probes.

- [ ] **Step 5: Build and run security tests**

```bash
docker build -f systems/ai-plane/evaluator.Dockerfile -t gemastik/skill-evaluator:test systems/ai-plane
docker run --rm --network none --read-only \
  --tmpfs /tmp:size=64m --tmpfs /var/lib/skill-evaluator:size=512m,exec \
  --cap-drop ALL --security-opt no-new-privileges \
  gemastik/skill-evaluator:test \
  python -m pytest tests/security/test_skill_sandbox.py -q
```

Expected: all success fixtures pass; every escape/limit fixture returns the named structured error and leaves no descendant process.

- [ ] **Step 6: Commit**

```bash
git add systems/ai-plane/sandbox-seccomp.json \
  systems/ai-plane/scripts/compile-sandbox-seccomp.py \
  systems/ai-plane/evaluator.Dockerfile systems/ai-plane/app/evaluator/sandbox.py \
  systems/ai-plane/tests/security/test_skill_sandbox.py
git commit -m "feat: isolate skill scripts in closed sandbox"
```

---

### Task 3: Join sandbox execution to evaluator turns

**Files:**
- Create: `systems/ai-plane/app/evaluator/executor.py`
- Create: `systems/ai-plane/tests/unit/evaluator/test_executor.py`
- Modify: `systems/ai-plane/app/evaluator/coordinator.py`

**Interfaces:**
- Consumes: `PlatformTurnResponse`, `SandboxRunner`, and a callback client supplied in Plan 03.
- Produces: `EvaluationExecutor.run_case(config, case, repetition, signal) -> RunArtifact`.

- [ ] **Step 1: Write a failing multi-step script test**

```python
@pytest.mark.asyncio
async def test_script_request_is_local_and_result_returns_to_turn(fake_platform, sandbox):
    fake_platform.responses = [
        script_requested("python3", "scripts/summarize.py", ["inputs/request.txt"]),
        assistant_completed("Ringkasan selesai"),
    ]
    executor = EvaluationExecutor(fake_platform, sandbox)
    artifact = await executor.run_case(CONFIG, CASE, repetition=1, signal=AbortSignal())
    assert artifact.output == "Ringkasan selesai"
    assert artifact.script_calls == 1
    assert fake_platform.turn_requests[1].tool_result.type == "script_result"
    assert "callbackToken" not in sandbox.last_environment
```

- [ ] **Step 2: Implement the closed turn loop**

```python
for step in range(32):
    response = await platform.run_turn(turn)
    if response.type == "assistant_completed":
        return RunArtifact.from_response(response, script_calls)
    if response.type == "script_requested":
        result = await sandbox.run(response.request, package_dir, input_dir, output_dir, signal)
        turn = turn.with_tool_result(script_result(response.request.request_id, result))
        script_calls += 1
        continue
    if response.type == "mcp_requested":
        turn = turn.with_tool_result(await platform.run_mcp(response.request))
        continue
raise EvaluationError("TURN_STEP_LIMIT")
```

Do not pass callback tokens, MCP credentials, model endpoints, tenant IDs, raw manifests, or previous run output into the sandbox environment. Do not retry a sandbox crash if the run has performed a mutation.

- [ ] **Step 3: Verify and commit**

```bash
cd systems/ai-plane
python -m pytest tests/unit/evaluator/test_executor.py tests/security/test_skill_sandbox.py -q
git add systems/ai-plane/app/evaluator/executor.py \
  systems/ai-plane/app/evaluator/coordinator.py \
  systems/ai-plane/tests/unit/evaluator/test_executor.py
git commit -m "feat: execute skill script requests locally"
```

Expected: PASS; script calls remain local and MCP requests still use only the Platform callback client.


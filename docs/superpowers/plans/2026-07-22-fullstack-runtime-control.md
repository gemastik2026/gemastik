# Full-stack Runtime Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide matching Bash and PowerShell commands that start, stop, inspect, and read logs for the local services that use Supabase hosted.

**Architecture:** `scripts/fullstack` and `scripts/fullstack.ps1` own only the four local processes they launch. Each script keeps per-service PID and log files in `.data/runtime/`, validates the hosted Supabase URL before startup, and validates the stored PID's command line before stopping it.

**Tech Stack:** Bash, PowerShell, Node.js/npm, Supabase hosted configuration, OpenSSH, Vitest, TypeScript.

## Global Constraints

- Do not change `.env.local`, Supabase configuration, credentials, ports, or SSH configuration.
- Every start/stop flow includes Next.js, knowledge worker, PPID adapter, and the Ollama tunnel; Supabase hosted is never started or stopped by the scripts.
- Require `NEXT_PUBLIC_SUPABASE_URL` in `.env.local` and reject missing or non-HTTPS hosted URLs before startup.
- Store runtime state only in gitignored `.data/runtime/`.
- Accept `start`, `stop`, `restart`, `status`, and `logs [web|worker|ppid|ollama]` on both platforms.
- Stop a PID only after its current command line matches the service fingerprint.
- Do not add dependencies or change production behavior.

## File Structure

| File | Responsibility |
| --- | --- |
| `tests/unit/fullstack-runtime-scripts.test.ts` | Static contract for service coverage, commands, PID safety, and state path. |
| `scripts/fullstack` | Bash entry point for Linux/macOS. |
| `scripts/fullstack.ps1` | PowerShell entry point for Windows. |
| `docs/operations/agent-management-local.md` | Cross-platform operator instructions. |

---

### Task 1: Define the operator-script contract

**Files:**
- Create: `tests/unit/fullstack-runtime-scripts.test.ts`

**Interfaces:**
- Consumes: repository-root-relative `scripts/fullstack` and `scripts/fullstack.ps1`.
- Produces: a contract that blocks removal of a supported command, required service, or PID safeguard.

- [ ] **Step 1: Write the failing test**

```ts
import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const readSource = (file: string) => readFile(path.join(root, file), "utf8");

describe("full-stack runtime scripts", () => {
  it("provides an executable Bash controller for the entire stack", async () => {
    const file = path.join(root, "scripts/fullstack");
    await access(file);
    const source = await readSource("scripts/fullstack");
    expect((await stat(file)).mode & 0o111).not.toBe(0);
    for (const required of [
      "#!/usr/bin/env bash", ".data/runtime", "NEXT_PUBLIC_SUPABASE_URL",
      "node_modules/.bin/next", "worker/knowledge-worker.ts",
      "adapters/ppid/server.ts", "scripts/ollama-tunnel.sh",
      "start|stop|restart|status|logs", "ps -p", "kill -TERM", "tail -n 100 -f",
    ]) expect(source).toContain(required);
  });

  it("provides an equivalent PowerShell controller for the entire stack", async () => {
    const source = await readSource("scripts/fullstack.ps1");
    for (const required of [
      "ValidateSet('start', 'stop', 'restart', 'status', 'logs')", ".data/runtime",
      "NEXT_PUBLIC_SUPABASE_URL", "next.cmd", "knowledge-worker.ts",
      "adapters/ppid/server.ts", "ollama-tunnel.sh", "Start-Process", "taskkill",
      "Join-Path $RuntimeDir \"$Name.pid\"", "Join-Path $RuntimeDir \"$Name.log\"",
      "/PID $pid /T /F", "Get-Content -Wait -Tail 100",
    ]) expect(source).toContain(required);
  });
});
```

- [ ] **Step 2: Verify the test fails before implementation**

Run: `npm test -- tests/unit/fullstack-runtime-scripts.test.ts`

Expected: FAIL because neither runtime script exists.

- [ ] **Step 3: Commit the failing test**

```bash
git add tests/unit/fullstack-runtime-scripts.test.ts
git commit -m "test: define full-stack runtime script contract"
```

### Task 2: Build the Bash controller

**Files:**
- Create: `scripts/fullstack`

**Interfaces:**
- Consumes: `.env.local`, `npm`, `ssh`, `node_modules/.bin/next`, `node_modules/.bin/tsx`, and `scripts/ollama-tunnel.sh`.
- Produces: an executable `scripts/fullstack` whose `start` writes `{web,worker,ppid,ollama}.{pid,log}` below `.data/runtime/`.

- [ ] **Step 1: Use these service definitions and ownership helpers**

```bash
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="$ROOT_DIR/.data/runtime"
SERVICES=(web worker ppid ollama)

pid_file() { echo "$RUNTIME_DIR/$1.pid"; }
log_file() { echo "$RUNTIME_DIR/$1.log"; }
fingerprint() {
  case "$1" in
    web) echo "next" ;;
    worker) echo "knowledge-worker.ts" ;;
    ppid) echo "adapters/ppid/server.ts" ;;
    ollama) echo "ollama-tunnel.sh" ;;
  esac
}
live_owned_pid() {
  local name="$1" file pid command
  file="$(pid_file "$name")"; [[ -f "$file" ]] || return 1
  pid="$(<"$file")"; [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  command="$(ps -p "$pid" -o args= 2>/dev/null || true)"
  [[ -n "$command" && "$command" == *"$(fingerprint "$name")"* ]]
}
```

- [ ] **Step 2: Implement `start` using the exact service commands**

```bash
validate_hosted_supabase
start_service web "$ROOT_DIR/node_modules/.bin/next" dev
start_service worker "$ROOT_DIR/node_modules/.bin/tsx" --env-file-if-exists=.env.local --conditions=react-server worker/knowledge-worker.ts
start_service ppid "$ROOT_DIR/node_modules/.bin/tsx" --env-file-if-exists=.env.local adapters/ppid/server.ts
start_service ollama "$ROOT_DIR/scripts/ollama-tunnel.sh"
```

`validate_hosted_supabase` must source only the required `NEXT_PUBLIC_SUPABASE_URL` value from `.env.local` without printing credentials, require an `https://` URL, and exit before any process starts when invalid. `start_service` must invoke `nohup "$@" >"$LOG_FILE" 2>&1 &`, write `$!` to `PID_FILE`, wait one second, then call `live_owned_pid`. Before the commands above, require `.env.local`, `npm`, and `ssh`, create `RUNTIME_DIR`, remove only stale PID files, and reject any currently owned PID. Use `trap` to call `stop_service` for all services started in the failed invocation.

- [ ] **Step 3: Implement stop, status, logs, and dispatch**

```bash
stop_service() {
  local name="$1" file pid
  file="$(pid_file "$name")"; [[ -f "$file" ]] || return 0
  pid="$(<"$file")"
  if live_owned_pid "$name"; then
    kill -TERM "$pid"
    for _ in {1..10}; do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    kill -0 "$pid" 2>/dev/null && kill -KILL "$pid"
  fi
  rm -f "$file"
}

case "${1:-}" in
  start) start ;;
  stop) stop_services_in_order ;;
  restart) stop_services_in_order; start ;;
  status) status_services ;;
  logs) show_logs "${2:-}" ;;
  *) usage; exit 1 ;;
esac
```

`stop_services_in_order` must visit `ollama ppid worker web`. `status_services` must emit `name: running (PID N)` only for `live_owned_pid` and `name: stopped` otherwise. `show_logs web|worker|ppid|ollama` must execute `tail -n 100 -f "$(log_file "$2")"`; without an argument it must print the last 30 lines from every known log.

- [ ] **Step 4: Make the script executable and verify it**

Run: `chmod +x scripts/fullstack && bash -n scripts/fullstack && npm test -- tests/unit/fullstack-runtime-scripts.test.ts`

Expected: Bash syntax succeeds; Vitest fails only because `scripts/fullstack.ps1` is not yet present.

- [ ] **Step 5: Commit the Bash controller**

```bash
git add scripts/fullstack
git commit -m "feat: add Bash full-stack runtime control"
```

### Task 3: Build the PowerShell controller

**Files:**
- Create: `scripts/fullstack.ps1`

**Interfaces:**
- Consumes: `.env.local`, `npm`, `ssh`, Windows `taskkill`, the npm `.cmd` shims, and Git Bash `bash` for the existing SSH tunnel script.
- Produces: `scripts/fullstack.ps1` with the same command names, service names, logs, PID files, and output semantics as the Bash controller.

- [ ] **Step 1: Declare the parameter and runtime state**

```powershell
[CmdletBinding()]
param(
  [Parameter(Position = 0, Mandatory = $true)]
  [ValidateSet('start', 'stop', 'restart', 'status', 'logs')]
  [string]$Command,
  [Parameter(Position = 1)]
  [ValidateSet('web', 'worker', 'ppid', 'ollama')]
  [string]$Service
)
$ErrorActionPreference = 'Stop'
$RootDir = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $RootDir '.data/runtime'
$Services = @('web', 'worker', 'ppid', 'ollama')
function Get-PidFile([string]$Name) { Join-Path $RuntimeDir "$Name.pid" }
function Get-LogFile([string]$Name) { Join-Path $RuntimeDir "$Name.log" }
```

- [ ] **Step 2: Implement ownership checks and service startup**

```powershell
function Get-Fingerprint([string]$Name) {
  switch ($Name) { 'web' { 'next' }; 'worker' { 'knowledge-worker.ts' }; 'ppid' { 'adapters/ppid/server.ts' }; 'ollama' { 'ollama-tunnel.sh' } }
}
function Get-OwnedProcess([string]$Name) {
  $PidFile = Join-Path $RuntimeDir "$Name.pid"
  if (-not (Test-Path $PidFile)) { return $null }
  $pid = (Get-Content -Raw $PidFile).Trim()
  if ($pid -notmatch '^\d+$') { return $null }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $pid" -ErrorAction SilentlyContinue
  if ($null -eq $process -or $process.CommandLine -notlike "*$(Get-Fingerprint $Name)*") { return $null }
  $process
}
function Start-ServiceProcess([string]$Name, [string]$Line) {
  $LogFile = Join-Path $RuntimeDir "$Name.log"
  $process = Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $Line -WorkingDirectory $RootDir -RedirectStandardOutput $LogFile -RedirectStandardError $LogFile -PassThru
  Set-Content -NoNewline (Join-Path $RuntimeDir "$Name.pid") $process.Id
  Start-Sleep -Seconds 1
  if ($null -eq (Get-OwnedProcess $Name)) { throw "$Name failed to start; inspect $LogFile" }
}
```

Before launching, create `$RuntimeDir`, require `npm`, `ssh`, and `bash`, validate `NEXT_PUBLIC_SUPABASE_URL` as an HTTPS URL, and abort if an owned PID exists. Then call `Start-ServiceProcess` with these exact command lines:

```powershell
Start-ServiceProcess web 'node_modules\\.bin\\next.cmd dev'
Start-ServiceProcess worker 'node_modules\\.bin\\tsx.cmd --env-file-if-exists=.env.local --conditions=react-server worker\\knowledge-worker.ts'
Start-ServiceProcess ppid 'node_modules\\.bin\\tsx.cmd --env-file-if-exists=.env.local adapters\\ppid\\server.ts'
Start-ServiceProcess ollama 'bash scripts/ollama-tunnel.sh'
```

On any startup exception, invoke the stop helper for `ollama`, `ppid`, `worker`, then `web`, and rethrow.

- [ ] **Step 3: Implement safe stopping and command dispatch**

```powershell
function Stop-ServiceProcess([string]$Name) {
  $PidFile = Get-PidFile $Name
  if (-not (Test-Path $PidFile)) { return }
  $process = Get-OwnedProcess $Name
  if ($null -ne $process) {
    $pid = $process.ProcessId
    & taskkill /PID $pid /T /F | Out-Null
  }
  Remove-Item -Force $PidFile
}
function Show-Logs {
  if ($Service) { Get-Content -Wait -Tail 100 (Get-LogFile $Service); return }
  foreach ($Name in $Services) { if (Test-Path (Get-LogFile $Name)) { Get-Content -Tail 30 (Get-LogFile $Name) } }
}
switch ($Command) {
  'start' { Start-FullStack }
  'stop' { Stop-FullStack }
  'restart' { Stop-FullStack; Start-FullStack }
  'status' { Show-Status }
  'logs' { Show-Logs }
}
```

`Stop-FullStack` must stop the four services in reverse order without invoking Supabase CLI. `Show-Status` must use `Get-OwnedProcess` and print the same `running/stopped` records as Bash.

- [ ] **Step 4: Verify the cross-platform contract**

Run: `npm test -- tests/unit/fullstack-runtime-scripts.test.ts && (command -v pwsh >/dev/null && pwsh -NoProfile -Command '$errors=$null; [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path "scripts/fullstack.ps1"), [ref]$null, [ref]$errors); if ($errors.Count) { exit 1 }' || true)`

Expected: Vitest PASS. When `pwsh` is installed, its parser reports no errors; otherwise the parser clause is skipped.

- [ ] **Step 5: Commit the PowerShell controller**

```bash
git add scripts/fullstack.ps1 tests/unit/fullstack-runtime-scripts.test.ts
git commit -m "feat: add PowerShell full-stack runtime control"
```

### Task 4: Document usage and run final checks

**Files:**
- Modify: `docs/operations/agent-management-local.md`

**Interfaces:**
- Consumes: both controllers and their service/command interface.
- Produces: a runbook section that lets operators run, diagnose, restart, and stop the whole stack on either OS.

- [ ] **Step 1: Replace the existing four-terminal startup block**

Replace the paragraph beginning `Start one process in each of four terminals:` with this exact section:

````markdown
## Start and stop the local stack

The operator scripts start the Next.js app, the knowledge worker, the PPID adapter, and the loopback-only Ollama SSH tunnel together. They use the Supabase hosted URL from `.env.local` and record only their own process IDs and logs in `.data/runtime/`.

On Linux or macOS:

```bash
./scripts/fullstack start
./scripts/fullstack status
./scripts/fullstack logs worker
./scripts/fullstack stop
```

On Windows PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\fullstack.ps1 start
powershell -ExecutionPolicy Bypass -File .\scripts\fullstack.ps1 status
powershell -ExecutionPolicy Bypass -File .\scripts\fullstack.ps1 logs worker
powershell -ExecutionPolicy Bypass -File .\scripts\fullstack.ps1 stop
```

Use `restart` after changing a runtime secret or when every local service must be recreated. `logs` without a service prints the latest entries from every application service. The tunnel must expose Ollama only at the configured loopback URL.
````

- [ ] **Step 2: Run final checks**

Run: `bash -n scripts/fullstack && npm test -- tests/unit/fullstack-runtime-scripts.test.ts && npm run typecheck && npm run lint && git diff --check`

Expected: every command exits 0 and `git diff --check` emits no whitespace errors.

- [ ] **Step 3: Commit the runbook**

```bash
git add docs/operations/agent-management-local.md
git commit -m "docs: explain full-stack runtime controls"
```

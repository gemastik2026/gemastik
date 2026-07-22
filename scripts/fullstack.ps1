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

function Validate-HostedSupabase {
  $EnvFile = Join-Path $RootDir '.env.local'
  $Line = Get-Content $EnvFile | Where-Object { $_ -match '^NEXT_PUBLIC_SUPABASE_URL=' } | Select-Object -First 1
  $Url = if ($null -eq $Line) { '' } else { $Line.Substring('NEXT_PUBLIC_SUPABASE_URL='.Length) }
  if ($Url -notmatch '^https://\S+$') {
    throw 'NEXT_PUBLIC_SUPABASE_URL must be an HTTPS hosted Supabase URL.'
  }
}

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

function Start-FullStack {
  if (-not (Test-Path (Join-Path $RootDir '.env.local'))) { throw '.env.local not found. Copy .env.example to .env.local and configure.' }
  $null = Get-Command npm -ErrorAction Stop
  $null = Get-Command ssh -ErrorAction Stop
  $null = Get-Command bash -ErrorAction Stop
  Validate-HostedSupabase
  New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null
  foreach ($Name in $Services) {
    $proc = Get-OwnedProcess $Name
    if ($null -ne $proc) { throw "$Name is already owned by this controller (PID $($proc.ProcessId))" }
    $pf = Get-PidFile $Name
    if (Test-Path $pf) { Remove-Item -Force $pf }
  }
  try {
    Start-ServiceProcess web 'node_modules\\.bin\\next.cmd dev'
    Start-ServiceProcess worker 'node_modules\\.bin\\tsx.cmd --env-file-if-exists=.env.local --conditions=react-server worker\\knowledge-worker.ts'
    Start-ServiceProcess ppid 'node_modules\\.bin\\tsx.cmd --env-file-if-exists=.env.local adapters\\ppid\\server.ts'
    Start-ServiceProcess ollama 'bash scripts/ollama-tunnel.sh'
  } catch {
    foreach ($svc in @('ollama', 'ppid', 'worker', 'web')) { Stop-ServiceProcess $svc }
    throw
  }
}
function Stop-FullStack {
  foreach ($svc in @('ollama', 'ppid', 'worker', 'web')) { Stop-ServiceProcess $svc }
}
function Show-Status {
  foreach ($Name in $Services) {
    $proc = Get-OwnedProcess $Name
    if ($null -ne $proc) { "$Name`: running (PID $($proc.ProcessId))" } else { "$Name`: stopped" }
  }
}

switch ($Command) {
  'start' { Start-FullStack }
  'stop' { Stop-FullStack }
  'restart' { Stop-FullStack; Start-FullStack }
  'status' { Show-Status }
  'logs' { Show-Logs }
}

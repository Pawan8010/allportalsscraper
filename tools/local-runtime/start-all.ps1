# Starts the local RRP Tender Platform stack, in order:
#   PostgreSQL 18 (port 5433) -> Ollama (port 11434) -> backend API (port 4000) -> web app (port 3001)
# Every process runs hidden and logs to .\logs. Safe to run again: anything
# already listening on its port is left alone.
#   powershell -ExecutionPolicy Bypass -File "e:\rrp tender\local-runtime\start-all.ps1"

$ErrorActionPreference = "Stop"
$runtime = $PSScriptRoot
$app = Join-Path (Split-Path $runtime -Parent) "allportalsscraper"
$logs = Join-Path $runtime "logs"
New-Item -ItemType Directory -Force $logs | Out-Null

function Test-Port([int]$port) {
  return [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
}

function Wait-Port([int]$port, [string]$name, [int]$seconds = 90) {
  for ($i = 0; $i -lt $seconds; $i++) {
    if (Test-Port $port) { Write-Host "  $name is up on port $port"; return }
    Start-Sleep -Seconds 1
  }
  throw "$name did not start on port $port within $seconds s. See $logs"
}

function Start-Hidden([string]$file, [string]$arguments, [string]$dir, [string]$log) {
  # Keep the previous run's logs for diagnosis instead of overwriting them.
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  foreach ($stream in "out", "err") {
    $previous = Join-Path $logs "$log.$stream.log"
    if ((Test-Path $previous) -and (Get-Item $previous).Length -gt 0) { Move-Item $previous (Join-Path $logs "$log.$stamp.$stream.log") -Force }
  }
  Start-Process -FilePath $file -ArgumentList $arguments -WorkingDirectory $dir -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logs "$log.out.log") -RedirectStandardError (Join-Path $logs "$log.err.log") | Out-Null
}

Write-Host "PostgreSQL"
if (Test-Port 5433) { Write-Host "  already running" } else {
  # A crash or reboot can leave a stale lock file behind.
  $pid_file = Join-Path $runtime "pgdata\postmaster.pid"
  if (Test-Path $pid_file) { Remove-Item $pid_file -Force }
  Start-Hidden (Join-Path $runtime "pg\bin\postgres.exe") "-D `"$runtime\pgdata`" -p 5433 -c listen_addresses=127.0.0.1 -c shared_buffers=256MB -c max_connections=60" $runtime "postgres"
  Wait-Port 5433 "PostgreSQL"
}

Write-Host "Ollama"
if (Test-Port 11434) { Write-Host "  already running" } else {
  $env:OLLAMA_HOST = "127.0.0.1:11434"
  $env:OLLAMA_NUM_PARALLEL = "1"
  $env:OLLAMA_MAX_LOADED_MODELS = "2"
  $env:OLLAMA_CONTEXT_LENGTH = "4096"
  Start-Hidden (Join-Path $runtime "ollama\ollama.exe") "serve" $runtime "ollama"
  Wait-Port 11434 "Ollama"
}

Write-Host "Backend API"
if (Test-Port 4000) { Write-Host "  already running" } else {
  $env:NODE_OPTIONS = "--use-system-ca"
  Start-Hidden "node" "dist/index.js" (Join-Path $app "backend") "backend"
  Wait-Port 4000 "Backend API"
}

Write-Host "Web app"
if (Test-Port 3001) { Write-Host "  already running" } else {
  Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
  Start-Hidden "node" "node_modules/next/dist/bin/next start -p 3001" (Join-Path $app "frontend") "frontend"
  Wait-Port 3001 "Web app"
}

Write-Host ""
Write-Host "Open http://localhost:3001"

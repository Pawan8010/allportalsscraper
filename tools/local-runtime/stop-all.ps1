# Stops the processes listening on the local stack's ports: web app (3001),
# backend API (4000), Ollama (11434) and PostgreSQL (5433). PostgreSQL is shut
# down cleanly through pg_ctl.
#   powershell -ExecutionPolicy Bypass -File "e:\rrp tender\local-runtime\stop-all.ps1"

$runtime = $PSScriptRoot

foreach ($port in 3001, 4000, 11434) {
  $owners = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
  foreach ($owner in $owners) {
    $proc = Get-Process -Id $owner -ErrorAction SilentlyContinue
    if ($proc) {
      Write-Host "Stopping $($proc.ProcessName) on port $port"
      Stop-Process -Id $owner -Confirm:$false
    }
  }
}
# The Ollama server starts model runners as child processes.
Get-Process -Name "ollama*", "llama-server" -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$runtime*" } | Stop-Process -Confirm:$false

if (Get-NetTCPConnection -State Listen -LocalPort 5433 -ErrorAction SilentlyContinue) {
  Write-Host "Stopping PostgreSQL"
  & (Join-Path $runtime "pg\bin\pg_ctl.exe") -D (Join-Path $runtime "pgdata") -m fast stop
}

# Web3D: kill old backend process occupying port 8000 (precise by port, not by name)
# Usage: powershell -NoProfile -File scripts/kill-uvicorn.ps1
$ErrorActionPreference = 'SilentlyContinue'

Write-Host '[cleanup] releasing port 8000 ...'

# Method 1: kill ANY PID associated with port 8000 (LISTEN / TIME_WAIT / etc.)
$pids = Get-NetTCPConnection -LocalPort 8000 -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique
foreach ($p in $pids) {
    try {
        Stop-Process -Id $p -Force -ErrorAction Stop
        Write-Host "  killed PID $p (port 8000 listener)"
    } catch {
        Write-Host "  cannot kill PID $p : $_"
    }
}
if (-not $pids) { Write-Host '  no listener on port 8000' }

# Method 2: fallback - kill any python process whose command line contains uvicorn
$procs = Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%uvicorn%'" -ErrorAction SilentlyContinue |
         Where-Object { $_.Name -eq 'python.exe' -or $_.CommandLine -like '*python*' }
foreach ($pr in $procs) {
    try {
        Stop-Process -Id $pr.ProcessId -Force -ErrorAction Stop
        Write-Host "  killed uvicorn PID $($pr.ProcessId)"
    } catch {
        Write-Host "  cannot kill PID $($pr.ProcessId) : $_"
    }
}
if (-not $procs) { Write-Host '  no leftover uvicorn process' }

Write-Host '[done] port 8000 cleanup finished'

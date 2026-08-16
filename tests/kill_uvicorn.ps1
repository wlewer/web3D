$procs = Get-CimInstance Win32_Process -Filter "name='python.exe'"
$uvicornProcs = $procs | Where-Object { $_.CommandLine -like '*uvicorn*' }
Write-Host ("Found uvicorn python procs: " + $uvicornProcs.Count)
foreach ($p in $uvicornProcs) {
    Write-Host ("PID=" + $p.ProcessId + " PPID=" + $p.ParentProcessId + " CMD=" + $p.CommandLine.Substring(0, [Math]::Min(80, $p.CommandLine.Length)))
}
# kill all uvicorn procs (parent + children)
foreach ($p in $uvicornProcs) {
    try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop; Write-Host ("killed " + $p.ProcessId) } catch { Write-Host ("fail kill " + $p.ProcessId + ": " + $_.Exception.Message) }
}
Start-Sleep -Seconds 2
$still8000 = Get-NetTCPConnection -State Listen -LocalPort 8000 -ErrorAction SilentlyContinue
if ($still8000) { Write-Host ("8000 STILL by: " + ($still8000.OwningProcess -join ',')) } else { Write-Host "8000 FREE" }

$procs = Get-CimInstance Win32_Process -Filter "name='chrome.exe'"
$nodeIds = (Get-CimInstance Win32_Process -Filter "name='node.exe'").ProcessId
$targets = @()
foreach ($p in $procs) {
  if ($nodeIds -contains $p.ParentProcessId) { $targets += $p.ProcessId }
}
# 孙进程（renderer/gpu）也一起收
$all = $procs | Select-Object ProcessId, ParentProcessId
$changed = $true
while ($changed) {
  $changed = $false
  foreach ($p in $all) {
    if (($targets -contains $p.ParentProcessId) -and ($targets -notcontains $p.ProcessId)) {
      $targets += $p.ProcessId; $changed = $true
    }
  }
}
Write-Output ("playwright chrome pids: " + ($targets -join ','))
foreach ($id in $targets) { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch { } }
Write-Output "done"

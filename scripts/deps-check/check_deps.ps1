$root = 'D:\HBuilderProjects\web3D'
$web = Join-Path $root 'src\web-frontend'
foreach ($p in @('@playcanvas','typescript','webgpu','@playcanvas/splat-transform','three','threepipe','@sparkjsdev')) {
  if (Test-Path (Join-Path $root "node_modules\$p")) { Write-Host "ROOT_OK $p" } else { Write-Host "ROOT_MISSING $p" }
  if (Test-Path (Join-Path $web "node_modules\$p")) { Write-Host "WEB_LOCAL $p" } else { Write-Host "WEB_NOLOCAL $p" }
}
if (Test-Path (Join-Path $web 'package-lock.json')) { Write-Host 'WEB_LOCK_EXISTS' } else { Write-Host 'WEB_LOCK_GONE' }
$c = Get-Content (Join-Path $root 'package-lock.json') -Raw
if ($c -match 'web-frontend') { Write-Host 'ROOT_LOCK_HAS_WEB' } else { Write-Host 'ROOT_LOCK_NO_WEB' }

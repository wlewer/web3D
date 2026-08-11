$webNm = 'D:\HBuilderProjects\web3D\src\web-frontend\node_modules'
if (Test-Path $webNm) {
  $real = Get-ChildItem $webNm -Name | Where-Object { $_ -notmatch '^\.' }
  Write-Host "WEB_LOCAL_COUNT=$($real.Count)"
  $real | ForEach-Object { Write-Host "  $_" }
} else {
  Write-Host 'WEB_NM_CLEAN'
}
# confirm root key deps present
$root = 'D:\HBuilderProjects\web3D'
foreach ($d in @('three','threepipe','@sparkjsdev\spark','@playcanvas\splat-transform','webgpu','vite')) {
  if (Test-Path (Join-Path $root "node_modules\$d")) { Write-Host "ROOT_OK $d" } else { Write-Host "ROOT_MISSING $d" }
}
# confirm 3 .npmrc removed
foreach ($f in @('src\splat-transform\.npmrc','vendors\splat-transform\.npmrc','models\_archived\splat-transform-source\.npmrc')) {
  if (Test-Path (Join-Path $root $f)) { Write-Host "NPMRC_STILL $f" } else { Write-Host "NPMRC_REMOVED $f" }
}

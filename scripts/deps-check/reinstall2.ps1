$root = 'D:\HBuilderProjects\web3D'
$webNm = Join-Path $root 'src\web-frontend\node_modules'
$lock = Join-Path $root 'package-lock.json'
Remove-Item $webNm -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $lock -Force -ErrorAction SilentlyContinue
Set-Location $root
npm install 2>&1 | Select-Object -Last 8
if (Test-Path $webNm) {
  $pkgs = Get-ChildItem $webNm -Name | Where-Object { $_ -notmatch '^\.' }
  if ($pkgs.Count -eq 0) { Write-Host 'WEB_NM_CLEAN (cache only)' }
  else { Write-Host 'WEB_LOCAL_PKGS:'; $pkgs | ForEach-Object { Write-Host "  $_" } }
} else { Write-Host 'WEB_NM_CLEAN' }
# verify splat-transform + webgpu now at root
function Ver($base,$rel){$p=Join-Path $base $rel; if(Test-Path $p){return (Get-Content $p -Raw|ConvertFrom-Json).version} return 'MISSING'}
Write-Host "ROOT splat-transform=$(Ver $root 'node_modules\@playcanvas\splat-transform\package.json')"
Write-Host "ROOT webgpu=$(Ver $root 'node_modules\webgpu\package.json')"

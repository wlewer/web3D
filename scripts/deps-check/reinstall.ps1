$root = 'D:\HBuilderProjects\web3D'
$webNm = Join-Path $root 'src\web-frontend\node_modules'
Remove-Item $webNm -Recurse -Force -ErrorAction SilentlyContinue
Set-Location $root
npm install 2>&1 | Select-Object -Last 10
if (Test-Path $webNm) {
  $pkgs = Get-ChildItem $webNm -Name | Where-Object { $_ -notmatch '^\.' }
  if ($pkgs.Count -eq 0) { Write-Host 'WEB_NM_CLEAN (only hidden/cache)' }
  else { Write-Host "WEB_LOCAL_PKGS:"; $pkgs | ForEach-Object { Write-Host "  $_" } }
} else {
  Write-Host 'WEB_NM_CLEAN'
}

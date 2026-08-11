$root = 'D:\HBuilderProjects\web3D'
$web = Join-Path $root 'src\web-frontend'
Write-Host '=== web @playcanvas subdirs ==='
Get-ChildItem (Join-Path $web 'node_modules\@playcanvas') -Name | ForEach-Object { Write-Host "  $_" }
function Ver($base, $rel) {
  $p = Join-Path $base $rel
  if (Test-Path $p) { return (Get-Content $p -Raw | ConvertFrom-Json).version }
  return 'MISSING'
}
foreach ($sub in @('pcui','splat-transform','supersplat-viewer')) {
  $w = Ver $web "node_modules\@playcanvas\$sub\package.json"
  $r = Ver $root "node_modules\@playcanvas\$sub\package.json"
  Write-Host "@playcanvas/$sub WEB=$w ROOT=$r"
}
Write-Host "webgpu WEB=$(Ver $web 'node_modules\webgpu\package.json') ROOT=$(Ver $root 'node_modules\webgpu\package.json')"
Write-Host "@webgpu/types WEB=$(Ver $web 'node_modules\@webgpu\types\package.json') ROOT=$(Ver $root 'node_modules\@webgpu\types\package.json')"

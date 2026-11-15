$root = 'D:\HBuilderProjects\web3D'
$web = Join-Path $root 'src\web-frontend'
$pkgs = @('@playcanvas','typescript','webgpu','@playcanvas/splat-transform')
foreach ($p in $pkgs) {
  $rp = Join-Path $root "node_modules\$p\package.json"
  $wp = Join-Path $web "node_modules\$p\package.json"
  $rv = if (Test-Path $rp) { (Get-Content $rp -Raw | ConvertFrom-Json).version } else { 'MISSING' }
  $wv = if (Test-Path $wp) { (Get-Content $wp -Raw | ConvertFrom-Json).version } else { 'MISSING' }
  $same = if ($rv -eq $wv) { 'SAME' } else { 'DIFF' }
  Write-Host "$p ROOT=$rv WEB=$wv $same"
}
# also show what web-frontend package.json requests
$wj = Get-Content (Join-Path $web 'package.json') -Raw | ConvertFrom-Json
Write-Host "--- web-frontend requests ---"
Write-Host "typescript = $($wj.devDependencies.typescript)"
Write-Host "playcanvas = $($wj.dependencies.playcanvas)"
Write-Host "@playcanvas/splat-transform = $($wj.dependencies.'@playcanvas/splat-transform')"
# root requests
$rj = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
Write-Host "--- root requests ---"
Write-Host "@playcanvas/splat-transform = $($rj.devDependencies.'@playcanvas/splat-transform')"

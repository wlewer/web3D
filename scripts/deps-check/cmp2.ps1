$root = 'D:\HBuilderProjects\web3D'
$web = Join-Path $root 'src\web-frontend'
$pkgs = @('@playcanvas','typescript','webgpu')
foreach ($p in $pkgs) {
  $rp = Join-Path $root "node_modules\$p\package.json"
  $wp = Join-Path $web "node_modules\$p\package.json"
  $rv = if (Test-Path $rp) { (Get-Content $rp -Raw | ConvertFrom-Json).version } else { 'MISSING' }
  $wv = if (Test-Path $wp) { (Get-Content $wp -Raw | ConvertFrom-Json).version } else { 'MISSING' }
  Write-Host "$p => ROOT=$rv  WEB=$wv"
}
# check where playcanvas is required across workspaces
Write-Host '--- playcanvas version ranges requested ---'
$wj = Get-Content (Join-Path $web 'package.json') -Raw | ConvertFrom-Json
Write-Host "web-frontend playcanvas = $($wj.dependencies.playcanvas)"
$cj = Get-Content (Join-Path $root 'mobile-apps/capacitor-app\package.json') -Raw | ConvertFrom-Json
Write-Host "mobile-apps/capacitor-app deps playcanvas = $($cj.dependencies.playcanvas)"
Write-Host "mobile-apps/capacitor-app devDeps playcanvas = $($cj.devDependencies.playcanvas)"
# webgpu
Write-Host "web-frontend webgpu(request) = $(if($wj.dependencies.webgpu){$wj.dependencies.webgpu}else{if($wj.devDependencies.webgpu){$wj.devDependencies.webgpu}else'none'})"
Write-Host "mobile-apps/capacitor-app webgpu = $(if($cj.dependencies.webgpu){$cj.dependencies.webgpu}else{if($cj.devDependencies.webgpu){$cj.devDependencies.webgpu}else'none'})"

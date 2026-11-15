Set-Location 'D:\HBuilderProjects\web3D'
npm run build -w src/web-frontend 2>&1 | Out-File 'D:\HBuilderProjects\web3D\logs\build_err.txt' -Encoding utf8
Write-Host 'BUILD_DONE'

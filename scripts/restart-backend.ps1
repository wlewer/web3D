# 重启后端（只杀 uvicorn app.main），避免 bash 引号转义坑
$ErrorActionPreference = 'SilentlyContinue'
Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='py.exe'" |
  Where-Object { $_.CommandLine -like '*uvicorn*app.main*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Seconds 2
$p = Start-Process -FilePath 'py' -ArgumentList '-m','uvicorn','app.main:app','--host','0.0.0.0','--port','8000' `
  -WorkingDirectory 'D:\HBuilderProjects\web3D\backend' `
  -RedirectStandardOutput 'D:\HBuilderProjects\web3D\backend\.uvicorn.out.log' `
  -RedirectStandardError 'D:\HBuilderProjects\web3D\backend\.uvicorn.err.log' `
  -WindowStyle Hidden -PassThru
Write-Output "started $($p.Id)"

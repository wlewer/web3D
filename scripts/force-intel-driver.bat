@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "LOG=%~dp0driver-activate.log"
set "PS1=%~dp0force-intel-driver.ps1"

echo [%date% %time%] === FORCE 7088 (A-equiv) START === >> "%LOG%"

:: 1) 管理员校验
net session >nul 2>&1
if errorlevel 1 (
    echo [X] 需要以管理员身份运行 >> "%LOG%"
    echo 请用"右键 → 以管理员身份运行"本脚本
    pause
    exit /b 1
)
echo [1/3] RUNNING AS ADMIN >> "%LOG%"

:: 2) 强制绑定 7088 INF 到 Iris Xe
echo [2/3] Force device to 32.0.101.7088 ... >> "%LOG%"
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" >> "%LOG%" 2>&1
set "RC=%errorlevel%"
echo [powershell rc=%RC%] >> "%LOG%"
if not "%RC%"=="0" (
    echo [X] FORCE FAILED, rc=%RC% >> "%LOG%"
    echo 强制绑定失败，详见 driver-activate.log
    pause
    exit /b %RC%
)
echo [RESULT] FORCE OK (7088 bound; 4146 仍保留后备) >> "%LOG%"

:: 3) 确认（不自动重启，避免中断会话）
echo [3/3] 已绑定 32.0.101.7088，重启后生效。
choice /m "现在重启以加载新驱动? (Y=重启 / N=稍后手动重启)", /c YN
if errorlevel 2 (
    echo [ ] 用户选择稍后重启 >> "%LOG%"
    echo 请稍后手动重启；重启后告诉我，我来 wmic 核验。
    goto :end
)
echo [ ] 用户选择立即重启 >> "%LOG%"
shutdown /r /t 5
goto :end

:end
echo [%date% %time%] === DONE === >> "%LOG%"
pause >nul

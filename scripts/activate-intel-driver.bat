@echo off
chcp 65001 >nul
set LOG=d:\HBuilderProjects\web3D\scripts\driver-activate.log
echo [%date% %time%] === START === > "%LOG%"

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [%date% %time%] Not admin, requesting elevation ... >> "%LOG%"
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

echo [%date% %time%] RUNNING AS ADMIN >> "%LOG%"
echo [3/3] Install Intel driver 32.0.101.7088 (full store path) ... >> "%LOG%"
pnputil /add-driver "C:\Windows\System32\DriverStore\FileRepository\iigd_dch.inf_amd64_046f5bd4083e9122\iigd_dch.inf" /install >> "%LOG%" 2>&1
if %errorlevel% equ 0 (echo [RESULT] INSTALL OK - driver staged, activates after reboot >> "%LOG%") else (echo [RESULT] INSTALL FAILED, code=%errorlevel% >> "%LOG%")
echo [VERIFY pre-reboot] active Intel driver (still OLD until restart is NORMAL): >> "%LOG%"
wmic path win32_VideoController where "Name like '%%Iris%%'" get driverversion >> "%LOG%" 2>&1
echo [%date% %time%] === DONE (reboot required to activate) === >> "%LOG%"

choice /C YN /M "Reboot now? Y=Yes / N=No"
if errorlevel 2 goto :end
shutdown /r /t 5 /c "Reboot to activate Intel driver 32.0.101.7088"
goto :eof

:end
echo Log: %LOG%
pause >nul

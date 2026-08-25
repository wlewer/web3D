@echo off
REM 安全删除因 Git Bash 误跑 .bat / 命令误写 >nul(无空格) 而生成的 nul 垃圾文件
REM 原理：cmd 下 del nul 可靠；Git Bash 下 rm nul 经常失败(Windows 保留设备名)
REM 用法：双击执行，或 cmd 下运行 scripts\clean-nul.bat
set "ROOT=%~dp0.."
set "ROOT=%ROOT:\=/%"

call :DEL_NUL "%ROOT%/nul"
call :DEL_NUL "%ROOT%/vendors/nul"
call :DEL_NUL "%ROOT%/vendors/vid2scene/nul"

echo.
echo 清理完成。
pause
exit /b 0

:DEL_NUL
if exist "%~1" (
    del /f /q "%~1" >nul 2>&1
    if exist "%~1" (
        echo [失败] 无法删除 %~1
    ) else (
        echo [已删除] %~1
    )
) else (
    echo [无需处理] %~1 不存在
)
exit /b 0

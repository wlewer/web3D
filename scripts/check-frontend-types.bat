@echo off
REM ============================================================
REM 前端 TypeScript 红线检查闸门（零容忍）
REM 用法：scripts\check-frontend-types.bat
REM 退出码：0 = 零红线；非 0 = 存在红线（应阻止提交 / 结束任务前修复）
REM ============================================================
setlocal
cd /d "%~dp0.." || exit /b 1
if not exist src\web-frontend (
  echo [SKIP] 未找到 src\web-frontend，跳过前端类型检查。
  exit /b 0
)
cd src\web-frontend
echo [CHECK] 运行 tsc -b 类型检查 ...
node ../../node_modules/typescript/bin/tsc -b --pretty false
set "EXIT=%ERRORLEVEL%"
if %EXIT% NEQ 0 (
  echo.
  echo [FAIL] 类型检查未通过（退出码 %EXIT%）。请修复上述红线后再提交 / 结束本次任务。
  exit /b %EXIT%
)
echo [OK] 类型检查通过：零红线。
exit /b 0

@echo off
REM 安装 git 钩子：pre-commit 前端类型检查闸门
setlocal
cd /d "%~dp0.." || exit /b 1
if not exist .git (
  echo [SKIP] 当前不是 git 仓库，跳过钩子安装。
  exit /b 0
)
if not exist scripts\git-hooks\pre-commit.sh (
  echo [ERR] 未找到 scripts\git-hooks\pre-commit.sh
  exit /b 1
)
copy /Y scripts\git-hooks\pre-commit.sh .git\hooks\pre-commit >nul
echo [OK] 已安装 pre-commit 钩子（前端类型检查闸门）。
echo      卸载：del .git\hooks\pre-commit
exit /b 0

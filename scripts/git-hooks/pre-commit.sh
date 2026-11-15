#!/bin/sh
# 前端类型红线闸门（git pre-commit）
# 若存在 TypeScript 红线则阻止提交，确保红线不入库。
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT" || exit 1

if [ -d src/web-frontend ]; then
  echo "[pre-commit] 运行前端类型检查 (tsc -b) ..."
  ( cd src/web-frontend && node ../../node_modules/typescript/bin/tsc -b --pretty false )
  if [ $? -ne 0 ]; then
    echo "[pre-commit] 失败：存在 TypeScript 红线，提交已阻止。请修复后重试（或 scripts\install-git-hooks.bat 卸载）。"
    exit 1
  fi
  echo "[pre-commit] 前端类型检查通过。"
fi
exit 0

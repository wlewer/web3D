#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
A.4 回归护栏：封死前端硬编码引擎字面量
=====================================
v3.0 闭环核心：所有渲染路径必须经 resolveViewer.ts 单控制点动态解析，
绝不允许在业务组件里写死查看器路径（如 /app/supersplat-viewer26/index.html），
否则会绕过后台引擎版本控制（stable / beta / 灰度 / 快照），造成"改了引擎界面不生效"的回归。

本脚本扫描 src/ 下所有 .ts/.tsx，找出出现在【白名单之外】的引擎路径字面量并失败退出，
作为 CI / 提交前防回归护栏。

白名单：
  - src/web-frontend/src/core/template/resolveViewer.ts  （单控制点，允许出现）
  - 任何 _clones/ 目录（运维冻结克隆，运行时生成，允许出现）
  - 纯注释行（// 、* 、/* */）不计入（路径说明性注释允许保留，但建议逐步改为引用常量）

用法：
  python scripts/ci-lock-engine-literals.py            # 严格模式，有违规即 exit 1
  python scripts/ci-lock-engine-literals.py --report   # 仅打印不失败（盘点 / 接手排查用）
"""
import os
import sys

# ---- 强制 stdout utf-8（防 Windows GBK 崩溃，与 freeze-iframe-stable.py 一致）----
try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 受封死的引擎路径死字面量（出现在白名单之外即违规）
FORBIDDEN = [
    "/app/supersplat-viewer26",       # 开发源查看器路径（业务代码禁止写死）
    "/app/_clones/iframe-stable",     # 生产冻结克隆路径（仅 resolveViewer / _clones 允许）
    "supersplat-viewer26/index.html",  # 同上，防拼接变体
]

# 单控制点文件（允许出现上述字面量）
WHITELIST_FILE = os.path.join(
    "src", "web-frontend", "src", "core", "template", "resolveViewer.ts"
).replace(os.sep, "/")

# 扫描目标目录
SCAN_ROOT = os.path.join(REPO_ROOT, "src")
SKIP_DIRS = {".git", "node_modules", "dist", "build", ".cache", "coverage"}


def is_comment_line(line: str) -> bool:
    s = line.strip()
    if not s:
        return True
    if s.startswith("//"):
        return True
    if s.startswith("*"):  # JSDoc / 块注释内部行
        return True
    if s.startswith("/*") or s.endswith("*/"):
        return True
    return False


def scan_file(path: str):
    rel = os.path.relpath(path, REPO_ROOT).replace(os.sep, "/")
    if rel == WHITELIST_FILE:
        return []  # 单控制点白名单
    violations = []
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for i, line in enumerate(f, 1):
                if is_comment_line(line):
                    continue
                if "viewer_path:" in line:  # 表单字段默认值（数据），非代码渲染路径，豁免 A.4
                    continue
                for pat in FORBIDDEN:
                    if pat in line:
                        violations.append((rel, i, pat, line.strip()))
                        break
    except Exception as e:
        print(f"[WARN] 无法读取 {rel}: {e}", file=sys.stderr)
    return violations


def main():
    report_only = "--report" in sys.argv
    all_viol = []
    for root, dirs, files in os.walk(SCAN_ROOT):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fn in files:
            if fn.endswith((".ts", ".tsx")):
                all_viol.extend(scan_file(os.path.join(root, fn)))

    if not all_viol:
        print("✅ A.4 护栏通过：未发现白名单之外的引擎路径死字面量。")
        sys.exit(0)

    print(f"❌ A.4 护栏拦截到 {len(all_viol)} 处引擎路径死字面量"
          f"（应全部改为经 resolveViewer / getBuiltinViewer 动态解析）：\n")
    cur = None
    for rel, i, pat, code in all_viol:
        if rel != cur:
            cur = rel
            print(f"  📄 {rel}")
        print(f"      L{i}: [{pat}]  {code[:120]}")
    print()
    print("处理建议：")
    print("  1) 业务组件改用 resolveViewer() / getBuiltinViewer() 动态取值，删除死字面量；")
    print("  2) admin 默认初值 / 离线兜底统一引用单控制点常量；")
    print("  3) 仅 resolveViewer.ts 与 _clones/ 允许保留路径字面量。")

    if report_only:
        print("\n[report 模式] 仅盘点，未失败退出。")
        sys.exit(0)
    sys.exit(1)


if __name__ == "__main__":
    main()

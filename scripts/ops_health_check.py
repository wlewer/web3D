#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""运维巡检 CLI —— 薄封装；真正逻辑在 app/services/platform_health.py（与后台 API 同一套）。

用法：
  py scripts/ops_health_check.py                  # 只读巡检（默认）
  py scripts/ops_health_check.py --json           # 只读，末行输出 JSON（cron 用）
  py scripts/ops_health_check.py --deep           # 追加慢检查（前端 tsc）
  py scripts/ops_health_check.py --fix            # 三类安全自修（僵尸/终态/服务）
  py scripts/ops_health_check.py --fix --json
  py scripts/ops_health_check.py --scope frontend # 只看某个 scope
  py scripts/ops_health_check.py --kinds services,disk

退出码：0=健康（无 high）/ 1=有 high / 2=脚本自身异常。
审计：每次决策追加到 AUTO-MODE.md（[DRY]/[FIX]）。
只读原则：不删文件、不动模型源文件、不改 model_url。
"""
import argparse
import asyncio
import json
import sys
from pathlib import Path

# 允许从项目根直接运行（把 backend 加进 sys.path）
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true", help="只输出 JSON")
    ap.add_argument("--fix", action="store_true", help="执行三类安全自修（默认只读）")
    ap.add_argument("--dry-run", action="store_true", help="显式 dry-run（与默认相同）")
    ap.add_argument("--deep", action="store_true", help="追加深度检查（如前端 tsc，慢）")
    ap.add_argument("--scope", default=None, help="只跑某个 scope（infra/pipeline/frontend/backend/core）")
    ap.add_argument("--kinds", default=None, help="只跑指定检查项名（逗号分隔）")
    a = ap.parse_args()

    try:
        from app.services import platform_health as ph
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"healthy": False, "error": f"导入平台巡检模块失败: {e}"}, ensure_ascii=False))
        return 2

    kinds = [k.strip() for k in a.kinds.split(",") if k.strip()] if a.kinds else None
    try:
        rep = asyncio.run(ph.run_checks(deep=a.deep, fix=bool(a.fix) and not a.dry_run,
                                        scope=a.scope, kinds=kinds))
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"healthy": False, "error": f"巡检执行异常: {type(e).__name__}: {e}"},
                         ensure_ascii=False))
        return 2

    if a.json:
        print(json.dumps(rep, ensure_ascii=False))
    else:
        print(ph.format_report(rep))
        for ln in rep.get("audit_lines") or []:
            print("  · " + ln)
        print("JSON>> " + json.dumps({"healthy": rep["healthy"], "issues": rep["counts"]["total"],
                                      "mode": rep["mode"]}, ensure_ascii=False))
    return 0 if rep["healthy"] else 1


if __name__ == "__main__":
    sys.exit(main())

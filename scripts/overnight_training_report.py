#!/usr/bin/env python3
"""夜间训练进度/完成度报告（队列 + 档案动作包成品）。

用法： .venv312/Scripts/python.exe scripts/overnight_training_report.py [--profile RobotExpressive]
输出： models/opensplat/_audit/overnight_report.md（并打印摘要）
"""
import argparse
import json
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
API = "http://127.0.0.1:8000"


def token() -> str:
    from dotenv import load_dotenv
    load_dotenv(ROOT / "backend" / ".env")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.core.security import create_access_token
    return create_access_token({"sub": "f678f785-d65a-4b02-a841-f4ae026f3d8a", "username": "admin"})


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", default="RobotExpressive")
    args = ap.parse_args()
    h = {"Authorization": f"Bearer {token()}"}
    with httpx.Client(base_url=API, timeout=60, trust_env=False) as c:
        health = c.get("/health").status_code
        profs = c.get("/api/v1/orbit-capture/profiles", headers=h).json()
        prof = next((p for p in profs if (p.get("model_name") or "").lower() == args.profile.lower()), None)
        q = c.get("/api/v1/generation/opensplat/cpu-native/queue/status", headers=h).json()
        imps = c.get("/api/v1/generation/opensplat/imports",
                     params={"profile_id": (prof or {}).get("id", "")}, headers=h).json()

    items = imps.get("imports") or []
    trained = [x for x in items if x.get("model")]
    pending = [x for x in items if not x.get("model")]
    missing_ply = []
    for x in trained:
        uid = x["model"]["uid"]
        if not (ROOT / "models" / "opensplat" / f"{uid}.ply").is_file():
            missing_ply.append(uid)

    lines = [
        f"# 夜间训练报告 · {args.profile}",
        "",
        f"- 后端 health: {health}",
        f"- 队列: queued={q.get('queued')} running={q.get('running')}",
        f"- 动作包: {len(items)}（已训 {len(trained)} / 待训 {len(pending)}）",
        f"- 成品 PLY 缺失: {missing_ply or '无'}",
        "",
        "| # | 动作包 | 时刻 | 帧 | 成品 | 步数 | PSNR |",
        "|---|---|---|---|---|---|---|",
    ]
    for i, x in enumerate(items, 1):
        m = x.get("model") or {}
        lines.append(f"| {i} | {x['import_uid']} | {x.get('moment') or '—'} | {x.get('frame_count')} | "
                     f"{m.get('uid') or '未训练'} | {m.get('final_step') or '—'} | {m.get('psnr') or '—'} |")
    if q.get("items"):
        lines += ["", "## 队列明细", "", "| uid | import | 状态 | 开始 | 结束 | 信息 |", "|---|---|---|---|---|---|"]
        for it in q["items"]:
            lines.append(f"| {it.get('uid')} | {it.get('import_uid')} | {it.get('state')} | "
                         f"{it.get('started_at') or '—'} | {it.get('finished_at') or '—'} | {it.get('message') or ''} |")
    out = ROOT / "models" / "opensplat" / "_audit" / "overnight_report.md"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"health={health} queued={q.get('queued')} running={q.get('running')} "
          f"packs={len(items)} trained={len(trained)} pending={len(pending)} missing_ply={missing_ply}")
    print("report:", out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

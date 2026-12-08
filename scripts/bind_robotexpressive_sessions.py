#!/usr/bin/env python3
"""把 RobotExpressive 的早期动作包会话绑定到模型档案（幂等）。

背景（2026-12-01 审计）：
- 录制棚早期导出的 3 个 RobotExpressive 动作包（48v / 24v×2）是由 API 测试导入创建的，
  会话 model_key 为空 → 档案页看不到这些动作包；
- 它们的画面均为 RobotExpressive Dance 渲染（人工核对 + 训练成品 PSNR 曲线一致），
  且都已有 ≥1000 步成品（7641b46c / 24dda166 / 3f11cd25）。
本脚本把这三条会话补上 model_key=robotexpressive 与 profile_id，保持可复查；
不修改任何训练成品、不重写 meta。

用法： .venv312/Scripts/python.exe scripts/bind_robotexpressive_sessions.py [--dry-run]
"""
import argparse
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"

# 有图像证据的 RobotExpressive 动作包（会话 import_uid）
TARGET_IMPORTS = ["orbit_f16a044b", "orbit_ffe6281f", "orbit_e66d0ee9", "orbit_d748fdde"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    con = sqlite3.connect(str(DB))
    prof = con.execute(
        "select id, model_key, model_name from orbit_capture_profiles where model_name = 'RobotExpressive'"
    ).fetchone()
    if not prof:
        print("找不到 RobotExpressive 档案", file=sys.stderr)
        return 2
    pid, mkey, mname = prof
    print(f"profile={pid} name={mname} key={mkey}")

    changed = 0
    for imp in TARGET_IMPORTS:
        row = con.execute(
            "select id, model_key, profile_id, status from orbit_capture_sessions where import_uid = ?", (imp,)
        ).fetchone()
        if not row:
            print(f"跳过 {imp}: 会话不存在")
            continue
        sid, cur_key, cur_pid, status = row
        if status == "failed":
            print(f"跳过 {imp}: 会话 failed")
            continue
        need_key = (cur_key or "").strip() != "robotexpressive"
        need_pid = cur_pid != pid
        if not need_key and not need_pid:
            print(f"已绑定 {imp}")
            continue
        print(f"绑定 {imp}: model_key {cur_key!r} -> 'robotexpressive', profile_id -> {pid}")
        if not args.dry_run:
            con.execute(
                "update orbit_capture_sessions set model_key = 'robotexpressive', profile_id = ? where id = ?",
                (pid, sid),
            )
            changed += 1
    if not args.dry_run:
        con.commit()
        print(f"完成：更新 {changed} 条会话")
    else:
        print("dry-run：未写库")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

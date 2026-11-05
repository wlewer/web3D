#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一次性验证：进程外复用后端内部函数触发一次碰撞体生成，并轮询到终态。
   不新增端点、不改 DB 结构；仅用于验收 #84 的修复（弱 GPU 体素预算 + 卡死自愈）。"""
import asyncio
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

MID = "47b814a5-2b16-49db-9e8d-7b1bb35b397e"
TID = f"auto-col-{MID[:8]}"
DB = Path(__file__).resolve().parents[1] / "backend" / "web3d.db"


def row():
    c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    r = c.execute("select status,progress,message from convert_tasks where id=?", (TID,)).fetchone()
    return r or ("?", 0, "")


async def main():
    from app.services.collision_convert import submit_collision_batch
    res = await submit_collision_batch([MID], force=False)
    print("提交:", {k: res.get(k) for k in ("batch_id", "total", "message")})
    last = None
    for i in range(180):                     # 最多 9 分钟
        await asyncio.sleep(3)
        st, pg, msg = row()
        line = f"[{i*3:3d}s] {st} {pg}% {msg[:110]}"
        if line != last:
            print(line)
            last = line
        if st in ("completed", "failed", "partial"):
            print("=== 终态:", st, pg, "% ===")
            print("message:", msg)
            return 0 if st == "completed" else 1
    print("超时未终态")
    return 2


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

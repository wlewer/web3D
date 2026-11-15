"""只读验收：碰撞体「室内阻挡率」抽查（2026-11-07）

用途：给「大模型穿墙」这类问题一把可量化的尺子。
  · 合成房间（地板+四周外墙，室内为空） → 阻挡率 ≈ 0（能走但穿展墙/展品）
  · 真实几何 carve（墙/展品参与碰撞）   → 阻挡率 明显 > 0

纪律：**只读产物**（scene.voxel.json/bin），不写库、不重建、不删文件；采样封顶，CPU 占用极低。

用法：
  py scripts/ops_probe_interior_obstacles.py                 # 全部有碰撞产物的模型
  py scripts/ops_probe_interior_obstacles.py 千年处州 欧式套房  # 按名称过滤
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

from app.services.collision_convert import (  # noqa: E402
    _VoxelGrid, interior_obstacle_ratio, home_dir,
)


def _rows():
    db = ROOT / "backend" / "web3d.db"
    conn = sqlite3.connect(str(db))
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute(
            "select id, name, model_url, metadata_json, camera_params from models_3d")]
    finally:
        conn.close()


def _floor_of(grid: "_VoxelGrid", cam):
    """地面高度：①手存机位正下方 ②中心列 ③全网各列「最低实心层顶面」的中位数。

    ③是给旧产物兜底的：老产物的散点让 `body_free` 净空检查过不去，
    `standable_below` 会返回 None，但地板本身是存在的（最低实心层）。
    返回 (floor_y, 来源说明)。
    """
    span_x = grid.num[0] * grid.res
    span_z = grid.num[2] * grid.res
    cx = grid.min[0] + span_x / 2
    cz = grid.min[2] + span_z / 2
    if cam and len(cam) >= 3:
        try:
            fy = grid.standable_below(float(cam[0]), float(cam[2]), float(cam[1]) + 0.6)
            if fy is not None:
                return float(fy), "camera_column"
        except Exception:
            pass
    top = grid.min[1] + grid.num[1] * grid.res
    try:
        fy = grid.standable_below(cx, cz, top)
        if fy is not None:
            return float(fy), "center_column"
    except Exception:
        pass
    # ③ 最低实心层顶面中位数（每列取"第一个实心 run 的顶面"）
    tops = []
    step_x = max(1, grid.num[0] // 20)
    step_z = max(1, grid.num[2] // 20)
    for ix in range(0, grid.num[0], step_x):
        for iz in range(0, grid.num[2], step_z):
            run = 0
            for iy in range(grid.num[1]):
                if grid.solid_ix(ix, iy, iz):
                    run += 1
                elif run:
                    tops.append(grid.min[1] + iy * grid.res)
                    break
    if not tops:
        return None, "no_solid"
    tops.sort()
    return float(tops[len(tops) // 2]), f"median_of_{len(tops)}_columns"


def main() -> int:
    keys = [a for a in sys.argv[1:] if not a.startswith("-")]
    out = []
    for row in _rows():
        meta = row.get("metadata_json")
        try:
            meta = json.loads(meta) if isinstance(meta, str) else (meta or {})
        except Exception:
            meta = {}
        col = meta.get("collision") or {}
        if not col.get("has_collision"):
            continue
        name = row.get("name") or row["id"]
        if keys and not any(k in name for k in keys):
            continue
        home = home_dir(row["id"], row.get("model_url") or "")
        if home is None:
            out.append((name, None, "no_home", col.get("fill_strategy"), None))
            continue
        grid = _VoxelGrid.load(home)
        if grid is None:
            out.append((name, None, "product_unreadable/v1.0", col.get("fill_strategy"), None))
            continue
        cam = None
        try:
            cp = row.get("camera_params")
            cp = json.loads(cp) if isinstance(cp, str) else (cp or {})
            cam = cp.get("position") or cp.get("pos")
        except Exception:
            cam = None
        floor, fsrc = _floor_of(grid, cam)
        if floor is None:
            out.append((name, None, "no_floor", col.get("fill_strategy"), None))
            continue
        r = interior_obstacle_ratio(grid, float(floor))
        out.append((name, r.get("ratio"), json.dumps(
            {k: r.get(k) for k in ("blocked", "sampled", "band_m", "step_m", "skipped")},
            ensure_ascii=False) + f" floor_src={fsrc}",
            col.get("fill_strategy"), floor))

    print(f"{'模型':32} {'阻挡率':>7} {'策略':28} floor  采样")
    print("-" * 100)
    for name, ratio, info, strat, floor in sorted(out, key=lambda x: (x[1] is None, x[1] or 0)):
        rs = "  n/a " if ratio is None else f"{ratio:6.3f}"
        print(f"{name[:32]:32} {rs} {str(strat)[:28]:28} "
              f"{'' if floor is None else round(floor, 2)!s:6} {info}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

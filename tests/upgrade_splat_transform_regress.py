"""splat-transform 升级回归（可重复执行）

用途：升级 CLI 后，用同一管线重建代表模型的碰撞体，比对：
  1) scene.voxel.bin / .json 是否与升级前字节一致（json 里 asset.generator 会变版本号，属预期）
  2) coverage / floor_continuity / walk_area_m2 / walk_area_engine_m2 / grid_span 是否逐项一致

用法（在仓库根目录）：
    py -3.12 tests/upgrade_splat_transform_regress.py

注意：会真实重建并覆盖产物（管线自带 .colbak 备份 + 验收门不达标回滚）。
      建议先确认没有转换任务在跑。
"""
import asyncio
import hashlib
import json
import pathlib
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from sqlalchemy import select  # noqa: E402

from app.database import async_session_maker  # noqa: E402
from app.models.model import Model3D  # noqa: E402
from app.services.collision_convert import (  # noqa: E402
    _collision_task,
    home_dir,
    home_rel,
    probe_collision,
)

IDS = [
    "47b814a5-2b16-49db-9e8d-7b1bb35b397e",  # 冰河期哺乳动物展厅（synthetic_room）
    "e6000215-6abf-4126-a4ae-7082ffb38f25",  # 2026年丽水世界摄影（hybrid）
]
OUT = ROOT / "logs" / "_upgrade_cmp"
KEYS = ("coverage", "floor_continuity", "walk_area_m2", "walk_area_engine_m2",
        "grid_span", "voxel_size", "voxels", "camera_in_grid")


def sha(p: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()[:16]


def metrics(md_json):
    col = (json.loads(md_json or "{}").get("collision") or {})
    wm = col.get("walk_metrics") or {}
    out = {k: wm.get(k) for k in KEYS}
    out["walk_ok"] = col.get("walk_ok")
    out["issues"] = col.get("walk_issues")
    out["source_kind"] = col.get("source_kind")
    return out


async def one(mid: str):
    async with async_session_maker() as db:
        r = (await db.execute(select(Model3D).where(Model3D.id == mid))).scalars().first()
    url, home, rel = r.model_url or "", home_dir(mid, r.model_url or ""), home_rel(mid, r.model_url or "")
    before = metrics(r.metadata_json)
    print(f"\n===== {r.name}\n  BEFORE {json.dumps(before, ensure_ascii=False)}")
    OUT.mkdir(parents=True, exist_ok=True)
    for n in ("scene.voxel.json", "scene.voxel.bin"):
        p = home / n
        if p.exists():
            (OUT / f"{mid}_before_{n}").write_bytes(p.read_bytes())
    t0 = time.time()
    ok = await _collision_task(mid, home, rel, url, probe_collision(mid, url), model_name=r.name)
    print(f"  build ok={ok}  {round(time.time() - t0, 1)}s")
    for n in ("scene.voxel.json", "scene.voxel.bin"):
        p, b = home / n, OUT / f"{mid}_before_{n}"
        if p.exists():
            print(f"  {n}: sha={sha(p)} 与升级前一致={b.exists() and sha(p) == sha(b)}")
    async with async_session_maker() as db:
        r2 = (await db.execute(select(Model3D).where(Model3D.id == mid))).scalars().first()
    after = metrics(r2.metadata_json)
    print(f"  AFTER  {json.dumps(after, ensure_ascii=False)}")
    diff = {k: (before.get(k), after.get(k)) for k in KEYS if before.get(k) != after.get(k)}
    print(f"  >>> 指标变化: {json.dumps(diff, ensure_ascii=False) if diff else '无（逐项一致）'}")


async def main():
    for mid in IDS:
        await one(mid)


if __name__ == "__main__":
    asyncio.run(main())

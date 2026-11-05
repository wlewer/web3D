"""复审回写（apply=True）前后对账：验证「只补指标、不丢键、不改结论、不动产物」。

用法（仓库根目录）：
    py -3.12 tests/reaudit_backfill_check.py            # 只读预演
    py -3.12 tests/reaudit_backfill_check.py --apply    # 真正回写

为什么要有这个脚本：reaudit 的 apply 路径会重写 metadata_json.collision 三键，
必须证明 ①旧的丰富指标不被削掉 ②结论(walk_ok)不因回写而改变 ③产物文件不被触碰。
"""
import asyncio
import hashlib
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from sqlalchemy import select  # noqa: E402

from app.database import async_session_maker  # noqa: E402
from app.models.model import Model3D  # noqa: E402
from app.services.collision_convert import reaudit  # noqa: E402

APPLY = "--apply" in sys.argv
OUT = ROOT / "logs" / "_reaudit_check"
OUT.mkdir(parents=True, exist_ok=True)


def sha(p: pathlib.Path):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()[:16]


def snapshot(md):
    col = (md or {}).get("collision") or {}
    return {
        "walk_ok": col.get("walk_ok"),
        "issues": col.get("walk_issues"),
        "metrics_keys": sorted((col.get("walk_metrics") or {}).keys()),
        "metrics": col.get("walk_metrics") or {},
    }


async def main():
    # 目标集合：所有 approved 且有碰撞体的模型
    async with async_session_maker() as db:
        rows = list((await db.execute(select(Model3D).where(Model3D.status == "approved"))).scalars().all())
    targets = [r for r in rows if ((r.metadata_json or {}).get("collision") or {}).get("has_collision")]
    print(f"目标 {len(targets)} 个：{[r.name for r in targets]}")
    before = {r.id: snapshot(r.metadata_json) for r in targets}
    prod = {}
    for r in targets:
        d = pathlib.Path("models") / (r.model_url or "").replace("/static-models/", "")
        prod[r.id] = [(pj.name, sha(pj)) for pj in (d.parent.glob("scene.voxel.*"))]
    (OUT / "before.json").write_text(json.dumps(before, ensure_ascii=False, indent=1), encoding="utf-8")

    res = await reaudit(model_ids=[r.id for r in targets], apply=APPLY)
    print("复审摘要:", res.get("message"))

    async with async_session_maker() as db:
        rows2 = list((await db.execute(select(Model3D).where(Model3D.id.in_([r.id for r in targets])))).scalars().all())
    after = {r.id: snapshot(r.metadata_json) for r in rows2}
    (OUT / "after.json").write_text(json.dumps(after, ensure_ascii=False, indent=1), encoding="utf-8")

    ok = True
    for r in rows2:
        b, a = before[r.id], after[r.id]
        lost = sorted(set(b["metrics_keys"]) - set(a["metrics_keys"]))
        added = sorted(set(a["metrics_keys"]) - set(b["metrics_keys"]))
        ok_concl = b["walk_ok"] == a["walk_ok"]
        ok = ok and not lost and ok_concl
        print(f"\n{r.name}")
        print(f"  walk_ok {b['walk_ok']} -> {a['walk_ok']}  {'一致' if ok_concl else '**变了**'}")
        print(f"  新增指标键: {added or '无'}")
        print(f"  丢失指标键: {lost or '无'}{'  **退步**' if lost else ''}")
        if APPLY:
            print(f"  engine 口径: {a['metrics'].get('walk_area_engine_m2')}")
    for r in targets:
        d = pathlib.Path("models") / (r.model_url or "").replace("/static-models/", "")
        now = [(pj.name, sha(pj)) for pj in (d.parent.glob("scene.voxel.*"))]
        same = now == prod[r.id]
        ok = ok and same
        print(f"\n{r.name} 产物未被触碰: {same}")
    print("\n总体:", "PASS" if ok else "FAIL")


asyncio.run(main())

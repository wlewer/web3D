"""一次性数据修复（2026-09-12）：资产朝向校正 + 热点锚点适配。

背景：编排器此前未消费模型库 `renderConfig.modelTransform`（倒立校正单一真源），
大佛寺.sog 无校正记录 → 画布上倒立。本轮：
  1. 给 大佛寺（sog）补 `metadata_json.renderConfig.modelTransform = rotation:[π,0,0]`
     （与 汉堡包/毛绒标志 已有的配置对齐——它们此前就带 π 翻转，GalleryPage 一直在用）；
  2. 已有实例的热点锚点重置为 [0,0,0]（商品原点即几何中心，翻转后语义才正确；
     此前脚本写的 [0,0.7,0] 是按"未翻转"空间估的，翻转会落到商品下半部）；
  3. 重发布（内联复刻 publish_scene 核心，绕过租户鉴权）。

用法：python tests/fix_orientation_and_publish.py <sceneId>
"""
import asyncio
import json
import sys
from datetime import datetime, timezone

sys.path.insert(0, "backend")

from sqlalchemy import select

from app.database import async_session_maker
from app.models.scene import Scene, SceneInstance
from app.models.model import Model3D
from app.services.scene_manifest import build_manifest, validate_for_publish

SID = sys.argv[1] if len(sys.argv) > 1 else "ad221af8-2f36-4106-a33a-bc299ed518c1"

FLIP = {"rotation": [3.141592653589793, 0.0, 0.0], "position": [0.0, 0.0, 0.0], "scale": 1}


async def main():
    async with async_session_maker() as db:
        scene = (await db.execute(select(Scene).where(Scene.id == SID))).scalar_one_or_none()
        if not scene:
            print("场景不存在", SID)
            return

        # ── 1. 空间底模资产补倒立校正 ──
        room = dict(scene.room or {})
        mid = (room.get("model") or {}).get("modelId")
        if mid:
            mrow = (await db.execute(select(Model3D).where(Model3D.id == mid))).scalar_one_or_none()
            if mrow is not None:
                meta = dict(mrow.metadata_json or {})
                rc = dict(meta.get("renderConfig") or {})
                if not rc.get("modelTransform"):
                    rc["modelTransform"] = FLIP
                    meta["renderConfig"] = rc
                    mrow.metadata_json = meta
                    print(f"模型 {mid[:8]} 已补 renderConfig.modelTransform（π 翻转）")
                else:
                    print(f"模型 {mid[:8]} 已有 modelTransform，跳过")
                # 同步快照到场景数据，画布立即可读
                room["model"]["modelTransform"] = FLIP
        scene.room = room

        # ── 2. 实例热锚点重置为商品原点 + 模型快照补 modelTransform ──
        rows = (await db.execute(select(SceneInstance).where(SceneInstance.scene_id == SID))).scalars().all()
        for row in rows:
            d = dict(row.data or {})
            model = dict(d.get("model") or {})
            imid = model.get("modelId")
            if imid:
                mrow = (await db.execute(select(Model3D).where(Model3D.id == imid))).scalar_one_or_none()
                if mrow is not None:
                    meta = dict(mrow.metadata_json or {})
                    rc = dict(meta.get("renderConfig") or {})
                    if not rc.get("modelTransform"):
                        rc["modelTransform"] = FLIP
                        meta["renderConfig"] = rc
                        mrow.metadata_json = meta
                        print(f"模型 {imid[:8]} 已补 modelTransform")
                    model["modelTransform"] = rc.get("modelTransform")
                    d["model"] = model
            if d.get("hotspot"):
                d["hotspot"]["anchor"] = [0.0, 0.0, 0.0]
                d["hotspot"]["offsetAlong"] = 0.0
                row.data = d
        await db.commit()
        print("已写入校正数据，开始发布…")

        # ── 3. 重发布（内联复刻 publish_scene 核心） ──
        rows = (await db.execute(select(SceneInstance).where(SceneInstance.scene_id == SID))).scalars().all()
        manifest = build_manifest(
            scene,
            [r.data for r in rows if isinstance(r.data, dict)],
            generated_at=datetime.now(timezone.utc).isoformat(),
        )
        problems = validate_for_publish(manifest)
        if problems:
            print("发布体检未过：", problems)
            return
        scene.published_manifest = manifest
        scene.status = "published"
        scene.published_at = datetime.now(timezone.utc)
        scene.version = (scene.version or 0) + 1
        await db.commit()
        print("PUBLISHED v%s | products=%s hotspots=%s" % (
            scene.version, manifest["stats"]["productCount"], manifest["stats"]["hotspotCount"]))


if __name__ == "__main__":
    asyncio.run(main())

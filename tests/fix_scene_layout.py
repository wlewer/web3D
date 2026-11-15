"""
一次性：把已发布场景的两个商品实例重新落位到「空间里合理、尺寸合理、站在地面、热点在商品本体」，
并补运营字段 + 场景默认机位，然后重新发布。

读取优先级：
  1. 若 composer 已在浏览器里自动贴地缩放并保存（scene_instances.data.fit.modelHeightM 有值），
     直接用真实度量反推 scale / 贴地 posY / 热点本体锚点 —— 最精确。
  2. 否则回退估算（商品原生约 3m 高、原点在几何中心）。

用法：
  python tests/fix_scene_layout.py <scene_id> [--estimate]
"""
import asyncio
import json
import os
import sys

# 让脚本能 import 后端包
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))
os.environ.setdefault("PYTHONPATH", os.path.join(ROOT, "backend"))

from sqlalchemy import select
from app.database import async_session_maker
from app.models.scene import Scene, SceneInstance
from app.models.user import User
from app.services import scene_service
from app.services.scene_manifest import build_manifest, validate_for_publish


SID = sys.argv[1] if len(sys.argv) > 1 else "ad221af8-2f36-4106-a33a-bc299ed518c1"
FORCE_ESTIMATE = "--estimate" in sys.argv

# 商品落位（世界坐标，地面 y 由脚本算）：分列在佛像前方，错开不重叠
PLACEMENTS = {
    # modelId -> (x, z, 分类, 副标题, 价格)
    "77966a94-f8fe-4256-bd27-c50c69ae9e24": (-3.2, 5.0, "文创周边", "毛绒 IP · 展台 C 位 · 短绒", "￥199"),
    "08071fef-ecac-41ab-a44c-93547cc67153": (3.2, 5.0, "美食", "招牌汉堡 · 展台 D 位 · 实物复刻", "￥39"),
}


async def main():
    async with async_session_maker() as db:
        scene = (await db.execute(select(Scene).where(Scene.id == SID))).scalar_one_or_none()
        if not scene:
            print("场景不存在", SID)
            return

        rows = (await db.execute(select(SceneInstance).where(SceneInstance.scene_id == SID))).scalars().all()
        seq = 1
        for row in rows:
            d = dict(row.data or {})
            mid = (d.get("model") or {}).get("modelId")
            place = PLACEMENTS.get(mid)
            if not place:
                continue
            px, pz, cat, tagline, price = place

            fit = d.get("fit") or {}
            mh = fit.get("modelHeightM")
            mb = fit.get("modelBottomM")
            if not FORCE_ESTIMATE and mh and mb is not None:
                # 真实度量：scale 已由 composer 反推（≈1.4m 展示高），贴地 posY 已算好
                scale = float(d.get("transform", {}).get("scale") or (1.4 / max(mh, 1e-3)))
                pos_y = -float(mb) * scale
                real_mm = int(round(mh * scale * 1000))
                src = "measured"
            else:
                # 回退估算：原生约 3m 高，原点在中心
                est_h = 3.0
                scale = 1.4 / est_h
                pos_y = -(-est_h / 2) * scale  # bottom≈-est_h/2
                real_mm = int(round(est_h * scale * 1000))
                src = "estimate"

            transform = {
                "position": [px, round(pos_y, 3), pz],
                "rotationY": 0,
                "scale": round(scale, 4),
            }
            # 热点落在商品本体中心（实例局部坐标）：高度取展示高的一半
            body_y = (mh * scale / 2.0) if (not FORCE_ESTIMATE and mh) else (1.4 / 2.0)
            hotspot = {"seq": seq, "anchor": [0.0, round(body_y, 3), 0.0], "offsetAlong": 0.03}

            d["transform"] = transform
            d["hotspot"] = hotspot
            d["fit"] = {
                **fit,
                "modelHeightM": mh,
                "modelBottomM": mb,
                "realHeightMm": real_mm,
                "autoScaled": True,
            }
            info = d.get("info") or {}
            d["info"] = {
                **info,
                "category": cat,
                "tagline": tagline,
                "price": price,
                "summary": f"{d.get('alias')}：{tagline}。",
            }
            row.data = d
            seq += 1
            print(f"  [{mid}] {d.get('alias')} src={src} scale={scale:.3f} posY={pos_y:.3f} real={real_mm}mm -> ({px},{pz})")

        # 场景默认机位：框住商品区（佛像前方地面），让前台初始视角就能看到嵌入的商品
        room = dict(scene.room or {})
        room["defaultCamera"] = {
            "id": "cam-default",
            "label": "展厅初始机位",
            "position": [0.0, 2.2, 13.0],
            "target": [0.0, 1.0, 4.5],
            "zoom": 1,
        }
        scene.room = room

        await db.commit()
        print("已写入落位数据，开始发布…")

        # 重新发布：内联复刻 publish_scene 核心（绕过租户鉴权的数据迁移脚本）
        from datetime import datetime, timezone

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

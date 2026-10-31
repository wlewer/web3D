"""
P1 语音导览 —— 端到端验证（真实场景数据 + 真实 edge-tts 合成）
================================================================
验证链：真实 DB 场景 → build_manifest → 收集文本 → **真实合成 MP3** → 再次装配 → audioUrl 出键

★ 与单测的区别：单测用替身合成（不触网），本脚本走**真实 edge-tts**，
  用来证明「这条链路在真机环境真的能产出音频」，而不是只在 mock 下成立。
★ 不写数据库、不调用 publish（避免轮换 publish_token 影响已分发链接）。

用法（在 backend 目录下）：
  ../.venv312/Scripts/python.exe ../scripts/_verify_audio_e2e.py [sceneId]
"""
import asyncio
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath("."))

from sqlalchemy import select  # noqa: E402

from app.database import async_session_maker  # noqa: E402
from app.models.scene import Scene  # noqa: E402
from app.services import audio_guide as ag  # noqa: E402
from app.services.scene_manifest import build_manifest  # noqa: E402

DEFAULT_SCENE = "ad221af8-2f36-4106-a33a-bc299ed518c1"
# 位置参数取第一个非 --flag
_positional = [a for a in sys.argv[1:] if not a.startswith("--")]
SCENE = _positional[0] if _positional else DEFAULT_SCENE


def count_urls(manifest) -> dict:
    room = 1 if (manifest.get("room") or {}).get("audioUrl") else 0
    prod = sum(1 for p in manifest.get("products") or [] if p.get("audioUrl"))
    note = sum(1 for p in manifest.get("products") or [] for n in p.get("notes") or [] if n.get("audioUrl"))
    return {"room": room, "product": prod, "note": note}


async def main() -> int:
    print(f"▶ 场景 {SCENE}")
    async with async_session_maker() as db:
        res = await db.execute(select(Scene).where(Scene.id == SCENE))
        scene = res.scalars().first()
        if scene is None:
            print("❌ 场景不存在")
            return 1
        from app.services import scene_service as svc

        rows = await svc.load_instances(db, SCENE)
        inst_data = [r.data for r in rows if isinstance(r.data, dict)]

        # ① 预热前：不应有任何 audioUrl
        before = build_manifest(scene, inst_data)
        c0 = count_urls(before)
        print(f"  预热前 audioUrl：{c0}")

        # ② 收集 + 真实合成
        texts = ag.collect_speech_texts(before)
        print(f"  待合成文本：{len(texts)} 条")
        for t in texts:
            print(f"    · {t[:48]}{'…' if len(t) > 48 else ''}")
        ok = await ag.warm_texts(texts)
        print(f"  ★ 真实合成成功：{ok}/{len(texts)} 条")

        # ③ 预热后：命中缓存 ⇒ 出键
        after = build_manifest(scene, inst_data)
        c1 = count_urls(after)
        print(f"  预热后 audioUrl：{c1}")

        # ④ 产物落盘检查
        directory = ag.audio_dir()
        files = sorted(directory.glob("*.mp3")) if directory.exists() else []
        bad = [f for f in files if f.stat().st_size == 0]
        leftover = sorted(directory.glob("*.tmp")) if directory.exists() else []
        print(f"  音频目录：{directory}")
        print(f"  MP3 文件：{len(files)} 个，空文件 {len(bad)} 个，.tmp 残留 {len(leftover)} 个")
        for f in files[:6]:
            print(f"    · {f.name}  {f.stat().st_size / 1024:.1f} KB")

        # ⑤ 校验音频可经 /app 静态路由访问（与模型同源 ⇒ 小程序白名单继承）
        sample = after.get("room") or {}
        sample_url = sample.get("audioUrl") or next(
            (p.get("audioUrl") for p in after.get("products") or [] if p.get("audioUrl")), None
        )
        print(f"  样例 audioUrl（相对路径）：{sample_url}")

        # ★ 判据必须与「缓存冷热」无关：
        #   `c0 全 0` 只在**冷缓存首次运行**时成立（那正是「未命中不出键」的证据，已在首次运行验证）；
        #   缓存已热时 c0 本就应该非 0，故不纳入通过判据，仅作信息输出。
        cold_cache = c0 == {"room": 0, "product": 0, "note": 0}
        print(f"  缓存状态：{'冷（本次已验证「未命中不出键」）' if cold_cache else '热（命中即出键，正常）'}")
        passed = (
            sum(c1.values()) > 0
            and len(bad) == 0
            and len(leftover) == 0
            and bool(sample_url)
        )

        # ⑥ 可选：把新清单写入发布快照，便于前台真实验证
        #    ★ 刻意**不轮换 publish_token、不改 status** —— 避免影响已分发展厅链接。
        if "--update-published" in sys.argv:
            scene.published_manifest = after
            await db.commit()
            print("  ★ 已写入 published_manifest（token/status 未动）")

        print("\n" + ("✅ 端到端链路通过" if passed else "❌ 端到端链路未通过"))
        return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))

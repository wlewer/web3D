"""
语音导览 —— **音色候选样例生成器**（设计方案 §8.3 遗留的产品决策项）
======================================================================
设计里写明「实施 P1 时合成 3~4 个候选样例由用户试听定稿，属产品决策非技术风险」。
本脚本用展厅里的**真实文案**（不是示例句）合成若干候选音色，产出：
    outputs/audio-guide-voices/<voice>.mp3
    outputs/audio-guide-voices/index.html   ← 同屏对比页（直接开就能挨个听）

★ 切换正式音色：环境变量 `AUDIO_GUIDE_VOICE`（默认 zh-CN-XiaoxiaoNeural）。
  ⚠️ hash 四要素含音色 ⇒ **换音色后既有 MP3 全部成为孤儿**（旧 hash 不再命中），
  首次发布会重新合成一遍；这是设计内行为（`audio_guide.tts_hash` 有意把 voice 计入）。

用法（cd backend）：
    ../.venv312/Scripts/python.exe ../scripts/_make_voice_samples.py
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.abspath("."))

from edge_tts import Communicate  # noqa: E402

OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "outputs", "audio-guide-voices"))

VOICES = [
    ("zh-CN-XiaoxiaoNeural", "晓晓 · 女声", "温柔亲和、**知性女解说**，博物馆/展陈场景最常用，当前默认值"),
    ("zh-CN-XiaoyiNeural", "晓伊 · 女声", "清亮年轻、**偏活力**，适合潮玩/文创类年轻化展陈"),
    ("zh-CN-YunxiNeural", "云希 · 男声", "清朗自然、**邻家感**，适合产品讲解、品牌故事"),
    ("zh-CN-YunjianNeural", "云健 · 男声", "浑厚稳重、**纪录片解说腔**，适合文博/历史类空间介绍"),
]

SCENE_ID = "ad221af8-2f36-4106-a33a-bc299ed518c1"
FALLBACK_TEXT = (
    "欢迎来到这座数字展陈空间。眼前的毛绒 IP 摆件采用短绒面料，"
    "是展台的视觉中心；旁边的海鲈鱼标本则记录了沿海渔业的日常。"
    "点击任意展品，即可听到它的专属讲解。"
)


async def pick_sample_text() -> str:
    """取真实展厅文案做样例（比人造例句更能反映实际听感）。"""
    try:
        from sqlalchemy import select

        from app.database import async_session_maker
        from app.models.scene import Scene, SceneInstance
        from app.services import audio_guide as ag

        async with async_session_maker() as db:
            scene = (await db.execute(select(Scene).where(Scene.id == SCENE_ID))).scalars().first()
            parts: list[str] = []
            if scene:
                parts.append(str((scene.room or {}).get("description") or "")[:120])
                rows = (await db.execute(
                    select(SceneInstance).where(SceneInstance.scene_id == SCENE_ID)
                    .order_by(SceneInstance.sort_order.asc(), SceneInstance.id.asc())
                )).scalars().all()
                for r in rows:
                    info = (r.data or {}).get("info") or {}
                    summary = str(info.get("summary") or "").strip()
                    if summary:
                        parts.append(f"{r.alias or ''}。{summary}"[:120])
                        break
            # 去掉书名/引号类符号（TTS 不该把「」读成语气，也不该让听众听到框住原文的痕迹）
            text = ag.clean_for_tts(ag.compose_speech([p for p in parts if p]))
            for ch in "「」『』【】《》":
                text = text.replace(ch, "")
            text = text[:260]
            if len(text) >= 40:
                return text
    except Exception as exc:  # noqa: BLE001 —— 取样例失败不该阻塞生成，回退内置文案
        print(f"⚠️ 取真实文案失败（回退内置样例）：{exc}")
    return FALLBACK_TEXT


async def synth(voice: str, text: str, dest: str) -> int:
    comm = Communicate(text, voice, rate="+0%")
    size = 0
    tmp = dest + ".tmp"
    with open(tmp, "wb") as f:
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                f.write(chunk["data"])
                size += len(chunk["data"])
    os.replace(tmp, dest)
    return size


async def main() -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    text = await pick_sample_text()
    print(f"▶ 样例文案（真实展厅，{len(text)} 字）：\n   {text}\n")
    print(f"▶ 输出目录：{OUT_DIR}")

    rows = []
    for voice, cn, desc in VOICES:
        dest = os.path.join(OUT_DIR, f"{voice}.mp3")
        try:
            size = await synth(voice, text, dest)
            print(f"   ✅ {voice:<26} {size/1024:7.1f} KB")
            rows.append((voice, cn, desc, os.path.basename(dest), size))
        except Exception as exc:  # noqa: BLE001
            print(f"   ❌ {voice:<26} {exc}")
    if not rows:
        print("❌ 全部失败")
        return 1

    items = "\n".join(
        f"""      <tr>
        <td class="v">{cn}</td>
        <td class="d">{desc}</td>
        <td><audio controls preload="none" src="{file}"></audio></td>
        <td class="m"><code>{voice}</code><br><span>{size/1024:.0f} KB</span></td>
      </tr>"""
        for voice, cn, desc, file, size in rows
    )
    html = f"""<!doctype html><meta charset="utf-8">
<title>语音导览 · 音色候选对比</title>
<style>
  body {{ font: 14px/1.7 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
         background:#faf7f0; color:#2b2b2b; margin:0; padding:28px 32px; }}
  h1 {{ font-size:20px; margin:0 0 4px; }}
  .sub {{ color:#7a7367; font-size:13px; margin-bottom:18px; }}
  .text {{ background:#fff; border:1px solid #e3dccd; border-radius:8px; padding:12px 14px;
           margin-bottom:18px; color:#4a4436; }}
  table {{ border-collapse:collapse; width:100%; background:#fff;
           border:1px solid #e3dccd; border-radius:8px; overflow:hidden; }}
  td {{ border-bottom:1px solid #efe8da; padding:12px 14px; vertical-align:middle; }}
  tr:last-child td {{ border-bottom:0; }}
  .v {{ width:110px; font-weight:600; white-space:nowrap; }}
  .d {{ color:#6b6455; }}
  .m {{ width:190px; font-size:12px; color:#8a8271; }}
  code {{ background:#f2ece0; padding:2px 6px; border-radius:4px; }}
  audio {{ width:230px; }}
  .note {{ margin-top:16px; font-size:13px; color:#6b6455; }}
</style>
<h1>语音导览 · 音色候选（同一段真实展陈文案）</h1>
<div class="sub">均为 edge-tts 神经网络声线 · 语速 +0% · 逐条点击播放对比</div>
<div class="text">{text}</div>
<table>
{items}
</table>
<div class="note">
  ⚠️ 这段样例取自**线上真实数据**（空间介绍 + 首个商品简介）。若听到如「前台右栏未选中商品时会展示这段文字」之类的话，
  说明该字段里混入了**给运营看的编辑提示** —— TTS 会把正文里的每个字都读出来，建议在场景设置里把它删掉。<br><br>
  切换正式音色：设置环境变量 <code>AUDIO_GUIDE_VOICE</code>（当前默认 <code>zh-CN-XiaoxiaoNeural</code>），
  重启后端生效。<br>
  注意：hash 四要素包含音色，换音色后既有 MP3 全部成为孤儿，首次发布会重新合成（设计内行为）。
</div>
"""
    index = os.path.join(OUT_DIR, "index.html")
    with open(index, "w", encoding="utf-8") as f:
        f.write(html)
    print(f"\n✅ 对比页：{index}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))

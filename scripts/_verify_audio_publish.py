"""
P1 语音导览 —— **发布链路回归**（真库 · service 层真实调用 · 自带完整还原）
==========================================================================
★ 为什么必须有这个脚本：P1 的发布钩子挂在 `publish_scene → build_manifest` 上，
  属于**核心路径**（项目红线：核心路径改动须独立 PR + 手动回归）。单测证明「函数对」，
  证明不了「真实 DB + 真实快照 + token 轮换 + 还原」这条链路整体不坏。

例行用例（设计方案 §十一 回归清单）：
  R1 发布               —— 快照出 audioUrl；publish_token 轮换；status=published
  R2 改文案 → 再发布    —— 新文本**未命中 ⇒ 该条不出键**（降级而非报错/脏音频）；其余条目键不变
  R3 预热后 → 再发布    —— 该条 audioUrl 回来，且 hash ≠ 旧文（内容寻址必然变）
  R4 还原文案 → 再发布  —— hash 回到 R1 的值（幂等，证明「改文再改回」不留脏数据）
  R5 缓存缺失 → 发布    —— 发布**照常成功**（不 500），仅该条静默不带语音

★ 安全性：脚本在 finally 中完整还原
    场景行：published_manifest / publish_token / status / published_at / version
    实例行：data（改文案那一条）
  并校验还原后与备份逐字节一致 —— 测完不留痕。

用法（必须 cd 到 backend 目录）：
    ../.venv312/Scripts/python.exe ../scripts/_verify_audio_publish.py [sceneId]
"""
import asyncio
import copy
import json
import logging
import os
import sys
import uuid
from types import SimpleNamespace

sys.path.insert(0, os.path.abspath("."))

from sqlalchemy import select  # noqa: E402

from app.database import async_session_maker  # noqa: E402
from app.models.scene import Scene, SceneInstance  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services import audio_guide as ag  # noqa: E402
from app.services import scene_service as svc  # noqa: E402

DEFAULT_SCENE = "ad221af8-2f36-4106-a33a-bc299ed518c1"
_positional = [a for a in sys.argv[1:] if not a.startswith("--")]
SCENE_ID = _positional[0] if _positional else DEFAULT_SCENE

NEW_SUMMARY_BASE = "这是一段回归验证用的临时文案，用于证明内容寻址缓存随正文变化。发布后应当被还原。"
# ★ 每次跑都换一个新后缀 ⇒ 该文本**必然是冷缓存**。
#   R2 的判据建立在「改完文案还没合成过」之上；若沿用固定文案，第二次运行起它已被上一轮
#   缓存（缓存只增不删），R2 就会假绿 —— 实测第二轮就是这样翻出来的。
NEW_SUMMARY = f"{NEW_SUMMARY_BASE}（回归标记 {uuid.uuid4().hex[:6]}）"

# ★ 合成失败是静默的（audio_guide 内部只 logger.warning）⇒ 回归期间挂一个缓冲 handler 捞出来
_LOG_BUF: list[str] = []


class _BufferingHandler(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        _LOG_BUF.append(record.getMessage())


logging.getLogger("app.services.audio_guide").addHandler(_BufferingHandler())
logging.getLogger("app.services.audio_guide").setLevel(logging.WARNING)


def _hash_of(url: str | None) -> str | None:
    """`/app/audio-guide/<hash>.mp3` → `<hash>`（None 表示未出键）。"""
    if not url:
        return None
    base = url.rsplit("/", 1)[-1]
    return base[:-4] if base.endswith(".mp3") else base


def snapshot_urls(manifest) -> dict:
    """{定位: hash}，键带类型前缀便于逐条比对。"""
    out: dict[str, str | None] = {}
    room = manifest.get("room") or {}
    if str(room.get("description") or "").strip():
        out["room"] = _hash_of(room.get("audioUrl"))
    for idx, p in enumerate(manifest.get("products") or []):
        info = p.get("info") or {}
        if str(info.get("summary") or "").strip() or str(info.get("tagline") or "").strip():
            out[f"p{idx}:{p.get('alias')}"] = _hash_of(p.get("audioUrl"))
        for j, n in enumerate(p.get("notes") or []):
            if str(n.get("description") or "").strip():
                out[f"p{idx}n{j}"] = _hash_of(n.get("audioUrl"))
    return out


async def main() -> int:
    print(f"▶ 回归场景 {SCENE_ID}")
    checks: list[tuple[str, bool, str]] = []

    async with async_session_maker() as db:
        scene = (await db.execute(select(Scene).where(Scene.id == SCENE_ID))).scalars().first()
        if scene is None:
            print("❌ 场景不存在")
            return 1

        # ── 0. 备份（finally 还原） ─────────────────────────────────
        bak = {
            "published_manifest": copy.deepcopy(scene.published_manifest),
            "publish_token": scene.publish_token,
            "status": scene.status,
            "published_at": scene.published_at,
            "version": scene.version,
        }
        user = None
        if scene.created_by:
            user = (await db.execute(select(User).where(User.id == scene.created_by))).scalars().first()
        if user is None:
            # 兜底：租户口径与 _scoped 一致即可（不触碰鉴权以外的逻辑）
            user = SimpleNamespace(id=scene.created_by, tenant_id=scene.tenant_id)

        # 挑一条「有 summary」的商品做改文案用例（与前端按钮出现条件同口径）
        target_row = None
        target_key = None
        rows = (await db.execute(
            select(SceneInstance).where(SceneInstance.scene_id == SCENE_ID)
            .order_by(SceneInstance.sort_order.asc(), SceneInstance.id.asc())
        )).scalars().all()
        for r in rows:
            info = (r.data or {}).get("info") or {}
            if str(info.get("summary") or "").strip():
                target_row, target_key = r, "summary"
                break
        if target_row is None:
            print("❌ 未找到带 summary 的商品，无法做「改文案」用例")
            return 1
        bak_data = copy.deepcopy(target_row.data)
        alias = target_row.alias or (target_row.data or {}).get("alias") or "?"
        # ★ 提前取原文摘要：finally 里做还原校验要用，不能依赖 try 内是否已赋值
        orig_summary = str((bak_data.get("info") or {}).get("summary") or "")
        print(f"  改文案目标：{alias}（instance #{target_row.id}）")

        # 本轮「临时文案」合成出的音频 hash（收尾时回收，避免每跑一次多一个孤儿文件）
        temp_key: str | None = None

        def restore_sync():
            for k, v in bak.items():
                setattr(scene, k, v)
            if target_row is not None:
                target_row.data = bak_data

        try:
            # ── R1 首次发布 ────────────────────────────────────────
            token_before = scene.publish_token
            res1 = await svc.publish_scene(db, user, SCENE_ID)
            await db.refresh(scene)
            m1 = snapshot_urls(scene.published_manifest or {})
            hit1 = [k for k, v in m1.items() if v]
            print(f"\n[R1] 发布 OK（v{res1['version']}，{res1['instanceCount']} 商品）")
            print(f"     audioUrl 出键 {len(hit1)}/{len(m1)}，样例 {hit1[:3]}")
            checks.append(("R1 快照出 audioUrl", len(hit1) > 0, f"{len(hit1)}/{len(m1)}"))
            checks.append(("R1 publish_token 轮换", bool(res1["publishToken"]) and res1["publishToken"] != token_before,
                           f"{str(token_before)[:8]}→{str(res1['publishToken'])[:8]}"))
            checks.append(("R1 status=published", scene.status == "published", str(scene.status)))

            # ── R2 改文案 → 立即再发布（**不预热**）────────────────
            data2 = copy.deepcopy(bak_data)
            data2.setdefault("info", {})["summary"] = NEW_SUMMARY
            target_row.data = data2
            await db.commit()
            res2 = await svc.publish_scene(db, user, SCENE_ID)
            await db.refresh(scene)
            m2 = snapshot_urls(scene.published_manifest or {})
            key_p = next((k for k in m2 if k.startswith("p") and alias in k), None)
            others_same = all(m2.get(k) == m1.get(k) for k in m1 if k != key_p)
            print(f"\n[R2] 改文案后不预热直接发布 → {'OK（未 500）' if res2 else '失败'}")
            print(f"     被改条目 {key_p}：{m1.get(key_p)} → {m2.get(key_p)}（期望 None=未命中降级）")
            checks.append(("R2 改文后发布不报错", True, f"v{res2['version']}"))
            checks.append(("R2 新文案未命中 ⇒ 不出键", key_p is not None and m2.get(key_p) is None, str(m2.get(key_p))))
            checks.append(("R2 其余条目键不变", others_same, "全部一致" if others_same else "有漂移"))

            # ── R3 预热 → 再发布 ───────────────────────────────────
            live = await svc.get_live_manifest(db, user, SCENE_ID)
            live_texts = ag.collect_speech_texts(live.get("data") or {})
            print(f"\n[R3] 实时清单收集到待预热文本 {len(live_texts)} 条")
            warmed = await ag.warm_texts(live_texts)
            if warmed == 0:
                # ★ _synth 的失败是**静默**的（只 logger.warning）⇒ 回归脚本必须把原因吐出来，
                #   否则 "R3 预热 0 条" 无法区分「全部命中」与「出网失败」，排障只能靠猜。
                print(f"  ⚠️ 本轮未合成任何音频，可能为出网失败。捕获到的原因：")
                for msg in _LOG_BUF or ["（无 audio-guide 日志）"]:
                    print(f"     · {msg[:160]}")
            res3 = await svc.publish_scene(db, user, SCENE_ID)
            await db.refresh(scene)
            m3 = snapshot_urls(scene.published_manifest or {})
            temp_key = m3.get(key_p)
            print(f"\n[R3] 预热 {warmed} 条后再发布 → {temp_key}（期望非空且与旧不同）")
            checks.append(("R3 预热后 audioUrl 回来", bool(m3.get(key_p)), str(m3.get(key_p))))
            checks.append(("R3 hash 随正文变化", bool(m3.get(key_p)) and m3.get(key_p) != m1.get(key_p),
                           f"{str(m1.get(key_p))[:8]}→{str(m3.get(key_p))[:8]}"))

            # ── R4 还原文案 → 再发布（幂等）─────────────────────────
            target_row.data = bak_data
            await db.commit()
            await svc.publish_scene(db, user, SCENE_ID)
            await db.refresh(scene)
            m4 = snapshot_urls(scene.published_manifest or {})
            print(f"\n[R4] 还原文案后再发布 → {m4.get(key_p)}（期望 ==R1 的 {m1.get(key_p)}）")
            checks.append(("R4 改回原文 hash 幂等", m4.get(key_p) == m1.get(key_p), str(m4.get(key_p))))

            # ── R5 缓存缺失 → 发布仍成功（降级）────────────────────
            target_hash = m4.get(key_p)
            moved = None
            mp3 = ag.audio_dir() / f"{target_hash}.mp3"
            if mp3.exists():
                moved = mp3.with_suffix(".mp3.regbak")
                mp3.rename(moved)
            try:
                res5 = await svc.publish_scene(db, user, SCENE_ID)
                await db.refresh(scene)
                m5 = snapshot_urls(scene.published_manifest or {})
                print(f"\n[R5] 删掉该条缓存后发布 → {'成功' if res5 else '失败'}，该条 audioUrl={m5.get(key_p)}（期望 None）")
                checks.append(("R5 缓存缺失发布仍成功", bool(res5), f"v{res5['version']}"))
                checks.append(("R5 缺失条目静默降级不出键", m5.get(key_p) is None, str(m5.get(key_p))))
                rest5 = [k for k, v in m5.items() if v and k != key_p]
                checks.append(("R5 其余条目不受影响", len(rest5) >= len(hit1) - 1, f"{len(rest5)} 条仍带语音"))
            finally:
                if moved is not None and moved.exists():
                    moved.rename(mp3)
            checks.append(("R5 缓存目录全程无 .tmp 残留", len(list(ag.audio_dir().glob("*.tmp"))) == 0,
                           str(len(list(ag.audio_dir().glob('*.tmp'))))))
        finally:
            # ── 还原 ────────────────────────────────────────────────
            restore_sync()
            await db.commit()
            # 顺手回收本轮为「临时文案」合成的 MP3（原文案那份必须留着）
            _origin = m1.get(key_p) if key_p else None
            if temp_key and temp_key != _origin:
                _f = ag.audio_dir() / f"{temp_key}.mp3"
                if _f.exists():
                    _f.unlink()
                    print(f"  🧹 已回收本轮临时音频 {temp_key[:8]}….mp3")
            same_doc = json.dumps(scene.published_manifest, sort_keys=True, ensure_ascii=False) == json.dumps(
                bak["published_manifest"], sort_keys=True, ensure_ascii=False)
            same_row = json.dumps(target_row.data, sort_keys=True, ensure_ascii=False) == json.dumps(
                bak_data, sort_keys=True, ensure_ascii=False)
            same_rest = (scene.publish_token == bak["publish_token"] and scene.status == bak["status"]
                         and scene.published_at == bak["published_at"] and scene.version == bak["version"])
            print("\n──── 还原校验 ────")
            checks.append(("★ 快照已还原", same_doc, "一致" if same_doc else "不一致"))
            checks.append(("★ 实例文案已还原", same_row, f"summary={orig_summary[:16] if orig_summary else ''}…"))
            checks.append(("★ token/status/version 已还原", same_rest,
                           f"token={str(bak['publish_token'])[:8]}… status={bak['status']} v{bak['version']}"))

    print("\n════ 回归结果 ════")
    failed = 0
    for name, ok, detail in checks:
        print(f"  {'✅' if ok else '❌'} {name}  ——  {detail}")
        if not ok:
            failed += 1
    print(f"\n{'✅ 发布链路回归全部通过' if failed == 0 else f'❌ {failed} 项未通过'}（共 {len(checks)} 项）")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))

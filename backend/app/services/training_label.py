"""训练成品的人类可读命名（显示名），技术 uid 保持不变。

命名规范（2026-12-01 用户定调）：
  <模型名>·<动作/时刻>·<机位>v·<步数>步
例：RobotExpressive·m15·24v·1000步

- 模型名：采集会话 model_key（去 URL/扩展名、首字母大写）→ 否则 family_key → 否则导入包 uid；
- 动作/时刻：导入包 manifest 的 moment / note（提取 @momentNN / 关键词）；
- 机位：meta.image_count；
- 步数：meta.final_step / train_iters。
"""
from __future__ import annotations

import json
import re


def _pretty_model(session, meta: dict) -> str:
    raw = ""
    if session is not None:
        raw = (getattr(session, "model_key", "") or "").strip()
        if not raw or raw.startswith("orbit_") or raw.startswith("file:sha256:"):
            raw = (getattr(session, "family_key", "") or "").strip()
    raw = raw or str((meta or {}).get("capture_family_key") or "")
    if not raw:
        raw = str((meta or {}).get("import_uid") or "素材")
    if raw.startswith(("http://", "https://")):
        raw = raw.rstrip("/").split("/")[-1]
    raw = re.sub(r"\.(glb|gltf|spz)$", "", raw, flags=re.I)
    raw = raw.split("?")[0]
    if raw.lower().startswith("file:sha256:"):
        raw = "素材"
    raw = raw.replace("_", " ").replace("-", " ").strip()
    if raw.lower().startswith("orbit "):
        raw = "素材"
    raw = raw[:40] or "素材"
    return raw[:1].upper() + raw[1:]


def _action_tag(manifest: dict) -> str:
    if not isinstance(manifest, dict):
        return ""
    note = str(manifest.get("note") or "").strip()
    # 录制/导入命名形如 "Idle m19"：保留动作名 + 时刻，避免 Dance/Idle 同名混淆
    m2 = re.match(r"^\s*([A-Za-z][A-Za-z0-9_-]*)\s+m(\d+)\s*$", note)
    if m2:
        return f"{m2.group(1)}·m{m2.group(2)}"
    m3 = re.match(r"^\s*([A-Za-z][A-Za-z0-9_-]*)\s+S(\d+)\s+m(\d+)\s*$", note)
    if m3:
        return f"{m3.group(1)}·S{m3.group(2)}·m{m3.group(3)}"
    moment = str(manifest.get("moment") or "").strip()
    if moment:
        return f"m{moment}" if moment.isdigit() else moment[:12]
    m = re.search(r"moment\s*(\d+)", note, flags=re.I)
    if m:
        return f"m{m.group(1)}"
    if note:
        first = re.split(r"[,;，；]", note)[0].strip()
        # 测试/实验备注不进显示名（hull test / ceiling / fallback 之类无信息量）
        if re.search(r"hull|test|ceiling|fallback|no-points|seed", first, flags=re.I):
            return ""
        return re.sub(r"[^0-9A-Za-z_\-\u4e00-\u9fa5 ]+", "", first)[:16]
    return ""


def build_display_name(base: str, meta: dict, session=None, name_override: str = "") -> str:
    meta = meta or {}
    manifest = {}
    if session is not None:
        _mj = getattr(session, "manifest_json", None) or getattr(session, "manifest", None)
        if isinstance(_mj, str):
            try:
                _mj = json.loads(_mj)
            except Exception:
                _mj = None
        if isinstance(_mj, dict):
            manifest = _mj
    if not manifest:
        if isinstance(meta.get("capture_manifest"), dict):
            manifest = meta["capture_manifest"]
        elif isinstance(meta.get("manifest"), dict):
            manifest = meta["manifest"]
    model = (name_override or "").strip() or _pretty_model(session, meta)
    action = _action_tag(manifest)
    version = str(manifest.get("version") or "").strip()
    views = meta.get("image_count")
    step = meta.get("final_step") or meta.get("train_iters") or meta.get("iters")
    parts = [model]
    if version and version.lower() not in action.lower():
        parts.append(version)
    if action:
        parts.append(action)
    if isinstance(views, int) and views > 0:
        parts.append(f"{views}v")
    if isinstance(step, int) and step > 0:
        parts.append(f"{step}步")
    return "·".join(parts)

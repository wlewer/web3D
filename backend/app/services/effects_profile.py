# -*- coding: utf-8 -*-
"""L1-L4 特效档案：内置默认 / 三层解析（引擎→菜单→模型，后者覆盖前者）。

只读解析，不碰渲染实现；viewer 侧由 m38-wb-effects.js 消费（失败回退内置默认）。
"""
from __future__ import annotations

import copy
from datetime import datetime
import hashlib
import json
import re
import logging
import uuid
from typing import Any, Optional

from sqlalchemy import select

from app.database import async_session_maker
from app.models.effect_pattern import EffectPattern
from app.models.effect_profile import EffectProfile
from app.models.model import Model3D
from app.models.render_engine import RenderEngine
from app.models.website_template import NavMenu

logger = logging.getLogger(__name__)

DEFAULT_KEY = "default"
SCHEMA = "wb-effects/v1"

# ★ 内置默认档案 = 2026-11-22 线上硬编码值（后台未发布时行为不变）
BUILTIN_PROFILE: dict[str, Any] = {
    "schema": SCHEMA,
    "id": "default@1",
    "name": "内置默认（石墨→陶土→彩层→写实）",
    "durations": {"presets": [8, 15, 30], "auto": {"min": 12, "max": 45}, "wipeMs": 0},   # wipeMs: 0=自适应(3.2~6s)；>0 显式覆盖擦拭时长
    "tiers": [
        {"key": "L1", "share": 0.25, "grade": "grayscale(0.85) contrast(1.10) brightness(1.02)",
         "tone": 1.0, "colorMix": 0.35, "skelRatio": 0.35, "dust": True,
         "minWatchMs": 800, "maxWatchMs": 3000},
        # ★ 2026-11-22 锚点口径：tone/colorMix/skelScale 由 m15(quad)/m27(LOD) 直接消费，
        #   数值必须等于改前硬编码常量（不给档案时行为也不变）：
        #   L2.tone = FILL_TONE_MIN(0.55)；L4.skelScale = 0.93（保留细颗粒层）。
        {"key": "L2", "share": 0.35, "grade": "sepia(0.42) contrast(1.12) brightness(0.98)",
         "tone": 0.55, "colorMix": 0.35},
        # ★ 2026-11-24 用户参考帧 + A/B 实测收敛：旧 saturate(1.40) 导致 L3 比成片艳 1.11~1.53×（过冲后
        #   在 L4 回落，观感"彩过头再压回"）。收到 1.18/1.08 后 L3 satRel≈1.00~1.11，保持"彩层"但不越界。
        {"key": "L3", "share": 0.25, "grade": "saturate(1.18) brightness(1.08)",
         "colorMix": 1.0, "pattern": "radial"},
        # ★ 2026-11-22 L4 = 最终写实帧：不调色、不覆盖后处理，成片严格等于官方 settings.json 渲染。
        #   （旧档 contrast1.18/brightness0.97 + 暗角0.26 + dehaze0.35 会让成片整体压暗、偏离源文件。）
        {"key": "L4", "share": 0.15, "grade": "",
         "tone": 1.0, "colorMix": 1.0, "skelScale": 0.93},
    ],
    "routes": {
        "quad": {"order": "cpu-texture", "dust": "shader"},
        "lod": {"order": "position-key", "levelBias": {"L1": "coarse", "L4": "finest"}},
    },
    "poster": {"liftOn": "first-lit"},
}


def _checksum(payload: Any) -> str:
    try:
        raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()
    except Exception:  # noqa: BLE001
        return ""


def deep_merge(base: Any, over: Any) -> Any:
    """字典递归合并；列表/标量整体替换（档案覆盖语义）。"""
    if isinstance(base, dict) and isinstance(over, dict):
        out = copy.deepcopy(base)
        for k, v in over.items():
            out[k] = deep_merge(out.get(k), v) if isinstance(out.get(k), dict) and isinstance(v, dict) else copy.deepcopy(v)
        return out
    return copy.deepcopy(over)


async def ensure_default() -> None:
    """幂等播种内置默认档案（表为空时）。"""
    try:
        async with async_session_maker() as db:
            row = (await db.execute(
                select(EffectProfile).where(EffectProfile.profile_key == DEFAULT_KEY)
            )).scalars().first()
            if row:
                # ★ 2026-11-22 一次性迁移：未动过的内置种子（version=1 且无创建人）仍是
                #   旧的“展示用占位值”（L2 tone .85 / L4 skelScale 1.0）；换成与运行时常量
                #   一致的锚点。用户改过的档案（version>1 或有创建人）一律不碰。
                new_sum = _checksum(BUILTIN_PROFILE)
                if row.version == 1 and not row.created_by and row.checksum != new_sum:
                    row.payload = copy.deepcopy(BUILTIN_PROFILE)
                    row.checksum = new_sum
                    await db.commit()
                    logger.info("[effects] default seed refreshed to runtime anchor values")
                return
            db.add(EffectProfile(
                id=str(uuid.uuid4()), profile_key=DEFAULT_KEY, name=BUILTIN_PROFILE["name"],
                version=1, schema_version=SCHEMA,
                payload=copy.deepcopy(BUILTIN_PROFILE), status="published",
                checksum=_checksum(BUILTIN_PROFILE),
            ))
            await db.commit()
            logger.info("[effects] seeded builtin default profile")
    except Exception as e:  # noqa: BLE001
        logger.warning("[effects] ensure_default failed: %s", e)


def _parse_ref(ref: Any) -> Optional[dict]:
    """引用写法：`"default"` / `"default@2"` / `{"profile":"default@1","overrides":{...}}`。"""
    if not ref:
        return None
    if isinstance(ref, str):
        return {"profile": ref}
    if isinstance(ref, dict):
        return copy.deepcopy(ref)
    return None


async def _load_ref(db, ref: Any) -> Optional[dict]:
    r = _parse_ref(ref)
    if not r:
        return None
    base: Any = None
    pkey = r.get("profile")
    if isinstance(pkey, str) and pkey:
        key, _, ver = pkey.partition("@")
        q = select(EffectProfile).where(EffectProfile.profile_key == key)
        if ver.isdigit():
            q = q.where(EffectProfile.version == int(ver))
        row = (await db.execute(q)).scalars().first()
        if row:
            base = row.payload
        elif key == DEFAULT_KEY:
            base = BUILTIN_PROFILE
    if base is None:
        base = {}
    overrides = r.get("overrides") if isinstance(r.get("overrides"), dict) else {
        k: v for k, v in r.items() if k not in ("profile", "overrides")
    }
    return deep_merge(base, overrides or {})


def _ref_label(ref: Any) -> str:
    r = _parse_ref(ref)
    if not r:
        return ""
    p = r.get("profile")
    return str(p) if isinstance(p, str) else "inline"


async def resolve(engine_key: str = "", engine_version: str = "", menu_id: str = "",
                  model_id: str = "", key: str = "") -> dict:
    """解析最终档案：内置默认 → 引擎 → 菜单 → 模型（越具体越优先）。"""
    await ensure_default()
    result = copy.deepcopy(BUILTIN_PROFILE)
    sources = [{"scope": "builtin", "profile": "default@1"}]

    async with async_session_maker() as db:
        # ★★ 2026-11-25 闭环缺口：库里的 default 档案原本不进解析链（只有内置+绑定）
        #   ⇒ 后台改「默认档案」对画面毫无影响。现加一层：内置之上、引擎之下（未编辑时与内置等价，零回归）。
        drow = (await db.execute(
            select(EffectProfile).where(EffectProfile.profile_key == DEFAULT_KEY)
        )).scalars().first()
        if drow and (drow.status or "published") == "published":
            result = deep_merge(result, drow.payload or {})
            sources.append({"scope": "default", "profile": f"{DEFAULT_KEY}@{drow.version}"})

        # 直接指定档案（预览/排障）：?key=xxx
        if key:
            row = (await db.execute(
                select(EffectProfile).where(EffectProfile.profile_key == key)
            )).scalars().first()
            if row:
                return {"profile": deep_merge(BUILTIN_PROFILE, row.payload),
                        "sources": [{"scope": "explicit", "profile": f"{key}@{row.version}"}]}

        layers: list[tuple[str, Any, dict]] = []

        if engine_key:
            q = select(RenderEngine).where(RenderEngine.engine_key == engine_key)
            rows = []
            if engine_version:
                rows = (await db.execute(q.where(RenderEngine.version == engine_version)
                                         .order_by(RenderEngine.priority.desc()))).scalars().all()
            if not rows:   # 版本未精确命中 ⇒ 回落到该引擎的 stable/最高优先级（配置不该因版本号写法失效）
                rows = (await db.execute(q.order_by(RenderEngine.priority.desc()))).scalars().all()
            eng = next((x for x in rows if (x.status or "") == "stable"), rows[0] if rows else None)
            if eng:
                ref = (eng.entry_params or {}).get("effects")
                if ref:
                    layers.append(("engine", ref, {"engine_key": engine_key, "version": eng.version}))

        if menu_id:
            menu = (await db.execute(select(NavMenu).where(NavMenu.id == menu_id))).scalars().first()
            cfg = (menu.config or {}) if menu else {}
            ref = ((cfg.get("render_engine") or {}).get("effects")) or cfg.get("effects")
            if ref:
                layers.append(("menu", ref, {"menu_id": menu_id}))

        if model_id:
            m = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalars().first()
            meta = m.metadata_json if m else None
            if isinstance(meta, str):
                try:
                    meta = json.loads(meta)
                except Exception:  # noqa: BLE001
                    meta = {}
            meta = meta or {}
            rc = meta.get("renderConfig") or meta.get("render_config") or {}
            ref = rc.get("effects") if isinstance(rc, dict) else None
            if ref:
                layers.append(("model", ref, {"model_id": model_id}))

        for scope, ref, meta in layers:
            part = await _load_ref(db, ref)
            if part:
                result = deep_merge(result, part)
                sources.append({"scope": scope, **meta, "profile": _ref_label(ref)})

    return {"profile": result, "sources": sources}


class ProfileValidationError(ValueError):
    pass


def _validate_payload(payload: Any) -> dict:
    if not isinstance(payload, dict):
        raise ProfileValidationError("payload 必须是对象")
    tiers = payload.get("tiers")
    if not isinstance(tiers, list):
        raise ProfileValidationError("payload.tiers 必须是数组")
    keys = [str((t or {}).get("key") or "") for t in tiers if isinstance(t, dict)]
    if sorted(set(keys)) != ["L1", "L2", "L3", "L4"]:
        raise ProfileValidationError("tiers 必须恰好包含 L1/L2/L3/L4")
    for t in tiers:
        g = (t or {}).get("grade")
        if g is not None and not isinstance(g, str):
            raise ProfileValidationError("tier.grade 必须是字符串")
    dur = payload.get("durations")
    if dur is not None:
        presets = dur.get("presets") if isinstance(dur, dict) else None
        if presets is not None and (not isinstance(presets, list) or not all(isinstance(x, (int, float)) and x > 0 for x in presets)):
            raise ProfileValidationError("durations.presets 必须是正数数组")
    if not payload.get("schema"):
        payload = {**payload, "schema": SCHEMA}
    return payload


async def get_profile(key: str) -> Optional[dict]:
    await ensure_default()
    async with async_session_maker() as db:
        row = (await db.execute(select(EffectProfile).where(EffectProfile.profile_key == key))).scalars().first()
        if not row:
            return None
        return {"id": row.id, "key": row.profile_key, "name": row.name, "version": row.version,
                "schema": row.schema_version, "status": row.status, "checksum": row.checksum,
                "payload": row.payload}


async def save_profile(key: str, payload: Any, name: str = "", status: str = "published",
                       actor_id: str = "", actor_name: str = "") -> dict:
    """新增/更新档案（版本+1），写审计。仅后台 admin 调用。"""
    from sqlalchemy import func as sa_func
    from app.models.audit_log import AuditLog

    key = (key or "").strip()
    if not key or len(key) > 64:
        raise ProfileValidationError("档案 key 非法")
    data = _validate_payload(copy.deepcopy(payload))
    checksum = _checksum(data)
    async with async_session_maker() as db:
        row = (await db.execute(select(EffectProfile).where(EffectProfile.profile_key == key))).scalars().first()
        before = None
        if row:
            before = {"version": row.version, "checksum": row.checksum, "name": row.name, "status": row.status}
            row.payload = data
            row.name = name or row.name or key
            row.status = status or row.status or "published"
            row.version = (row.version or 1) + 1
            row.checksum = checksum
            row.schema_version = data.get("schema") or SCHEMA
        else:
            row = EffectProfile(
                id=str(uuid.uuid4()), profile_key=key, name=name or key, version=1,
                schema_version=data.get("schema") or SCHEMA, payload=data,
                status=status or "published", checksum=checksum, created_by=actor_id or None,
            )
            db.add(row)
        db.add(AuditLog(
            user_id=actor_id or None, username=actor_name or None,
            action=("update" if before else "create"), target_type="effect_profile",
            target_id=key, target_name=(name or key), status=status or "published",
            detail=json.dumps({"version": row.version, "checksum": checksum, "before": before}, ensure_ascii=False),
        ))
        await db.commit()
        return {"key": key, "version": row.version, "checksum": checksum,
                "status": row.status, "name": row.name}


async def list_profiles() -> list[dict]:
    await ensure_default()
    async with async_session_maker() as db:
        rows = (await db.execute(select(EffectProfile).order_by(EffectProfile.profile_key))).scalars().all()
        return [{
            "id": r.id, "key": r.profile_key, "name": r.name, "version": r.version,
            "schema": r.schema_version, "status": r.status, "checksum": r.checksum,
            "updated_at": r.updated_at.isoformat() if r.updated_at else None,
        } for r in rows]


# ───────────────────────── 图案目录/覆盖（2026-11-22） ─────────────────────────
async def report_patterns(items: list) -> dict:
    """viewer 上报自身目录（key/label/hint/knobs）；只更新元数据，不覆盖后台覆盖项。"""
    n = 0
    async with async_session_maker() as db:
        for it in (items or [])[:200]:
            if not isinstance(it, dict):
                continue
            key = str(it.get("key") or "").strip()
            if not key or len(key) > 64:
                continue
            label = str(it.get("label") or key)[:120]
            hint = str(it.get("hint") or "")[:200]
            kind = str(it.get("kind") or "")[:32]
            knobs = it.get("knobs") if isinstance(it.get("knobs"), list) else []
            knobs = knobs[:24]
            row = (await db.execute(select(EffectPattern).where(EffectPattern.key == key))).scalars().first()
            if row:
                if getattr(row, "base", None):
                    continue   # ★ 后台预设行不被 viewer 上报覆盖
                row.label, row.hint, row.kind, row.knobs = label, hint, kind, knobs
                if isinstance(it.get("lod"), bool):
                    row.lod = bool(it.get("lod"))
                row.reported_at = datetime.now()
            else:
                db.add(EffectPattern(key=key, label=label, hint=hint, kind=kind, knobs=knobs,
                                     enabled=True, default_params={},
                                     lod=(it.get("lod") if isinstance(it.get("lod"), bool) else None)))
            n += 1
        await db.commit()
    return {"ok": True, "count": n}


async def list_patterns() -> list[dict]:
    async with async_session_maker() as db:
        rows = (await db.execute(select(EffectPattern))).scalars().all()
    rows.sort(key=lambda r: (r.sort is None, r.sort if r.sort is not None else 0, r.key))
    return [{
        "key": r.key, "label": r.label, "hint": r.hint, "kind": r.kind,
        "knobs": r.knobs or [], "enabled": bool(r.enabled),
        "sort": r.sort, "default_params": r.default_params or {},
        "base": getattr(r, "base", None), "is_preset": bool(getattr(r, "base", None)),
        "lod": getattr(r, "lod", None),
        "reported_at": r.reported_at.isoformat() if r.reported_at else None,
    } for r in rows]


async def update_pattern(key: str, enabled=None, sort=None, default_params=None,
                         actor_id: str = "", actor_name: str = "", clear_sort: bool = False) -> dict:
    from app.models.audit_log import AuditLog
    async with async_session_maker() as db:
        row = (await db.execute(select(EffectPattern).where(EffectPattern.key == key))).scalars().first()
        if not row:
            raise ProfileValidationError("pattern 不存在（先打开一次 viewer 上报目录）")
        if enabled is not None:
            row.enabled = bool(enabled)
        if clear_sort:
            row.sort = None
        elif sort is not None:
            row.sort = int(sort)
        if default_params is not None:
            if not isinstance(default_params, dict) or len(default_params) > 24:
                raise ProfileValidationError("default_params 必须是不超过 24 项的字典")
            row.default_params = default_params
        row.updated_by = actor_id or None
        db.add(AuditLog(
            user_id=actor_id or None, username=actor_name or None, action="update",
            target_type="effect_pattern", target_id=key, target_name=row.label or key,
            status="enabled" if row.enabled else "disabled",
            detail=json.dumps({"enabled": row.enabled, "sort": row.sort,
                               "default_params": row.default_params or {}}, ensure_ascii=False),
        ))
        await db.commit()
        return {"key": row.key, "enabled": bool(row.enabled), "sort": row.sort,
                "default_params": row.default_params or {}}


async def create_preset(key: str, label: str, base: str, default_params=None,
                        enabled: bool = True, sort=None,
                        actor_id: str = "", actor_name: str = "") -> dict:
    """★ 2026-11-25 后台可扩展：基于已有算法创建一个变体（base + params）。
    引擎端不需要改代码：看图面板把它当卡片，点击时映射到 base 并带上参数。"""
    from app.models.audit_log import AuditLog
    key = (key or "").strip()
    base = (base or "").strip()
    if not re.match(r"^[A-Za-z0-9_:-]{1,64}$", key):
        raise ProfileValidationError("key 只能含字母/数字/_/-/:，≤ 64 字符")
    if not base:
        raise ProfileValidationError("base 必填（基准算法 key）")
    if not isinstance(default_params, dict) or len(default_params) > 24:
        raise ProfileValidationError("default_params 必须是不超过 24 项的字典")
    async with async_session_maker() as db:
        exists = (await db.execute(select(EffectPattern).where(EffectPattern.key == key))).scalars().first()
        if exists:
            raise ProfileValidationError("预设 key 已存在（与内置/已有预设重名）")
        base_row = (await db.execute(select(EffectPattern).where(EffectPattern.key == base))).scalars().first()
        if not base_row:
            raise ProfileValidationError("基准算法不存在（先打开一次 viewer 上报目录）")
        if getattr(base_row, "base", None):
            raise ProfileValidationError("base 必须是内置算法，不能指向另一个预设")
        row = EffectPattern(
            key=key, label=(label or key)[:120], hint="Preset", kind="preset",
            knobs=None, enabled=bool(enabled), sort=(int(sort) if sort is not None else None),
            default_params=default_params or {}, base=base,
            updated_by=actor_id or None,
        )
        db.add(row)
        db.add(AuditLog(
            user_id=actor_id or None, username=actor_name or None, action="create",
            target_type="effect_pattern", target_id=key, target_name=row.label,
            status="enabled" if row.enabled else "disabled",
            detail=json.dumps({"base": base, "default_params": row.default_params}, ensure_ascii=False),
        ))
        await db.commit()
        return {"key": row.key, "label": row.label, "base": base, "enabled": bool(row.enabled),
                "sort": row.sort, "default_params": row.default_params or {}}


async def delete_preset(key: str, actor_id: str = "", actor_name: str = "") -> dict:
    """删除后台预设（仅限 base 非空；内置算法不可删）。"""
    from app.models.audit_log import AuditLog
    async with async_session_maker() as db:
        row = (await db.execute(select(EffectPattern).where(EffectPattern.key == key))).scalars().first()
        if not row:
            raise ProfileValidationError("preset 不存在")
        if not getattr(row, "base", None):
            raise ProfileValidationError("内置算法不可删除（只能停用）")
        await db.delete(row)
        db.add(AuditLog(
            user_id=actor_id or None, username=actor_name or None, action="delete",
            target_type="effect_pattern", target_id=key, target_name=row.label or key,
            status="deleted", detail="{}",
        ))
        await db.commit()
        return {"ok": True, "key": key}

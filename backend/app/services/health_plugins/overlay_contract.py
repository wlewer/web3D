# -*- coding: utf-8 -*-
"""插件：悬浮层卡片 kind 的三方契约（后端白名单 / 前端类型 / 渲染注册表）。

★ 为什么值得单独一条巡检：卡片 kind 是**三处名单**，漏改任一处都不报错，症状是
  「编辑器能选、展厅不显示」或「清单里有、渲染成白盒」——这类静默降级在本仓
  面板时代已经发生过一次（`types.ts:825-827` 的注释就是那次事故留痕）。

判据（只读源码，不改文件、不跑构建）：
  ① 后端 `scene_manifest._CARD_KINDS`（快照放行集合）；
  ② 前端 `scene-composer/types.ts` 的 `SCENE_CARD_KINDS`（编辑器校验集合）；
  ③ `overlay/cardRegistry.tsx` 的 `CARD_REGISTRY` 是否**逐个提到**这些 kind
     （TS 有穷尽检查，但源码被手改成 `Record<string,…>` 时检查会失效，故做字符串级兜底）。
三者不一致即报 medium：它不会让页面崩，但会让作者配好的东西在另一端消失。

边界：只读三份源码文本 + 导入一个常量；不执行前端构建、不连库、不改文件。
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import List

from app.services.platform_health import register_check, Ctx

# backend/app/services/health_plugins/overlay_contract.py → 项目根
_ROOT = Path(__file__).resolve().parents[4]
_TYPES_TS = _ROOT / "src" / "web-frontend" / "src" / "admin" / "modules" / "scene-composer" / "types.ts"
_REGISTRY_TSX = _ROOT / "src" / "web-frontend" / "src" / "overlay" / "cardRegistry.tsx"


def _backend_kinds() -> List[str]:
    from app.services.scene_manifest import _CARD_KINDS  # 单一真源，不复制字面量
    return list(_CARD_KINDS)


def _frontend_kinds() -> List[str]:
    """从 types.ts 抠出 `SCENE_CARD_KINDS` 的字符串字面量（解析失败返回空 → 不下结论）。"""
    try:
        src = _TYPES_TS.read_text(encoding="utf-8")
    except OSError:
        return []
    m = re.search(r"SCENE_CARD_KINDS[^=]*=\s*\[([^\]]*)\]", src)
    if not m:
        return []
    return re.findall(r"'([a-z-]+)'", m.group(1))


@register_check(
    "overlay_contract", scope="pipeline", order=36,
    title="悬浮层卡片 kind 三方契约（后端/类型/渲染注册表）",
    default_severity="medium",
    module="场景悬浮层 / 清单契约",
    route="/admin/scene-composer",
    description="比对后端 _CARD_KINDS、前端 SCENE_CARD_KINDS、overlay/cardRegistry 三处名单："
                "任一处漏改的症状是「编辑器能选、展厅不显示」这类静默降级，编译期看不见。",
    boundary="只读三份源码文本并导入一个常量；不跑前端构建、不连库、不写文件。",
)
def check_overlay_contract(ctx: Ctx) -> list:
    be = _backend_kinds()
    fe = _frontend_kinds()
    if not be or not fe:
        return []   # 抠不到源码就不下结论（宁可漏报不误报）

    issues = []
    only_be = sorted(set(be) - set(fe))
    only_fe = sorted(set(fe) - set(be))
    if only_be or only_fe:
        parts = []
        if only_be:
            parts.append(f"后端有前端没有：{'、'.join(only_be)}")
        if only_fe:
            parts.append(f"前端有后端没有：{'、'.join(only_fe)}")
        issues.append({
            "kind": "overlay_card_kind_drift", "severity": "medium", "subject": "card kinds",
            "detail": "卡片 kind 名单不一致（" + "；".join(parts) + "）"
                      " ⇒ 编辑器/展厅会出现「能选但不显示」或「清单里有但渲染白盒」",
        })

    # 渲染注册表兜底：每个 kind 名称都应在 cardRegistry 出现（防被改成宽松 Record）
    try:
        reg_src = _REGISTRY_TSX.read_text(encoding="utf-8")
    except OSError:
        reg_src = ""
    if reg_src:
        missing = [k for k in be if f"{k}:" not in reg_src and f"'{k}'" not in reg_src and f'"{k}"' not in reg_src]
        if missing:
            issues.append({
                "kind": "overlay_card_registry_missing", "severity": "medium", "subject": "cardRegistry",
                "detail": f"overlay/cardRegistry 未注册 {len(missing)} 个 kind（{'、'.join(missing)}）"
                          " ⇒ 该类型卡片在展厅不渲染（白盒/空白）",
            })
    return issues

"""
SceneManifest v3 装配器（前台展厅消费契约）
==========================================

依据：docs/02-设计文档/3DGS空间展厅-场景编排与标注编辑器规格-v1.0.md §5

设计要点
--------
1. **3D 锚定**（v3 相对 v2 的根本改动）：作废 2D `fx/fy` 百分比锚点，改为
   实例局部坐标 `anchor` + 实例摆放矩阵 `transform`。理由：前台相机一动，
   2D 百分比立刻漂移；而 3D 锚点随矩阵自动跟随，一次标注永久有效。

2. **worldAnchor 预计算**：为免前台重复实现坐标链，这里预计算世界坐标。
   变换为「统一缩放 → 欧拉旋转 → 平移」的复合（TRS）：
       world = position + R(rotation) · (scale · anchor)
   其中 R 为度数欧拉角（XYZ 序，与 three.js 默认 Euler 一致）的旋转矩阵
   R = Rx·Ry·Rz；旧数据仅有 rotationY 时等价于 R_y。
   ★ `anchor` 始终是仲裁真源；`worldAnchor` 是派生便捷值。
     两者若不一致，以前者重算为准。

3. **front-facing 裁剪**：未落热点的实例**照常输出**，只把 `hotspot` 置空。
   前台据此决定是否显示编号，而不是让商品凭空消失（避免"编了半天看不到"）。
"""
from __future__ import annotations

import logging
import math
import re
from typing import Any, Dict, List, Optional

# ★ 实体 ID 字符白名单**单一真源**：商品 entityId / 面板实体作用域 / 取数占位替换
#   三处共用同一判据（禁各写一份正则——否则「编辑器能填、服务端不认」这类静默不一致）。
from app.services.dashboard_frame_service import is_safe_entity_id
# ★ 语音导览（P1）：命中缓存的条目出 audioUrl（audio_guide 内部只做**缓存命中检查**，
#   绝不合成、绝不阻塞发布；未命中不出键 ⇒ 前台自动降级为「无按钮」）
from app.services.audio_guide import attach_audio, audio_guide_enabled

logger = logging.getLogger(__name__)

MANIFEST_VERSION = 3

# 数据面板上限（同场景；性能护栏，见 docs/03-技术文档/场景标注与数据内容融合技术方案-v1.0.md §5.4）
MAX_PANELS = 12
# 面板组件白名单（未识别组件一律降级 kpi——清单不背垃圾，前台不用判脏）
# ★ 2026-09-21 +video：视频屏（binding.resource = mp4/webm 地址，静音循环、无边框全出血）
# ★ 2026-09-21 +sign：展签（空间独立内容牌：标题 + text 正文，鎏金标牌视觉，不取数）
_PANEL_COMPONENTS = ("kpi", "line", "table", "status", "image", "video", "sign", "web")

# ── 轻量卡片（2026-11-07 数字孪生悬浮层 M0）────────────────────────────────
#   ★ 为什么不复用面板上限 12：12 是**纹理预算**护栏（一个面板 = 一张 CanvasTexture
#     + 一个 mesh + 一个轮询）。卡片只走屏幕空间 DOM，不吃纹理，所以另立一套更大的护栏；
#     放宽 12 反而会把已发布场景的取数白名单与 WS 订阅上限一起顶穿。
MAX_CARDS = 240
MAX_CARDS_PER_INSTANCE = 24
# 卡片 kind 白名单。★ 与前端 overlay/types.ts + overlay/cardRegistry.ts **三方同源**
#   （由 tests/verify_scene_settings_roundtrip.py 与 overlay/cardKindContract.test.ts 对账）。
#   ★ 刻意**不**加进 _PANEL_COMPONENTS：那会逼 CanvasTexture 侧为每个新 kind 配画师，
#     并把「编辑器选了表格、展厅出指标卡」这类静默降级面重新打开。
_CARD_KINDS = ("gauge", "sop", "reminder", "alert", "text", "entity", "table", "kpi")

# ★ 2026-11-10 自定义版式白名单（与前端 showroom/panelLayout.ts 同口径）：
#   只放行颜色 / 枚举 / 数值区间，绝不让任意 CSS/HTML 进快照（XSS 面为零）。
_LAYOUT_HEX = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")


def _layout_out(raw):
    if not isinstance(raw, dict):
        return None
    out = {}
    if raw.get("preset") in ("standard", "compact", "bold", "minimal"):
        out["preset"] = raw["preset"]
    for key in ("accent", "fg"):
        v = raw.get(key)
        if isinstance(v, str) and _LAYOUT_HEX.match(v.strip()):
            out[key] = v.strip()
    bg = raw.get("bg")
    if isinstance(bg, str) and (bg == "glass" or _LAYOUT_HEX.match(bg.strip())):
        out["bg"] = bg.strip()
    r = raw.get("radius")
    if isinstance(r, (int, float)) and not isinstance(r, bool) and math.isfinite(r):
        out["radius"] = max(0, min(40, round(float(r))))
    if raw.get("align") in ("left", "center"):
        out["align"] = raw["align"]
    ts = raw.get("titleScale")
    if isinstance(ts, (int, float)) and not isinstance(ts, bool) and math.isfinite(ts):
        out["titleScale"] = max(0.8, min(1.4, float(ts)))
    for key in ("showTitle", "showRows", "showText"):
        if isinstance(raw.get(key), bool):
            out[key] = raw[key]
    if isinstance(raw.get("footer"), str):
        out["footer"] = raw["footer"][:40]
    if raw.get("rowStyle") in ("kv", "stack"):
        out["rowStyle"] = raw["rowStyle"]
    if isinstance(raw.get("divider"), bool):
        out["divider"] = raw["divider"]
    return out or None
_INTERACTION_ACTIONS = ("openUrl", "focusWaypoint")
_HTTP_URL = re.compile(r"^https?://", re.IGNORECASE)


def _interaction_out(raw: Any, waypoint_ids: set) -> Optional[Dict[str, Any]]:
    """面板点击交互（编辑器 doc.panels[].interaction）→ 清单白名单。

    ★ 2026-11-12 断链修复：此前 build_panels **整个不透传** interaction，
      编辑器里配好的「打开网页 / 飞到航点」发布后必然丢失，而且不报错。
    口径与前端 scene-composer/types.ts PanelInteraction 一致：
      · openUrl 只收 http(s)（javascript:/data: 是 XSS 入口）；
      · focusWaypoint 必须命中本次快照下发的航点 id（悬空 id = 点了没反应，不落键）；
      · onClick='none'/缺省 → 不出键（旧场景零变化，展厅走默认「飞近 + 朗读」）。
    """
    if not isinstance(raw, dict):
        return None
    action = raw.get("onClick")
    if action not in _INTERACTION_ACTIONS:
        return None
    out: Dict[str, Any] = {"onClick": action}
    if action == "openUrl":
        url = raw.get("url")
        url = url.strip() if isinstance(url, str) else ""
        if not _HTTP_URL.match(url):
            return None
        out["url"] = url[:2048]
    else:
        wid = raw.get("waypointId")
        wid = wid.strip() if isinstance(wid, str) else ""
        if not wid or wid not in waypoint_ids:
            return None
        out["waypointId"] = wid
    hint = raw.get("hint")
    if isinstance(hint, str) and hint.strip():
        out["hint"] = hint.strip()[:40]
    return out


# 静态内容规模上限（前端 sanitizeCards 同口径；两端不一致时表现为"编辑器配了、清单里少了"）
MAX_CARD_ROWS = 200
MAX_CARD_TABS = 4
MAX_CARD_STEPS = 12
MAX_CARD_COLUMNS = 8
MAX_CELL_CHARS = 120


def _scene_data(scene: Any) -> Dict[str, Any]:
    """scenes.data（既有「预留扩展」JSON 列）→ dict；非 dict 一律归空。

    ★ 为什么所有新的场景级设置都走这里而不是加列：`panelCullM` 案是现成的教训——
      当年按「Scene 上的属性」写读取（`getattr(scene, "panelCullM", None)`），
      而该列从未存在，于是编辑器设的值在清单里永远是 None，且**没有任何一处会报错**。
      data 列是零迁移、已验证可存可读（save_scene 覆盖写、to_document 回读）的真源。
    """
    raw = getattr(scene, "data", None)
    return raw if isinstance(raw, dict) else {}


def _vec3(value: Any, fallback: Optional[List[float]] = None) -> List[float]:
    """把任意形状的三元组收敛为 [x, y, z]，脏数据回退默认值。"""
    base = fallback or [0.0, 0.0, 0.0]
    if not isinstance(value, (list, tuple)) or len(value) < 3:
        return list(base)
    out: List[float] = []
    for i in range(3):
        try:
            out.append(float(value[i]))
        except (TypeError, ValueError):
            out.append(float(base[i]))
    return out


def _rotation_deg(transform: Dict[str, Any]) -> List[float]:
    """取欧拉旋转（度·XYZ 序）。旧契约 rotationY（绕 Y 单轴）兼容派生 [0, ry, 0]。"""
    rot = transform.get("rotation")
    if isinstance(rot, (list, tuple)) and len(rot) >= 3:
        return _vec3(rot)
    return [0.0, float(transform.get("rotationY") or 0.0), 0.0]


def local_to_world(
    anchor: List[float],
    transform: Dict[str, Any],
    basis: Dict[str, Any] | None = None,
    pivot: List[float] | None = None,
) -> List[float]:
    """实例局部坐标 → 场景世界坐标（统一缩放 → 欧拉旋转 XYZ·度 → 平移）。

    旋转矩阵与 three.js 默认 Euler('XYZ') 严格同构：R = Rx(x)·Ry(y)·Rz(z)。

    ★ 2026-09-16 枢轴归一对齐（与前端 useSceneInstances 挂载链/transformMath.contentMatrix
      **三方同构**，任何一处改动必须同步其余两处）：
      world = pos + R·s·(bp + B_lin·anchor − pivot)
      · B_lin：资产基准（modelTransform，rotation 为**弧度**）的旋转·缩放；bp 其平移。
        ——此前本函数完全忽略 modelTransform，翻转类资产的世界锚点本就偏（潜伏 bug，一并修复）。
      · pivot：枢轴归一偏移（fit.pivot，模型几何烘焙偏移校正）。
      basis/pivot 缺省为无 → 公式退化为旧版 pos + R·s·anchor（零破坏）。
    """
    scale = float(transform.get("scale") or 1.0)
    rx, ry, rz = [math.radians(v) for v in _rotation_deg(transform)]
    pos = _vec3(transform.get("position"))

    ax, ay, az = _vec3(anchor)

    # —— 资产基准链段：q = B_lin·anchor + bp（rotation 弧度·XYZ，缩放支持标量/逐轴）——
    if basis:
        brx, bry, brz = _vec3(basis.get("rotation") or [0.0, 0.0, 0.0])
        bpos = _vec3(basis.get("position") or [0.0, 0.0, 0.0])
        bs = basis.get("scale")
        if isinstance(bs, (list, tuple)):
            bsv = [float(bs[i]) if i < len(bs) else 1.0 for i in range(3)]
        else:
            bsv = [float(bs if bs is not None else 1.0)] * 3
        cbx, sbx = math.cos(brx), math.sin(brx)
        cby, sby = math.cos(bry), math.sin(bry)
        cbz, sbz = math.cos(brz), math.sin(brz)
        # R_b = Rbx·Rby·Rbz（列向量右乘，同 three.js Euler('XYZ')）
        b00, b01, b02 = cby * cbz, -cby * sbz, sby
        b10, b11, b12 = sbx * sby * cbz + cbx * sbz, -sbx * sby * sbz + cbx * cbz, -sbx * cby
        b20, b21, b22 = -cbx * sby * cbz + sbx * sbz, cbx * sby * sbz + sbx * cbz, cbx * cby
        qx = b00 * ax * bsv[0] + b01 * ay * bsv[1] + b02 * az * bsv[2] + bpos[0]
        qy = b10 * ax * bsv[0] + b11 * ay * bsv[1] + b12 * az * bsv[2] + bpos[1]
        qz = b20 * ax * bsv[0] + b21 * ay * bsv[1] + b22 * az * bsv[2] + bpos[2]
        ax, ay, az = qx, qy, qz

    # —— 枢轴归一偏移（模型局部）——
    if pivot:
        ax -= float(pivot[0])
        ay -= float(pivot[1])
        az -= float(pivot[2])

    ax, ay, az = ax * scale, ay * scale, az * scale

    # R = Rx·Ry·Rz（列向量右乘），与 three.js Matrix4.makeRotationFromEuler('XYZ') 一致
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)

    def m00() -> float: return cy * cz
    def m01() -> float: return -cy * sz
    def m02() -> float: return sy
    def m10() -> float: return sx * sy * cz + cx * sz
    def m11() -> float: return -sx * sy * sz + cx * cz
    def m12() -> float: return -sx * cy
    def m20() -> float: return -cx * sy * cz + sx * sz
    def m21() -> float: return cx * sy * sz + sx * cz
    def m22() -> float: return cx * cy

    return [
        pos[0] + m00() * ax + m01() * ay + m02() * az,
        pos[1] + m10() * ax + m11() * ay + m12() * az,
        pos[2] + m20() * ax + m21() * ay + m22() * az,
    ]


def _round3(values: List[float]) -> List[float]:
    """对外坐标保留 4 位小数（亚毫米级已足够，减小清单体积）。"""
    return [round(float(v), 4) for v in values]


def _safe_badge_size(value: Any) -> Optional[float]:
    """展签大小（徽章直径，米）归一：数值保留 3 位；非法/越域 → None（前端回退档位兜底）。
    域 [0.01, 0.60]：微缩场景（实测茶馆=±0.5m）需要 0.02~0.04 的小牌，勿按人类尺度钳下限。"""
    if value is None:
        return None
    try:
        n = round(float(value), 3)
    except (TypeError, ValueError):
        return None
    return n if 0.01 <= n <= 0.60 else None


def build_product(instance: Dict[str, Any], seq: int) -> Dict[str, Any]:
    """单个商品实例 → 前台商品条目。"""
    transform = instance.get("transform") or {}
    model = instance.get("model") or {}
    hotspot = instance.get("hotspot") or None
    notes = instance.get("notes") or []

    product: Dict[str, Any] = {
        # productKey：前台选中态的唯一键（= instanceId）
        "productKey": instance.get("instanceId"),
        "seq": seq,
        "alias": instance.get("alias") or model.get("name") or "未命名商品",
        "model": {
            "modelId": model.get("modelId"),
            "name": model.get("name"),
            "url": model.get("url"),
            "format": model.get("format"),
            "streaming": bool(model.get("streaming")),
            "thumbnail": model.get("thumbnail"),
            # 资产级渲染校正（倒立/侧躺修正）——前台照搬消费，与编排器同构
            "modelTransform": model.get("modelTransform"),
        },
        "transform": {
            "position": _round3(_vec3(transform.get("position"))),
            # 欧拉角 XYZ·度（v2 契约）；旧 rotationY 数据已在 _rotation_deg 兼容
            "rotation": _round3(_rotation_deg(transform)),
            "scale": float(transform.get("scale") or 1.0),
        },
        "fit": instance.get("fit") or {},
        "info": instance.get("info") or {},
        "notes": [],
    }

    # ★ 实例动效（2026-09-24）：自转等动态效果原样透传。
    #   发布快照是**显式白名单**（漏加即静默丢字段），故新动效字段必须在此显式出键；
    #   合法性由前端 sanitizeMotion 归一后落库——此处只"有则透传、无则不出键"，
    #   保证无动效实例的旧快照形态零变化。
    _motion = instance.get("motion")
    if isinstance(_motion, dict) and _motion:
        product["motion"] = _motion

    # ★ 商品 ↔ 业务实体（2026-09-19 S3.5 实体下钻）：运营在「运营信息」填写的实体 ID
    #   （设备编号等）随快照固化 —— 匿名面板取数只接受**快照内出现过的 entityId**。
    #   非法字符不进快照（与取数同一白名单判据），前端也不会把它发出去。
    _info = instance.get("info") or {}
    _eid = str(_info.get("entityId") or "").strip()
    if _eid and is_safe_entity_id(_eid):
        product["entityId"] = _eid

    # —— 编号热点（3D 锚定）——
    if hotspot:
        anchor = _vec3(hotspot.get("anchor"))
        product["hotspot"] = {
            "seq": int(hotspot.get("seq") or seq),
            "anchor": _round3(anchor),
            # 派生便捷值：前台直接可用；真源仍是 anchor + transform
            # ★ 全链 = 摆放 ∘ 资产基准 ∘ 枢轴平移（与前端挂载链三方同构，2026-09-16）
            "worldAnchor": _round3(
                local_to_world(anchor, transform, basis=model.get("modelTransform"), pivot=(instance.get("fit") or {}).get("pivot"))
            ),
            "offsetAlong": float(hotspot.get("offsetAlong") or 0.0),
        }
    else:
        product["hotspot"] = None

    # —— 子标注（右栏「N 处标注」→ 前台内容卡）——
    for note in notes:
        anchor = _vec3(note.get("anchor"))
        product["notes"].append({
            "id": note.get("id"),
            "title": note.get("title") or "标注",
            "anchor": _round3(anchor),
            "worldAnchor": _round3(
                local_to_world(anchor, transform, basis=model.get("modelTransform"), pivot=(instance.get("fit") or {}).get("pivot"))
            ),
            # ★ 内容卡字段：缺省归一为 None（与 room.description 同范式），
            #   前台据此降级为引导占位；不加这两行 → 发布快照静默丢字段
            "description": note.get("description") or None,
            "imageUrl": note.get("imageUrl") or None,
            # ★ 展签形态/大小（2026-09-21 A+B 混合）：随快照固化，前台据此摆「立柱 / 引线」展签。
            #   历史值 pin/bubble/label 原样透传（前端归一，见 showroom/noteSignLayout）——
            #   此处不判脏：判脏会让旧快照的标注静默换形态。
            #   badgeSize = 徽章直径（米，直接输入）；非法值置 None → 前端回退 font 档兜底。
            "style": note.get("style") or "auto",
            "font": note.get("font") or "m",
            "badgeSize": _safe_badge_size(note.get("badgeSize")),
        })

    # —— 拍照海报 + 拍摄机位（前台左栏海报卡 / 点击回位到海报视角）——
    product["posterImage"] = instance.get("posterImage") or None
    sc = instance.get("shotCamera") or None
    product["shotCamera"] = (
        {
            "position": _vec3(sc.get("position")),
            "target": _vec3(sc.get("target")),
            "zoom": float(sc.get("zoom") or 1.0),
        }
        if sc
        else None
    )

    return product


def _binding_out(binding: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """绑定引用 → 清单载荷（面板与卡片**共用一把尺子**）。

    ★ 铁律不变：只透传引用（datasourceId / resource / fields / refreshMs / entityScope），
      绝不把帧数据写进快照。抽成单函数的原因不是好看——面板与卡片若各写一份，
      「面板能下钻、卡片不能」这类差异只能靠读码发现，而它会静默地留在生产里。
    """
    b = binding if isinstance(binding, dict) else {}
    ds_id = str(b.get("datasourceId") or "").strip()
    resource = str(b.get("resource") or "").strip()
    fields: List[Dict[str, Any]] = []
    for f in (b.get("fields") if isinstance(b.get("fields"), list) else [])[:6]:
        if not isinstance(f, dict) or not str(f.get("path") or "").strip():
            continue
        entry: Dict[str, Any] = {"label": str(f.get("label") or "指标"), "path": str(f.get("path")).strip()}
        if f.get("unit"):
            entry["unit"] = str(f["unit"])
        fields.append(entry)
    refresh_ms = b.get("refreshMs")
    out: Dict[str, Any] = {
        "datasourceId": ds_id,
        "fields": fields,
        "refreshMs": max(2000, min(3600000, int(refresh_ms) if isinstance(refresh_ms, (int, float)) else 5000)),
    }
    if resource:
        out["resource"] = resource
    # ★ 实体作用域：只有**显式声明** 'selected' 才出键 → 服务端才接受调用方传 entity_id，
    #   且必须命中快照 entityId 白名单（scene_service 校验）。匿名者拿不到探测面。
    if str(b.get("entityScope") or "").strip() == "selected":
        out["entityScope"] = "selected"
    return out


def build_panels(scene: Any, instances: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """场景数据面板（ScenePanel[]）→ 清单条目。

    ★ 三条铁律（docs/03-技术文档/场景标注与数据内容融合技术方案-v1.0.md §3/§5.1）：
      ① 只透传**绑定引用**（datasourceId / resource / fields / refreshMs），
        绝不把帧数据写进快照 —— 快照背数据必然过期 + 体积爆炸；
      ② 3D 锚定与 hotspot/note 同口径：instanceId 非空 → anchor 为该实例**局部坐标**，
        worldAnchor 走 local_to_world 全链（摆放 ∘ 资产基准 ∘ 枢轴）；空 → anchor 即世界坐标；
      ③ 非法面板（缺 id / 缺绑定 / 数据源空）**静默剔除** —— 发布不因面板阻断（提醒级），
        但绝不让脏面板进快照（前台免判脏）。
    """
    by_id: Dict[str, Dict[str, Any]] = {
        str(i.get("instanceId") or ""): i for i in instances or [] if isinstance(i, dict)
    }
    # 航点 id 白名单：focusWaypoint 必须指向本次快照真实存在的航点（与 build_manifest 同口径）
    cruise = getattr(scene, "cruise", None)
    waypoint_ids: set = set()
    if isinstance(cruise, dict):
        for w in cruise.get("waypoints") or []:
            if isinstance(w, dict) and str(w.get("id") or "").strip():
                waypoint_ids.add(str(w.get("id")).strip())
    out: List[Dict[str, Any]] = []
    raw_panels = getattr(scene, "panels", None)
    for p in (raw_panels or [])[:MAX_PANELS]:
        if not isinstance(p, dict):
            continue
        pid = str(p.get("id") or "").strip()
        binding = p.get("binding") if isinstance(p.get("binding"), dict) else None
        ds_id = str((binding or {}).get("datasourceId") or "").strip()
        # 媒体资源（图片面板用；binding.resource 是既有契约键，前端 ManifestPanelBinding 同名字段）
        resource = str((binding or {}).get("resource") or "").strip()
        # ★ 放行规则（2026-09-19 S3.3）：有数据源**或**有媒体资源即保留 ——
        #   图片面板本就没有数据源，旧规则会把它连同快照一起丢掉（编辑器配了、展厅里没有）。
        # ★ 2026-11-09：**展签是纯文本牌**（component='sign'，无数据源、无资源），
        #   旧规则同样会把它剔掉 —— 编辑器里肉眼可见、发布后展厅永远没有。
        #   展签的"内容"就是 title + text，正文或标题非空即视为有效内容。
        text_val = str(p.get("text") or "").strip()
        is_sign_text = p.get("component") == "sign" and bool(
            text_val or str(p.get("title") or "").strip()
        )
        if not pid or (not ds_id and not resource and not is_sign_text):
            continue

        component = p.get("component")
        # 朝向（度，绕 Y 轴；0=正面朝 +Z）：归一 [0,360)；非法/缺省 → None（前台按 +Z 渲染）
        # ★ 与前端 types.ts 的 normalizePanelYaw 同语义；前台 side=FrontSide，朝向错了面板会被整块剔除
        rotation_y_raw = p.get("rotationY")
        rotation_y: Optional[float] = None
        if isinstance(rotation_y_raw, (int, float)) and not isinstance(rotation_y_raw, bool):
            rotation_y = round(float(rotation_y_raw) % 360.0, 2)
        item: Dict[str, Any] = {
            "id": pid,
            "title": p.get("title") or None,
            "component": component if component in _PANEL_COMPONENTS else "kpi",
            "instanceId": p.get("instanceId") or None,
            "anchor": _round3(_vec3(p.get("anchor"))),
            "size": {
                # ★ 尺寸域 [0.05,1000]（2026-09-22 放开：大外景需要大屏），与前端 sanitize 同口径
                "w": max(0.05, min(1000.0, float((p.get("size") or {}).get("w") or 0.6))),
                "h": max(0.02, min(600.0, float((p.get("size") or {}).get("h") or 0.4))),
            },
            "rotationY": rotation_y,
            # ★ 视频声音模式（muted/near/always；缺省 near 近场自动）——白名单归一，随快照固化
            "audioMode": (
                p.get("audioMode") if p.get("audioMode") in ("muted", "near", "always") else "near"
            ),
            # —— 绑定引用（白名单键；快照里没有连接明文，只有 id）——
            "binding": _binding_out(binding),
        }
        # ★ 逐面板渲染方式（2026-11-07）：只认白名单三值，脏值不出键（缺省=跟随全局）
        rm = p.get("renderMode")
        if rm in ("surface", "overlay", "auto"):
            item["renderMode"] = rm
        # ★ 展签正文（component='sign'）：trim 后非空才落键（与前端 sanitize 同口径）
        if text_val:
            item["text"] = text_val
        # ★ 展签自动讲解（2026-11-09）：模板「默认开启解读播放」落位时写进面板；
        #   只有 true 才落键（旧场景零变化），展厅点击展签即朗读。
        if item["component"] == "sign" and p.get("autoRead") is True:
            item["autoRead"] = True
        # ★ 2026-11-10 自定义版式（展签/卡片）：白名单归一后透传，缺省不出键（旧场景零变化）
        layout = _layout_out(p.get("layout"))
        if layout:
            item["layout"] = layout
        # ★ 2026-11-12 点击交互（openUrl / focusWaypoint）：发布快照必须带上，
        #   否则编辑器里配的动作到展厅全部丢失（且无任何报错）。
        interaction = _interaction_out(p.get("interaction"), waypoint_ids)
        if interaction:
            item["interaction"] = interaction

        # —— 世界锚点（前台投影直接用；真源仍是 anchor + 实例变换）——
        inst = by_id.get(str(p.get("instanceId") or ""))
        if inst is not None:
            item["worldAnchor"] = _round3(
                local_to_world(
                    _vec3(p.get("anchor")),
                    inst.get("transform") or {},
                    basis=(inst.get("model") or {}).get("modelTransform"),
                    pivot=(inst.get("fit") or {}).get("pivot"),
                )
            )
        else:
            item["worldAnchor"] = _round3(_vec3(p.get("anchor")))
        out.append(item)
    return out


_CARD_PLACEMENTS = ("world", "billboard", "screen-edge")
_CARD_OCCLUSION = ("none", "dim", "hide")
_CARD_STATES = ("normal", "warn", "fault", "done")


def _clamp_num(value: Any, lo: float, hi: float, default: float) -> float:
    """数值收敛到 [lo,hi]；非数（含 bool）回 default。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    return max(lo, min(hi, float(value)))


def _cell_text(value: Any) -> str:
    """单元格文本：非字符串先 str，再裁剪长度与首尾空白（清单不背垃圾，前台免判脏）。"""
    return str("" if value is None else value).strip()[:MAX_CELL_CHARS]


def _card_content(raw: Any) -> Dict[str, Any]:
    """卡片静态内容收敛（页签/列/行/步骤）。

    ★ 为什么上限与前端 sanitizeCards 同口径：两端不一致时的症状是「编辑器配了 12 页、
      清单里只剩 4 页」，且不会报错——正是本文件顶部 panelCullM 案的那类静默断链。
    """
    src = raw if isinstance(raw, dict) else {}
    out: Dict[str, Any] = {}

    columns = src.get("columns")
    if isinstance(columns, list):
        cols: List[Dict[str, Any]] = []
        for c in columns[:MAX_CARD_COLUMNS]:
            if not isinstance(c, dict):
                continue
            key = _cell_text(c.get("key"))
            if not key:
                continue
            col: Dict[str, Any] = {"key": key, "label": _cell_text(c.get("label")) or key}
            w = c.get("widthPx")
            if isinstance(w, (int, float)) and not isinstance(w, bool):
                col["widthPx"] = int(_clamp_num(w, 24, 600, 120))
            cols.append(col)
        if cols:
            out["columns"] = cols

    rows = src.get("rows")
    if isinstance(rows, list):
        out_rows: List[Dict[str, Any]] = []
        for r in rows[:MAX_CARD_ROWS]:
            if isinstance(r, dict):
                cells = [_cell_text(x) for x in (r.get("cells") or [])][:MAX_CARD_COLUMNS]
                state = r.get("state") if r.get("state") in _CARD_STATES else None
            else:
                cells, state = [_cell_text(r)], None
            if not any(cells):
                continue
            item: Dict[str, Any] = {"cells": cells}
            if state:
                item["state"] = state
            out_rows.append(item)
        if out_rows:
            out["rows"] = out_rows

    tabs = src.get("tabs")
    if isinstance(tabs, list):
        out_tabs: List[Dict[str, Any]] = []
        for t in tabs[:MAX_CARD_TABS]:
            if not isinstance(t, dict):
                continue
            tid = _cell_text(t.get("id"))
            if not tid:
                continue
            out_tabs.append({"id": tid, "label": _cell_text(t.get("label")) or tid})
        if out_tabs:
            out["tabs"] = out_tabs

    steps = src.get("steps")
    if isinstance(steps, list):
        out_steps: List[Dict[str, Any]] = []
        for s in steps[:MAX_CARD_STEPS]:
            if not isinstance(s, dict):
                continue
            title = _cell_text(s.get("title"))
            if not title:
                continue
            step: Dict[str, Any] = {"title": title}
            body = _cell_text(s.get("text"))
            if body:
                step["text"] = body
            img = _cell_text(s.get("imageUrl"))
            if img:
                step["imageUrl"] = img
            out_steps.append(step)
        if out_steps:
            out["steps"] = out_steps

    thr = src.get("thresholds")
    if isinstance(thr, (list, tuple)) and len(thr) >= 2:
        a = _clamp_num(thr[0], -1e6, 1e6, 0.0)
        b = _clamp_num(thr[1], -1e6, 1e6, 0.0)
        out["thresholds"] = [a, b] if a <= b else [b, a]
    return out


def build_cards(scene: Any, instances: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """轻量卡片（scenes.data.cards）→ 清单条目。与 build_panels 同三条铁律。

    ★ 与面板的差别只有一处：**卡片不吃纹理，只走屏幕空间 DOM**，所以护栏独立
      （MAX_CARDS=240 / 每实例 24），而不是把面板上限顶穿。
    ★ 放行规则与面板同：有数据源**或**有资源**或**有静态内容即可保留——
      文字/提醒/警示/SOP 这类卡本来就不取数，照旧规则会被整批静默丢掉。
    """
    by_id: Dict[str, Dict[str, Any]] = {
        str(i.get("instanceId") or ""): i for i in instances or [] if isinstance(i, dict)
    }
    raw_cards = _scene_data(scene).get("cards")
    if not isinstance(raw_cards, list):
        return []

    out: List[Dict[str, Any]] = []
    per_instance: Dict[str, int] = {}
    for c in raw_cards[:MAX_CARDS]:
        if not isinstance(c, dict):
            continue
        cid = str(c.get("id") or "").strip()
        if not cid:
            continue
        kind = c.get("kind") if c.get("kind") in _CARD_KINDS else None
        if kind is None:
            continue
        binding = c.get("binding") if isinstance(c.get("binding"), dict) else None
        ds_id = str((binding or {}).get("datasourceId") or "").strip()
        resource = str((binding or {}).get("resource") or "").strip()
        content = _card_content(c.get("content"))
        text_val = _cell_text(c.get("text"))
        if not (ds_id or resource or content or text_val):
            continue

        inst_id = str(c.get("instanceId") or "") or None
        if inst_id:
            n = per_instance.get(inst_id, 0) + 1
            if n > MAX_CARDS_PER_INSTANCE:
                continue
            per_instance[inst_id] = n

        anchor = _vec3(c.get("anchor"))
        item: Dict[str, Any] = {
            "id": cid,
            "kind": kind,
            "title": _cell_text(c.get("title")) or None,
            "instanceId": inst_id,
            "anchor": _round3(anchor),
            "sizePx": {
                "w": int(_clamp_num((c.get("sizePx") or {}).get("w"), 24, 1200, 220)),
                "h": int(_clamp_num((c.get("sizePx") or {}).get("h"), 24, 1200, 120)),
            },
            "priority": int(_clamp_num(c.get("priority"), 0, 100, 50)),
            "placement": c.get("placement") if c.get("placement") in _CARD_PLACEMENTS else "world",
            "occlusion": c.get("occlusion") if c.get("occlusion") in _CARD_OCCLUSION else "dim",
            "binding": _binding_out(binding),
        }
        if text_val:
            item["text"] = text_val
        if content:
            item["content"] = content
        _card_layout = _layout_out(c.get("layout"))
        if _card_layout:
            item["layout"] = _card_layout
        if c.get("unit"):
            item["unit"] = _cell_text(c.get("unit"))[:16]
        off = c.get("offsetPx")
        if isinstance(off, (list, tuple)) and len(off) >= 2:
            # ★ 2026-11-14 offsetPx 语义从「屏幕像素」改为「世界米」。老数据是像素（|值|可达 1600+），
            #   新数据是米（|值|<40）。阈值 50 分界：老像素 ÷60 折米（1600→26.7m<50 ⇒ 幂等）。
            def _offset_m(v):
                try:
                    v = float(v)
                except (TypeError, ValueError):
                    return 0.0
                if abs(v) > 50:
                    v = v / 60.0
                return _clamp_num(v, -40, 40, 0.0)
            item["offsetPx"] = [_offset_m(off[0]), _offset_m(off[1])]
        # ★ 2026-11-26 世界轴偏移（卡片中心 = worldAnchor + 本向量）：与编辑器同口径透传。
        #   存在即由前端优先使用（offsetPx 是屏幕轴偏移，镜头一转卡片会绕圆点摆）。
        ow = c.get("offsetWorld")
        if isinstance(ow, (list, tuple)) and len(ow) >= 3:
            item["offsetWorld"] = _round3([
                _clamp_num(ow[0], -40, 40, 0.0),
                _clamp_num(ow[1], -40, 40, 0.0),
                _clamp_num(ow[2], -40, 40, 0.0),
            ])
        dd = c.get("distanceDisplay")
        if isinstance(dd, (list, tuple)) and len(dd) >= 2:
            near = _clamp_num(dd[0], 0, 5000, 0.0)
            far = _clamp_num(dd[1], 0, 5000, 30.0)
            item["distanceDisplay"] = [near, far if far > near else 5000.0]
        # ★ 避让语义（照 Mapbox/OL 标准词，见 overlay/declutter.ts）
        if c.get("allowOverlap") is True:
            item["allowOverlap"] = True
        if c.get("ignorePlacement") is True:
            item["ignorePlacement"] = True
        pad = c.get("paddingPx")
        if isinstance(pad, (int, float)) and not isinstance(pad, bool):
            item["paddingPx"] = int(_clamp_num(pad, 0, 200, 8))

        # —— 世界锚点：与面板/hotspot/note 完全同一条链（local_to_world），不另写一份 ——
        inst = by_id.get(str(c.get("instanceId") or ""))
        if inst is not None:
            item["worldAnchor"] = _round3(
                local_to_world(
                    anchor,
                    inst.get("transform") or {},
                    basis=(inst.get("model") or {}).get("modelTransform"),
                    pivot=(inst.get("fit") or {}).get("pivot"),
                )
            )
        else:
            item["worldAnchor"] = _round3(anchor)
        out.append(item)
    return out


def build_overlay(scene: Any) -> Optional[Dict[str, Any]]:
    """悬浮层场景级设置（scenes.data.overlay）→ 清单键；**空则不下发**（旧清单零破坏）。"""
    raw = _scene_data(scene).get("overlay")
    if not isinstance(raw, dict):
        return None
    out: Dict[str, Any] = {}
    mode = raw.get("panelMode") if raw.get("panelMode") in ("surface", "overlay", "auto") else None
    if mode:
        out["panelMode"] = mode
    if raw.get("cardMode") in ("overlay",):
        out["cardMode"] = "overlay"
    if isinstance(raw.get("declutter"), bool):
        out["declutter"] = raw["declutter"]
    if isinstance(raw.get("maxExpanded"), (int, float)) and not isinstance(raw.get("maxExpanded"), bool):
        out["maxExpanded"] = int(_clamp_num(raw["maxExpanded"], 1, 24, 6))
    return out or None


def build_twin(scene: Any) -> Optional[Dict[str, Any]]:
    """作业空间编排（scenes.data.twin）→ 清单键；无 spaces 则不下发。

    ★ 一个"空间"= 可见性过滤器 + 机位预设 + 导航模式，**不是**一份新场景：
      底模/实例/面板/航点都是既有实体，这里只描述"进入这个机位时谁可见、怎么走"。
      这样既不需要新表，也不会出现"四个空间四份点云"。
    """
    raw = _scene_data(scene).get("twin")
    if not isinstance(raw, dict):
        return None
    spaces = raw.get("spaces")
    if not isinstance(spaces, list):
        return None
    out_spaces: List[Dict[str, Any]] = []
    for s in spaces[:8]:
        if not isinstance(s, dict):
            continue
        sid = _cell_text(s.get("id"))
        if not sid:
            continue
        item: Dict[str, Any] = {"id": sid, "name": _cell_text(s.get("name")) or sid}
        for key in ("icon", "note"):
            if s.get(key):
                item[key] = _cell_text(s.get(key))[:64]
        if isinstance(s.get("camera"), dict):
            item["camera"] = s["camera"]
        if isinstance(s.get("walk"), dict):
            item["walk"] = {
                "speedMps": _clamp_num(s["walk"].get("speedMps"), 0.2, 20, 1.6),
                "eyeHeightM": _clamp_num(s["walk"].get("eyeHeightM"), 0.4, 3.0, 1.65),
            }
        for key in ("showInstances", "showPanels", "showCards", "rail"):
            v = s.get(key)
            if isinstance(v, list) and v:
                item[key] = [str(x) for x in v[:512]]
        ov = s.get("cruiseOverride")
        if isinstance(ov, dict):
            coco: Dict[str, Any] = {}
            if ov.get("mode") in ("orbit", "path"):
                coco["mode"] = ov["mode"]
            if isinstance(ov.get("waypointIds"), list) and ov["waypointIds"]:
                coco["waypointIds"] = [str(x) for x in ov["waypointIds"][:512]]
            if isinstance(ov.get("loop"), bool):
                coco["loop"] = ov["loop"]
            if coco:
                item["cruiseOverride"] = coco
        pill = s.get("pill")
        if isinstance(pill, dict) and (pill.get("binding") or pill.get("label")):
            item["pill"] = {"label": _cell_text(pill.get("label"))[:32], "binding": _binding_out(pill.get("binding"))}
        out_spaces.append(item)
    if not out_spaces:
        return None
    result: Dict[str, Any] = {"spaces": out_spaces}
    default_id = _cell_text(raw.get("defaultSpaceId"))
    if default_id and any(sp["id"] == default_id for sp in out_spaces):
        result["defaultSpaceId"] = default_id
    return result


def build_fences(scene: Any) -> Optional[List[Dict[str, Any]]]:
    """电子围栏（scenes.data.fences）→ 清单键；空则不下发。

    ★ 与前端 `sanitizeFences` 同域：轮廓 ≥3 个不重复顶点才收；不足即丢。
      一个 2 点"围栏"永远触发不了，留在快照里只会让作者**以为配好了**却毫无反应。
    """
    raw = _scene_data(scene).get("fences")
    if not isinstance(raw, list):
        return None
    out: List[Dict[str, Any]] = []
    for f in raw[:32]:
        if not isinstance(f, dict):
            continue
        fid = str(f.get("id") or "").strip()
        if not fid:
            continue
        ring_in = f.get("ring")
        ring: List[List[float]] = []
        seen: set = set()
        if isinstance(ring_in, list):
            for p in ring_in:
                if not isinstance(p, (list, tuple)) or len(p) < 2:
                    continue
                try:
                    x = round(float(p[0]), 3)
                    z = round(float(p[1]), 3)
                except (TypeError, ValueError):
                    continue
                key = (x, z)
                if key in seen:
                    continue
                seen.add(key)
                ring.append([x, z])
        if len(ring) < 3:
            continue
        item: Dict[str, Any] = {"id": fid, "ring": ring}
        name = str(f.get("name") or "").strip()
        if name:
            item["name"] = name[:32]
        yr = f.get("yRange")
        if isinstance(yr, (list, tuple)) and len(yr) >= 2:
            try:
                a, b = float(yr[0]), float(yr[1])
                item["yRange"] = [min(a, b), max(a, b)]
            except (TypeError, ValueError):
                pass
        hys = f.get("hysteresisM")
        if isinstance(hys, (int, float)) and not isinstance(hys, bool):
            item["hysteresisM"] = max(0.0, min(10.0, float(hys)))
        out.append(item)
    return out or None


def build_manifest(
    scene: Any,
    instances: List[Dict[str, Any]],
    *,
    generated_at: Optional[str] = None,
) -> Dict[str, Any]:
    """组装 SceneManifest v3。

    Args:
        scene: Scene ORM 对象（或具备 id/name/room/cruise 属性的对象）
        instances: 已按 sort_order 排好序的 SceneInstance.data 列表

    Returns:
        前台可直接消费的清单 dict（camelCase）。
    """
    room = getattr(scene, "room", None) or None
    cruise = getattr(scene, "cruise", None) or {"enabled": False, "intervalMs": 4000}

    # 房间底模也给出校正变换，偏移全场景时前台无需单独处理
    room_out: Optional[Dict[str, Any]] = None
    if room:
        room_transform = room.get("transform") or {}
        room_model = room.get("model") or {}
        # ★ 朝向覆盖优先级与编排器一致：场景级覆盖（纠正倒立）> 资产级校正
        room_out = {
            "model": {
                **room_model,
                "modelTransform": room.get("overrideTransform") or room_model.get("modelTransform"),
            },
            "transform": {
                "position": _round3(_vec3(room_transform.get("position"))),
                "rotation": _round3(_rotation_deg(room_transform)),
                "scale": float(room_transform.get("scale") or 1.0),
            },
            "defaultCamera": room.get("defaultCamera") or None,
            # 空间运营介绍（前台右栏空态展示）
            "description": room.get("description") or None,
        }

    products = [
        build_product(inst, idx + 1) for idx, inst in enumerate(instances or [])
    ]

    # ★ B1（2026-09-14）：cruise 扩展字段透传 —— enabled/intervalMs/order/loop
    #   ★ 轨道巡航：mode（orbit/path）/ waypoints（航点轨迹）/ speed（米/秒）
    #   随清单下发；orbit 模式前台忽略 waypoints。waypoints 仅当为合规列表时透传。
    #   （构建须在 return 之前完成，避免把赋值语句写进字典字面量导致 SyntaxError）
    cruise_out: Dict[str, Any] = {
        "enabled": bool(cruise.get("enabled")),
        "intervalMs": int(cruise.get("intervalMs") or 4000),
    }
    if isinstance(cruise.get("order"), list):
        cruise_out["order"] = [str(x) for x in cruise["order"]]
    if "loop" in cruise:
        cruise_out["loop"] = bool(cruise["loop"])
    if cruise.get("mode") in ("orbit", "path"):
        cruise_out["mode"] = cruise["mode"]
    if isinstance(cruise.get("speed"), (int, float)) and cruise["speed"] > 0:
        cruise_out["speed"] = float(cruise["speed"])
    # ★ 商品环绕距离（2026-09-17）：>0 才下发；缺省=前台按实高自动推算（旧清单零破坏）
    if isinstance(cruise.get("orbitDistance"), (int, float)) and cruise["orbitDistance"] > 0:
        cruise_out["orbitDistance"] = float(cruise["orbitDistance"])
    # ★ path 模式走完轨道后是否续接商品环绕（2026-09-17）：
    #   只有作者**显式关闭**才下发 false；缺省不下发 → 前台按 true（历史行为，零破坏）。
    if cruise.get("orbitAfterPath") is False:
        cruise_out["orbitAfterPath"] = False
    wps = cruise.get("waypoints")
    if isinstance(wps, list):
        clean_wps: List[Dict[str, Any]] = []
        for w in wps:
            if not isinstance(w, dict):
                continue
            pos = w.get("position")
            tgt = w.get("target")
            if not (isinstance(pos, (list, tuple)) and len(pos) == 3):
                continue
            if not (isinstance(tgt, (list, tuple)) and len(tgt) == 3):
                continue
            item: Dict[str, Any] = {
                "id": str(w.get("id") or ""),
                "position": [float(x) for x in pos],
                "target": [float(x) for x in tgt],
            }
            if isinstance(w.get("fov"), (int, float)):
                item["fov"] = float(w["fov"])
            if isinstance(w.get("dwellMs"), (int, float)):
                item["dwellMs"] = int(w["dwellMs"])
            if w.get("label") is not None:
                item["label"] = str(w["label"])
            clean_wps.append(item)
        if clean_wps:
            cruise_out["waypoints"] = clean_wps

    # ★ 数据面板（2026-09-18）：只下发绑定引用；非空才出键（旧清单零破坏）
    panels_out = build_panels(scene, instances)

    manifest: Dict[str, Any] = {
        "manifestVersion": MANIFEST_VERSION,
        "sceneId": getattr(scene, "id", None),
        "name": getattr(scene, "name", None),
        "generatedAt": generated_at,
        # 坐标契约：前台渲染器据此解释一切坐标数值
        "coordinateSystem": {
            "unit": "meter",
            "upAxis": "Y",
            "handedness": "right",
            "rotationUnit": "degree",
            "rotationOrder": "XYZ",
        },
        "room": room_out,
        "products": products,
        # ★ B2：场景封面（scenes.cover_url）随清单下发，前台列表/分享卡可直接消费
        "coverUrl": getattr(scene, "cover_url", None),
        "stats": {
            "productCount": len(products),
            "hotspotCount": sum(1 for p in products if p.get("hotspot")),
            "noteCount": sum(len(p.get("notes") or []) for p in products),
        },
        "cruise": cruise_out,
    }
    if panels_out:
        manifest["panels"] = panels_out
        manifest["stats"]["panelCount"] = len(panels_out)

    # ★ 看板距离剔除阈值（米；0=不剔除；缺省 30，2026-09-22 用户定稿可设参数）——
    #   真源是 scenes.data.panel.cullM（编辑器 RoomPanel 写这里）。
    #   ★ 2026-11-07 修案：原实现读 `getattr(scene, "panelCullM")`，而 Scene 表**没有这一列**，
    #     前端 saveScene 载荷也从不发这个键 —— 于是编辑器设了值、清单永远 None、
    #     前台恒回退 30m，且全链路零报错。证据见 tests/verify_scene_settings_roundtrip.py
    #     的「改动前必须 FAIL」判据。
    #   ★ 同时把出键条件从「有面板」放宽为「设了值」：卡片层同样要吃这个剔除距离，
    #     只有卡片没有面板的场景不该拿不到配置。值域与前端 sanitizePanelCullM 同口径。
    scene_data = _scene_data(scene)
    panel_cfg = scene_data.get("panel")
    raw_cull = panel_cfg.get("cullM") if isinstance(panel_cfg, dict) else None
    if raw_cull is not None:
        try:
            manifest["panelCullM"] = max(0.0, min(500.0, float(raw_cull)))
        except (TypeError, ValueError):
            pass   # 非法值不出键 → 前台回退缺省 30

    # ── 数字孪生悬浮层（M0）：卡片 / 图层设置 / 作业空间 ──────────────────
    #   三条一律**空则不下发**（与 orbitAfterPath、audioGuide 同款约定）：
    #   已发布场景的清单键集不变 ⇒ 前台零视觉变化，这是兼容性的硬前提。
    cards_out = build_cards(scene, instances)
    if cards_out:
        manifest["cards"] = cards_out
        manifest["stats"]["cardCount"] = len(cards_out)
    overlay_out = build_overlay(scene)
    if overlay_out:
        manifest["overlay"] = overlay_out
    twin_out = build_twin(scene)
    if twin_out:
        manifest["twin"] = twin_out
    fences_out = build_fences(scene)
    if fences_out:
        manifest["fences"] = fences_out

    # ── 语音导览（P1）───────────────────────────────────────────────────
    # 总开关**缺省开启**：开启时不下发 audioGuide 键（旧清单零破坏，前端按 true 处理），
    # 只有作者**显式关闭**才下发 {"enabled": False}（与 orbitAfterPath 同款「缺省不下发」约定）。
    # 装配失败一律降级为「无语音」，绝不让发布中断。
    try:
        if audio_guide_enabled(scene):
            attach_audio(manifest)
            # ★ 2026-11-13：走近触发半径（米）——场景显式配置才下发（缺省仍不下发，旧清单零变化）
            _ag = (scene.data or {}).get("audioGuide") if isinstance(scene.data, dict) else None
            _r = _ag.get("radiusM") if isinstance(_ag, dict) else None
            if isinstance(_r, (int, float)) and 2 <= float(_r) <= 60:
                manifest["audioGuide"] = {**(manifest.get("audioGuide") or {}), "radiusM": round(float(_r), 1)}
        else:
            manifest["audioGuide"] = {"enabled": False}
    except Exception as exc:  # noqa: BLE001 —— 降级是设计，不是掩盖
        logger.warning("[scene-manifest] 语音导览装配失败，已降级（发布继续）: %s", exc)

    return manifest


# ==========================================================================
# 发布前硬校验（对应编排器「场景体检」的服务端兜底）
# ==========================================================================
def validate_for_publish(manifest: Dict[str, Any]) -> List[str]:
    """返回阻断级问题清单；空数组 = 可发布。

    ★ 只做**阻断级**判断（缺房间 / 无商品 / 热点序号冲突）。
      文案缺失一类属提醒级，不在服务端拦截——避免运营被规则卡死。
    """
    problems: List[str] = []
    if not manifest.get("room"):
        problems.append("未选择房间底模，前台无法渲染空间")

    products = manifest.get("products") or []
    if not products:
        problems.append("场景内没有商品实例")

    seen: Dict[int, str] = {}
    for p in products:
        hotspot = p.get("hotspot")
        alias = p.get("alias") or p.get("productKey")
        if not hotspot:
            problems.append(f"「{alias}」未落编号热点，前台不会显示它")
            continue
        seq = int(hotspot.get("seq") or 0)
        if seq in seen:
            problems.append(f"编号 {seq} 重复占用（「{seen[seq]}」与「{alias}」）")
        seen[seq] = alias
    return problems

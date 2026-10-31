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
_PANEL_COMPONENTS = ("kpi", "line", "table", "status", "image", "video", "sign")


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
        if not pid or (not ds_id and not resource):
            continue

        component = p.get("component")
        fields: List[Dict[str, Any]] = []
        for f in (binding.get("fields") if isinstance(binding.get("fields"), list) else [])[:6]:
            if not isinstance(f, dict) or not str(f.get("path") or "").strip():
                continue
            entry: Dict[str, Any] = {
                "label": str(f.get("label") or "指标"),
                "path": str(f.get("path")).strip(),
            }
            if f.get("unit"):
                entry["unit"] = str(f["unit"])
            fields.append(entry)

        refresh_ms = binding.get("refreshMs")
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
            "binding": {
                "datasourceId": ds_id,
                "fields": fields,
                "refreshMs": max(2000, min(3600000, int(refresh_ms) if isinstance(refresh_ms, (int, float)) else 5000)),
            },
        }
        if resource:
            item["binding"]["resource"] = resource
        # ★ 展签正文（component='sign'）：trim 后非空才落键（与前端 sanitize 同口径）
        text_val = str(p.get("text") or "").strip()
        if text_val:
            item["text"] = text_val
        # ★ 实体作用域（2026-09-19 S3.5）：'selected' = 取数时跟随前台所选商品的 entityId 下钻。
        #   只有面板**显式声明**该模式，服务端才接受调用方传 entity_id，且必须命中快照白名单
        #   （scene_service 校验）—— 匿名者无法拿任意实体探测数据源。
        scope = str((binding or {}).get("entityScope") or "").strip()
        if scope == "selected":
            item["binding"]["entityScope"] = "selected"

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
        #   随面板一起出键（没面板就没剔除的概念），前台 ScenePanelSurfaceLayer 据此配置渲染器。
        #   只透传不判脏：非法值由前台消费端钳制（sanitizePanelCullM 同口径）。
        raw_cull = getattr(scene, "panelCullM", None)
        if raw_cull is not None:
            try:
                manifest["panelCullM"] = max(0.0, min(500.0, float(raw_cull)))
            except (TypeError, ValueError):
                pass   # 非法值不出键 → 前台回退缺省 30

    # ── 语音导览（P1）───────────────────────────────────────────────────
    # 总开关**缺省开启**：开启时不下发 audioGuide 键（旧清单零破坏，前端按 true 处理），
    # 只有作者**显式关闭**才下发 {"enabled": False}（与 orbitAfterPath 同款「缺省不下发」约定）。
    # 装配失败一律降级为「无语音」，绝不让发布中断。
    try:
        if audio_guide_enabled(scene):
            attach_audio(manifest)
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

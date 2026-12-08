"""碰撞体生成服务（行走模式 walk 的前置产物）— 2026-10-29

背景（先说清"为什么不是训练出来的"）：
    引擎的行走模式有两条硬门槛（camera-manager.ts:isWalkAllowed）：
      ① 碰撞体存在（?collision= 能加载到 scene.voxel.json + .bin 或 .collision.glb）
      ② 场景水平占地 X、Z 各 ≥ 5m（WALK_MIN_HORIZONTAL_RANGE）
    碰撞体是 splat-transform 的后处理产物（--voxel-carve 挖出可通行胶囊空间），
    训练（OpenSplat/COLMAP）完全不产出它。本服务负责三件事：
      A. 探针：判断某个模型"能不能生成/生成了没有"，结果缓存进 metadata_json.collision
         （列表页据此打「可生成 / 已就绪 / 不适用」标记，零迁移、零额外列）
      B. 生成任务：复用官方 CLI + 全机机器级锁（与 LOD 建造共用，天然排队）
      C. 批次：批量提交、串行执行、状态可查（复用 ConvertTask 表，target_format='collision'）

铁律（对齐 auto_convert.py，绝不破坏现有逻辑）：
    - 只写 metadata_json.collision，**不改 model_url / format / status**（碰撞体是附加产物）
    - 失败静默降级：原始产物/渲染链路不受任何影响；**失败不删除已有可用碰撞体**（先备份再回滚）
    - 不阻塞上传/响应：探针与生成全部后台 fire-and-forget
    - 与 LOD 建造共用 _global_build_lock ⇒ 同一时间全机只跑一个 splat-transform 重活

存放位置（闭环关键，2026-10-29 二次修正）：
    ｜ model_url 形态                    ｜ 碰撞体目录（/static-models/ 之后）        ｜
    ｜ /static-models/supersplat/<id>/…   ｜ supersplat/<id>/                         ｜（同目录）
    ｜ /static-models/converted/<stem>/…  ｜ converted/<stem>/                        ｜（同目录）
    ｜ /static-models/xxx.ply（上传扁平）  ｜ supersplat/<model_id>/（专用目录，自动创建）｜
    理由：① 扁平上传在 models 根目录，直接写会污染根目录、且与其它模型混淆；
         ② supersplat/ 前缀在 /static-models 的 .json 白名单里（scene.voxel.json 必须可访问）；
         ③ model_url 被 LOD 升级改写时由 migrate_collision() 跟着搬家（见 auto_convert）。
"""
import asyncio
import json
import logging
import math
import os
import shutil
import struct
import tempfile
import time
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

# ==================== 常量（与引擎侧口径严格对齐） ====================
# 引擎门槛：camera-manager.ts WALK_MIN_HORIZONTAL_RANGE = 5（只看水平，不看高度）
MIN_WALK_HORIZONTAL = 5.0
# splat-transform 官方默认（CLI 3.10.0 --help 实测真值）
VOXEL_SIZE = "0.05"          # --voxel-size：体素边长（米）
VOXEL_OPACITY = "0.1"        # --voxel-opacity：判实心的最低不透明度
FILL_SIZE = "1.6"            # --voxel-external-fill / --voxel-floor-fill 膨胀距离
# ★ 2026-10-31 实测定标：floor-fill 的 dilation 是**只在 XZ** 的膨胀半径（见 fill-floor.ts：
#   `S_xz = gpuDilate3(S, r, 0)` + "dilations operate only in X and Z"）。
#   ⇒ 每个垂直元素（墙/树干/灯杆/立柱）都会在**所有高度**上横向加粗 r 米：
#   刘祠堂背按开放跨度派生出 3.45m 后，人眼高度层实心率 89.9%（街道被填死，镜头那列
#   从 -2m 到 13m 全实心），切行走被引擎搬到 57m 外。所以**自动派生值**必须封顶；
#   用户显式填写的值仍然照用（阶梯度仍可主动放宽）。
FILL_DILATE_MAX = 0.6        # floor-fill 自动派生膨胀半径上限（米，远小于 1.7m 净空带）
# 引擎运行时胶囊（walk-controller.ts）：capsuleHeight 1.5 / radius 0.2 / eye 1.3 / hover 0.2
SEED_GROUND_OFFSET = 1.0     # 种子点离地面高度（米）：必须在可通行空间内、且胶囊放得下
# 可作为体素化输入的源格式
COLLISION_EXTS = {'.ply', '.splat', '.spz', '.sog', '.ksplat', '.lcc'}
# 任务标识前缀：转换记录/孤儿清理按前缀识别（batch-col-* 供批次入口）
TASK_PREFIX = "auto-col-"
BATCH_PREFIX = "batch-col-"
TARGET_FORMAT = "collision"

# ==================== 自动生成开关（2026-10-30 P2：上传/训练入库即闭环）====================
# AUTO_COLLISION_ON_UPLOAD=1（默认开）：入库探针判定「可生成」（有源 + 水平≥5m）时，
#   自动排进生成队列。永远走机器级锁串行 ⇒ 与 LOD 建造互斥，绝不同时跑两个重活。
# AUTO_COLLISION_DELAY_SEC：入库后延迟多久再排队（默认 45s）——先让自动转码/建 LOD 抢到锁，
#   避免「刚上传就抢 GPU」把首帧/入库流程拖慢。设 0 = 立即。
# COLLISION_TASK_GAP_SEC：批次内两个模型之间强制空档（默认 3s），给前台渲染/其它任务让路。
AUTO_BUILD_ENV = "AUTO_COLLISION_ON_UPLOAD"
AUTO_BUILD_DELAY_SEC = float(os.environ.get("AUTO_COLLISION_DELAY_SEC", "45") or 0)
TASK_GAP_SEC = float(os.environ.get("COLLISION_TASK_GAP_SEC", "3") or 0)
# ★ 2026-10-30 速度关键参数：CLI 的 ▸ Building BVH 阶段全程静默且随点数非线性变慢
#   （本机实测：17 万点 5s / 30 万点 >5min / 100 万点 >10min / 400 万点没跑完）。
#   碰撞体是 5cm 体素（+1.7m 胶囊挖掘），200 万点和 20 万点结果几乎一致，
#   因此大模型先 --decimate 到 20 万点再体素化：实测 1.2M SOG → 30 万点 PLY 只要 17.6s，
#   并且这一步有进度输出（不会触发看门狗）。
DECIMATE_TARGET = int(os.environ.get("COLLISION_DECIMATE_TARGET", "200000") or 200000)
# 长单跳（体素化常 10~30 分钟）期间的状态心跳间隔：保证 status.json 与 DB updated_at 连续更新，
# 既让列表/转换记录页的"更新于 N 秒前"可信，也避免被「>50 分钟无更新 = 僵尸」误判。
HEARTBEAT_SEC = float(os.environ.get("COLLISION_HEARTBEAT_SEC", "60") or 60)
# ★ 2026-11-06 合成地面的「站高」闸门（体验级）：站高 = 机位 y − 合成地面 y。
#   下界 0.2m：为负/贴地 ⇒ 机位在地板下方或与地板齐平（实测铺错 1.4m 时 drop=-0.56，
#             切行走必然悬空/陷地）。
#   上界 5.0m：只拦"荒谬"，不拦航拍机位（实测宁夏腾格里相机高出地面 3.25m 仍属合理取景；
#             过窄（曾用 2.2）会把这类大场景的重建直接拒掉，属于用闸门替代真判据）。
STAND_EYE_MIN = float(os.environ.get("COLLISION_STAND_EYE_MIN", "0.2") or 0.2)
STAND_EYE_MAX = float(os.environ.get("COLLISION_STAND_EYE_MAX", "5.0") or 5.0)

# 补全策略（默认 auto = 三跳全自动，用户零选择；P1 起可在前端/接口显式指定）：
#   ① 裸 carve：室内/封闭场景能直接出可通行空间
#   ② + external-fill：墙体有洞/漏填的房间，先封壳再挖
#   ③ + floor-fill：户外/地形只有表面壳，补出地面再挖
#   实现见下方的 _fill_plan()（受 opts.fill_mode 控制）

# 批次状态（内存，最新在前；与 model_convert._LOD_BATCH_STATUS 同构，只保留最近 20 个）
COLLISION_BATCHES: dict = {}
# ★ 进程内「在途模型」集合：同一模型同一时刻只允许一个碰撞体任务在排队/执行
#   （防连点、防编辑弹窗 + 批量按钮两个入口同时提交同一模型；DB 的 _busy 判定有微小竞态窗口）
_INFLIGHT: set = set()

# 探针 reason → 中文结论（前端/接口提示统一口径，避免各处自造文案）
COLLISION_REASON_CN = {
    "ready": "已就绪",
    "ready_to_generate": "可生成（水平 ≥5m）",
    "ready_but_small": "已生成，但水平 <5m（引擎不显示行走按钮）",
    "horizontal_too_small": "水平占地 <5m，达不到引擎行走门槛",
    "no_source": "没有可体素化的源文件",
    "no_bounds": "读不出包围盒",
    "bounds_unknown": "有源但读不出尺寸（可生成）",
    "shared_dir": "该模型与其它模型共用文件目录，无法写入碰撞体（建议先转 LOD/流式获得独立目录）",
    "probe_error": "分析异常",
    "unknown": "未知",
}


# ==================== 0. 路径解析（单一真源） ====================
def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ==================== 诊断日志（每任务一份，UI 可直接查看）====================
# ★ 2026-10-30 用户要求："提交的时候做好日志检测，避免不知道错误问题"。
#   碰撞体任务是 DB-only（模型目录只留产物），过去详细过程只打在 uvicorn 控制台，
#   出问题时用户无从下手。现在每个任务写 logs/collision/<task_id>.log：
#   · 提交参数 / 源文件 / 场景类型 / 包围盒 / seed 候选
#   · 每一档尝试的完整 CLI 命令、CLI 统计（mixed leaves / depth / seed 越界）、判定结论
#   · 最终结果（产物指标/自检）或失败原因 + 建议
#   接口 GET /model-convert/build-collision/log/{task_id} 可直接取回，前端弹窗展示。
DIAG_MAX_BYTES = 2 * 1024 * 1024


def diag_path(task_id: str) -> Path:
    """任务诊断日志路径：<项目>/logs/collision/<task_id>.log（不污染模型目录）。

    逐级降级（某些环境不允许建子目录/写项目目录）：
      ① logs/collision/<task_id>.log  ② logs/collision_<task_id>.log  ③ 系统临时目录
    """
    try:
        from app.utils.model_path import get_project_root
        logs = get_project_root() / "logs"
        # ① 子目录
        try:
            d = logs / "collision"
            d.mkdir(parents=True, exist_ok=True)
            return d / f"{task_id}.log"
        except OSError:
            pass
        # ② 平铺在 logs/ 下（仍不污染模型目录）
        try:
            logs.mkdir(parents=True, exist_ok=True)
            return logs / f"collision_{task_id}.log"
        except OSError:
            pass
    except Exception:  # noqa: BLE001
        pass
    return Path(tempfile.gettempdir()) / f"collision_{task_id}.log"


def _diag(task_id: str, msg: str, level: str = "info") -> None:
    """写一行诊断日志（失败静默：日志绝不影响生成主流程）。

    level: info / warn / error —— 页面可按级别过滤（只看问题）。
    """
    if not task_id:
        return
    try:
        from app.services.debug_log import dbg
        dbg("collision", f"{task_id}｜{msg}", level=level)
    except Exception:  # noqa: BLE001
        pass
    try:
        p = diag_path(task_id)
        with open(p, 'a', encoding='utf-8') as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}\n")
        try:
            if p.stat().st_size > DIAG_MAX_BYTES:
                tail = p.read_text(encoding='utf-8', errors='ignore')[-int(DIAG_MAX_BYTES * 0.75):]
                p.write_text("…（更早日志已截断）\n" + tail, encoding='utf-8')
        except OSError:
            pass
    except Exception as _e:  # noqa: BLE001
        logger.debug(f"[collision] 诊断日志写入失败（排障证据会缺失，生成流程不受影响）: {type(_e).__name__}: {_e}")


def read_diag(task_id: str, lines: int = 300) -> list:
    """读取任务诊断日志尾部若干行。"""
    try:
        p = diag_path(task_id)
        if not p.exists():
            return []
        rows = p.read_text(encoding='utf-8', errors='ignore').splitlines()
        return rows[-max(1, min(2000, int(lines or 300))):]
    except Exception:  # noqa: BLE001
        return []


def _read_json(path: Path) -> Optional[dict]:
    try:
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[collision] 读取失败 {path}: {e}")
    return None


def url_rel(model_url: str) -> Optional[str]:
    """/static-models/a/b/c.ply → a/b/c.ply ；非本域 URL → None"""
    if not model_url or "/static-models/" not in str(model_url):
        return None
    return urllib.parse.unquote(str(model_url).split("/static-models/", 1)[1].split("?")[0])


def home_rel(model_id: str, model_url: str) -> Optional[str]:
    """碰撞体所在目录（/static-models/ 之后的相对目录）——与 utils.model_path 同口径。"""
    from app.utils.model_path import resolve_collision_dir
    return resolve_collision_dir(model_id, model_url)


def home_dir(model_id: str, model_url: str) -> Optional[Path]:
    from app.utils.model_path import get_models_root
    rel = home_rel(model_id, model_url)
    if rel is None:
        return None
    return get_models_root() / rel if rel else get_models_root()


def _model_file(model_url: str) -> Optional[Path]:
    """model_url 指向的实际文件（扁平上传时就是体素化的源）。"""
    from app.utils.model_path import get_models_root
    rel = url_rel(model_url)
    if not rel:
        return None
    p = get_models_root() / rel
    try:
        return p if p.is_file() else None
    except OSError:
        return None


# ==================== A. 探针 ====================
def _voxel_horizontal(voxel_json: Path) -> Optional[list]:
    """从已有 .voxel.json 的 sceneBounds 取水平尺寸（米）。"""
    meta = _read_json(voxel_json)
    if not meta:
        return None
    sb = meta.get("sceneBounds") or meta.get("gaussianBounds") or {}
    lo, hi = sb.get("min"), sb.get("max")
    if not (isinstance(lo, list) and isinstance(hi, list) and len(lo) == 3 and len(hi) == 3):
        return None
    try:
        return [round(abs(float(hi[0]) - float(lo[0])), 2), round(abs(float(hi[2]) - float(lo[2])), 2)]
    except (TypeError, ValueError):
        return None


def _bounds_from_meta_or_lod(model_dir: Path) -> tuple:
    """从流式索引读包围盒（毫秒级）：meta.json(means.min/max) → lod-meta.json(tree.bound)。

    ★ LOD 目录常常只有 lod-meta.json + 分块（无 PLY），不读它会误判"无源文件"。
    """
    from app.services.model_analyzer import analyze_meta_json

    meta = model_dir / "meta.json"
    if meta.exists():
        try:
            r = analyze_meta_json(meta)
            lo, hi = r.get("bounds_min"), r.get("bounds_max")
            if lo and hi and any(v != 0 for v in hi):
                return list(lo), list(hi), "meta.json"
        except Exception as e:  # noqa: BLE001
            logger.debug(f"[collision] meta.json 分析失败: {e}")

    lod = model_dir / "lod-meta.json"
    if lod.exists():
        try:
            j = _read_json(lod) or {}
            b = (j.get("tree") or {}).get("bound") or {}
            lo, hi = b.get("min"), b.get("max")
            if isinstance(lo, list) and isinstance(hi, list) and len(lo) == 3 and len(hi) == 3:
                return [float(v) for v in lo], [float(v) for v in hi], "lod-meta.json"
        except Exception as e:  # noqa: BLE001
            logger.debug(f"[collision] lod-meta.json 分析失败: {e}")
    return None, None, "none"


def _bounds_from_ply(ply: Path) -> tuple:
    from app.services.model_analyzer import analyze_ply_bounds
    try:
        r = analyze_ply_bounds(ply)
        lo, hi = r.get("bounds_min"), r.get("bounds_max")
        if lo and hi and any(v != 0 for v in hi):
            return list(lo), list(hi), ply.name
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[collision] PLY 分析失败 {ply}: {e}")
    return None, None, "none"


def _bounds_for(model_id: str, model_url: str) -> tuple:
    """包围盒三级取法：流式索引（同目录） → 同目录 PLY → model_url 指向的文件本身。

    返回 (min[3], max[3], source)。source='none' 表示无可用信息。
    ★ 第三级是「上传刚完成」的必经路径：此时 model_url 是 models 根目录下的扁平 .ply，
      专用碰撞体目录还不存在，必须直接分析该文件本身（否则永远显示"未分析"）。
    """
    d = home_dir(model_id, model_url)
    if d is not None and d.is_dir():
        lo, hi, src = _bounds_from_meta_or_lod(d)
        if lo is not None:
            return lo, hi, src
        for ply in ([d / "output.ply"] + sorted(d.glob("*.ply"))):
            if ply.exists():
                lo, hi, src = _bounds_from_ply(ply)
                if lo is not None:
                    return lo, hi, src

    src_file = _model_file(model_url)
    if src_file is not None and src_file.suffix.lower() == '.ply':
        lo, hi, src = _bounds_from_ply(src_file)
        if lo is not None:
            return lo, hi, src
    return None, None, "none"


def _recommend_mode(out: dict) -> dict:
    """依据探针已有信号给出**模式建议**（carve / room / ground / keep），附一句依据。

    Why：用户难以判断"该用常规 carve 还是合成房间还是手填地面"，选错就会得到"能站但走不通/
    不在室内地面"的产物。这里把**判据摊开成建议**，让选择有据可依（不改任何验收门，仅建议）。
    返回 {mode, label, reason}；mode ∈ carve/room/ground/keep。
    """
    reason = out.get("reason") or ""
    if reason in ("no_source", "no_bounds", "shared_dir", "horizontal_too_small", "probe_error"):
        return {"mode": "none", "label": "不可生成", "reason": COLLISION_REASON_CN.get(reason, reason)}
    hz = out.get("horizontal") or [0, 0]
    try:
        area = float(hz[0]) * float(hz[1])
    except Exception:  # noqa: BLE001
        area = 0.0
    ground = out.get("ground") or {}
    cov = ground.get("best_layer_coverage")
    if out.get("has_collision"):
        if out.get("walk_ok") is False:
            why = (out.get("walk_issues") or ["几何验收不达标"])[0]
            return {"mode": "room",
                    "label": "建议：合成房间（或手填地面 Y 重跑）",
                    "reason": f"现有产物判不达标：{why}。合成房间可稳定走进室内；若要贴近真实地面，"
                              f"可先在参数里手填「真实地面 Y」再重建常规 carve"}
        return {"mode": "keep", "label": "现有可用", "reason": "现有碰撞体已通过验收，无需重建（如需更精确可手填地面 Y 重跑）"}
    # 尚未生成：按地面覆盖率 / 占地规模建议（carve 最真实 / hybrid 真实+补地板 / room 最稳）
    if cov is not None:
        if cov < 25:
            return {"mode": "room", "label": "建议：合成房间（地面极稀疏）",
                    "reason": f"最平层覆盖仅 {cov}%，点云缺连续地面，常规 carve 只会出小口袋/走不通"}
        if cov < 60 and area < 3000:
            return {"mode": "hybrid", "label": "建议：混合碰撞（真实几何+补地板）",
                    "reason": f"最平层 {cov}%（地面部分碎片），保留真实墙/展品作障碍并补连续地板，比空房间更贴近真实"}
        if cov < 60 and area >= 3000:
            return {"mode": "room", "label": "建议：合成房间（大占地+地面碎片）",
                    "reason": f"占地 ≈{round(area)}㎡ 且最平层仅 {cov}%，真实地面碎片化，房间更省更稳"}
        return {"mode": "carve", "label": "建议：常规 carve", "reason": f"地面较连续（最平层 {cov}%），真实几何碰撞更贴合"}
    # 无地面信息：按占地/高度粗判
    sz = out.get("size") or [0, 0, 0]
    _h = float(sz[1] or 0) if len(sz) >= 2 else 0
    if area >= 3000 or _h > 20:
        return {"mode": "room", "label": "建议：合成房间（超大/高噪声）",
                "reason": f"占地 ≈{round(area)}㎡、包高 {sz[1] if len(sz) >= 2 else '?'}m，常规 carve 易被离群点/碎片拖垮"}
    if area >= 800:
        return {"mode": "hybrid", "label": "建议：混合碰撞（真实几何+补地板）",
                "reason": f"占地 ≈{round(area)}㎡ 偏大，保留真实几何并补地板，兼顾贴近与稳定"}
    return {"mode": "carve", "label": "建议：常规 carve", "reason": "规模适中，优先真实几何 carve，必要时失败会自动兜底合成房间"}


def probe_collision(model_id: str, model_url: str) -> dict:
    """单模型碰撞体探针（**同步阻塞**：可能读 PLY 头 + 1% 采样，异步侧务必 asyncio.to_thread）。

    返回：
      { has_collision, eligible, reason, horizontal:[x,z], size:[x,y,z],
        suggest_fill, source, seed:[x,y,z], probed_at, url? }
    reason ∈ ready / ready_but_small / ready_to_generate / horizontal_too_small /
             no_source / no_bounds / probe_error
    """
    from app.utils.model_path import detect_collision_url

    out = {
        "has_collision": False,
        "eligible": False,
        "reason": "unknown",
        "horizontal": None,
        "size": None,
        "suggest_fill": "auto",
        "source": "none",
        "seed": None,
        "probed_at": _now_iso(),
    }
    # ★ 2026-11-04：地面分析（已有碰撞产物时，独立于包围盒逻辑，任何 return 前都带上）——
    #   返回检测到的地面高度Y / 最平水平层覆盖率 / 判定，供"仅分析"如实展示"地面准不准/在哪段位"。
    try:
        _home0 = home_dir(model_id, model_url)
        if _home0 is not None and _voxel_paths(_home0)[0].is_file():
            _g0 = _VoxelGrid.load(_home0)
            if _g0 is not None:
                _by, _cov = _best_layer_coverage(_g0, stride=4)
                out["ground"] = {
                    "detected_floor_y": _by,
                    "best_layer_coverage": _cov,
                    "verdict": ("地面较连续（可正常出）" if _cov >= 45 else
                                "地面部分/碎片（室内杂或地面被遮挡；需更细体素/合成地面/补拍）" if _cov >= 25 else
                                "地面极稀疏（点云缺连续地面，建议补拍或合成地面）"),
                }
    except Exception:  # noqa: BLE001
        pass
    try:
        rel = home_rel(model_id, model_url)
        if rel is None:
            # 与其它模型共用目录 / 文件直挂 models 根目录 ⇒ 不能安全落盘（也不建独立目录）
            out["reason"] = "shared_dir"
            return out

        url = detect_collision_url(rel)
        if url:
            out["has_collision"] = True
            out["url"] = url
            d = home_dir(model_id, model_url)
            hz = _voxel_horizontal(_voxel_paths(d)[0]) if d else None
            if hz:
                # 有产物但仍要过引擎的 5m 门槛：小于门槛时行走按钮不会出现，单独标注
                out["horizontal"] = hz
                out["eligible"] = hz[0] >= MIN_WALK_HORIZONTAL and hz[1] >= MIN_WALK_HORIZONTAL
                out["reason"] = "ready" if out["eligible"] else "ready_but_small"
            else:
                out["eligible"] = True
                out["reason"] = "ready"
            # ★ 行走质量自检（对已有产物也立即生效，不必重建就能看出"规模超标、操控不了"）
            if d is not None:
                try:
                    wc = check_walk_quality(d)
                    out["walk_ok"] = wc.get("ok", True)
                    out["walk_issues"] = wc.get("issues") or []
                    out["walk_metrics"] = wc.get("metrics") or {}
                except Exception:  # noqa: BLE001
                    pass
            out["recommend"] = _recommend_mode(out)
            return out

        lo, hi, src = _bounds_for(model_id, model_url)
        out["source"] = src
        if lo is None:
            # 拿不到包围盒：区分「压根没有可体素化源」与「有源但读不出包围盒」
            #   （扁平上传的 .sog/.splat/.spz 属于后者：CLI 自己能按场景包围盒体素化，
            #     只是我们无法预判 5m 门槛 ⇒ 允许生成，交给引擎侧最终判定）
            d = home_dir(model_id, model_url)
            has_src = _pick_source(d, model_url) is not None if d is not None else False
            if has_src:
                out["source"] = "model_url"
                out["reason"] = "bounds_unknown"
                out["eligible"] = True   # 可生成；5m 门槛由引擎在运行时判定
            else:
                out["reason"] = "no_source"
            return out

        try:
            size = [round(abs(float(hi[i]) - float(lo[i])), 2) for i in range(3)]
        except (TypeError, ValueError, IndexError):
            out["reason"] = "no_bounds"
            return out
        out["size"] = size
        out["horizontal"] = [size[0], size[2]]
        # ★ 友好提示：估计地面世界高度（≈模型底）。默认网格系=Rz180·文件系 ⇒ 世界 y 最小 = -file_maxY。
        #   仅"参考值"（未生成前的近似，含离群点时可能偏低）；留空=生成时按真实点云最密层自动判，更稳。
        try:
            out["ground_hint"] = round(-float(hi[1]), 2)
        except (TypeError, ValueError, IndexError):
            pass
        out["eligible"] = size[0] >= MIN_WALK_HORIZONTAL and size[2] >= MIN_WALK_HORIZONTAL
        out["reason"] = "ready_to_generate" if out["eligible"] else "horizontal_too_small"
        # 种子点：包围盒中心 xz + 地面以上 1.0m（必须在可通行空间内且胶囊放得下）
        out["seed"] = [
            round((float(lo[0]) + float(hi[0])) / 2, 3),
            round(float(lo[1]) + SEED_GROUND_OFFSET, 3),
            round((float(lo[2]) + float(hi[2])) / 2, 3),
        ]
        # fill 策略提示（仅给人看；生成端是三跳自动重试，不依赖它）
        out["suggest_fill"] = "outdoor" if (size[1] < 6 and size[0] > 30 and size[2] > 30) else "room"
        out["recommend"] = _recommend_mode(out)
        return out
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] 探针异常 {model_id}: {e}")
        out["reason"] = "probe_error"
        return out


# ==================== 探针落库（metadata_json.collision） ====================
async def _store_probe(model_id: str, probe: dict) -> None:
    from app.services.auto_convert import _update_model_row

    def apply(row):
        # ★ 必须拷一份新 dict：Column(JSON) 没有 MutableDict 变更跟踪，
        #   原地改完再赋回同一对象 ⇒ SQLAlchemy 认为属性没变 ⇒ 不发 UPDATE，
        #   碰撞体元数据（has_collision/walk_ok/opts…）永远落不了库。
        meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        prev = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        merged = {**prev, **{k: v for k, v in probe.items() if v is not None}}
        meta["collision"] = merged
        row.metadata_json = meta

    try:
        await _update_model_row(model_id, apply)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] 探针落库失败 {model_id}: {e}")


async def probe_and_store(model_id: str, model_url: str, auto_build: bool = False) -> dict:
    """异步探针 + 落库（PLY 采样走线程池，不阻塞事件循环）。

    auto_build=True（仅入库链路 schedule_collision_probe 用）：探针判定「可生成」且
    开关打开时，延迟排队自动生成碰撞体 —— 即「上传/训练入库 → 自动分析 → 合格即自动生成」。
    ★ 批量分析（probe_models）永远传 False：否则一次「分析碰撞体」会把全库都塞进 GPU 队列。
    """
    if not model_url:
        # ★ 2026-11-06（我自己实跑踩出来的调用陷阱）：url 缺省时**绝不能**按"无源"去判定 ——
        #   实测传 None 会把已有可用产物的记录抹成 has_collision=false / reason=shared_dir，
        #   一次误调用就废掉一条好碰撞体（面板立刻显示"无碰撞体"，行走被门禁）。
        #   回落顺序与碰撞落点同源：stream_url（LOD 流式地址）→ model_url。
        #   ★ 不用 _read_model_url_sync（只读 model_url 且异常被自己吞成 None），也不用 _db
        #     （那是 health_plugins._helpers 里的名字，本模块没有 ⇒ NameError，实测失效）；
        #     用本模块既有的异步会话读法，与 probe_models 同源。
        try:
            from sqlalchemy import select as _sel
            from app.database import async_session_maker as _asm
            from app.models.model import Model3D as _M
            async with _asm() as _db2:
                _row = (await _db2.execute(
                    _sel(_M.model_url, _M.stream_url).where(_M.id == model_id))).first()
            if _row:
                model_url = _row[1] or _row[0]
        except Exception as e:  # noqa: BLE001 —— 读不到也绝不按"无源"落库
            logger.warning(f"[collision] probe_and_store url 回落读取 DB 失败: {type(e).__name__}: {e}")
        logger.warning(f"[collision] probe_and_store 未传 url ⇒ 回落 DB 地址再判定: {model_id} → "
                       f"{(model_url or '（DB 里也没有）')[-80:]}")
        if not model_url:
            # 拿不到地址就**不下结论**：直接返回现状探针，避免把好产物写成"无碰撞体"
            logger.error(f"[collision] probe_and_store {model_id} 无 url 且无法回落 ⇒ 跳过落库"
                         f"（宁可漏判，不可抹掉已有可用产物）")
            return {"skipped": True, "reason": "no_url_to_resolve", "model_id": model_id}
    probe = await asyncio.to_thread(probe_collision, model_id, model_url)
    # ★ 2026-11-14：探针阶段就把「场景类型」落库（indoor/outdoor/object）。
    #   上传向导第 3 步据此自动关闭"需要碰撞"：单体/雕塑（object）没有可走空间，
    #   生成碰撞体纯属浪费；只有房间/户外场景才需要。口径与碰撞生成时同一函数。
    try:
        if not probe.get("scene_type"):
            probe = {**probe, "scene_type": detect_scene_type(probe, probe.get("size"))}
    except Exception as _e:  # noqa: BLE001 —— 判不出来就不写，不影响探针本身
        logger.debug(f"[collision] scene_type 判定失败（忽略）: {_e}")
    await _store_probe(model_id, probe)
    if auto_build:
        _maybe_auto_build(model_id, model_url, probe)
    return probe


def _auto_build_enabled() -> bool:
    return os.environ.get(AUTO_BUILD_ENV, "1") not in ("0", "false", "False", "no", "off")


async def _auto_build_later(model_id: str, model_url: str) -> None:
    """延迟排队（让 LOD/转码先拿到锁），再走统一的串行批次入口（幂等：已就绪/不合格会跳过）。"""
    try:
        if AUTO_BUILD_DELAY_SEC > 0:
            await asyncio.sleep(AUTO_BUILD_DELAY_SEC)
        res = await submit_collision_batch([model_id], force=False)
        logger.info(f"[collision] 自动生成调度结果 {model_id}: {res.get('message')}")
    except Exception as e:  # noqa: BLE001 —— 自动链路失败绝不外抛
        logger.warning(f"[collision] 自动生成调度失败（忽略）: {e}")


def _maybe_auto_build(model_id: str, model_url: str, probe: dict) -> None:
    """探针结果 → 是否自动排队生成（可生成 & 尚无产物 & 开关开）。"""
    try:
        if not _auto_build_enabled():
            return
        if not probe.get("eligible") or probe.get("has_collision"):
            return
        from app.services.auto_convert import _spawn
        _spawn(_auto_build_later(model_id, model_url))
        logger.info(
            f"[collision] 检测到可生成（水平 {probe.get('horizontal')}，源 {probe.get('source')}）"
            f"→ 已排队自动生成: {model_id}"
        )
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] 自动排队失败（忽略）: {e}")


def schedule_collision_probe(model_id: str, model_url: str) -> None:
    """入库后调度探针（fire-and-forget，绝不抛出、绝不阻塞响应）。

    覆盖三条入库链路：/models/upload、/models/import、/models/{id}/file 替换，
    以及 OpenSplat 训练产物导入（/experimental/opensplat/models/import）。
    开关：COLLISION_PROBE_ON_UPLOAD=0 关闭探针；AUTO_COLLISION_ON_UPLOAD=0 只标记不自动生成。
    """
    try:
        if os.environ.get("COLLISION_PROBE_ON_UPLOAD", "1") in ("0", "false", "False"):
            return
        from app.services.auto_convert import _spawn
        _spawn(probe_and_store(model_id, model_url, auto_build=True))
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] 探针调度失败（忽略）: {e}")


# ==================== B. 生成任务 ====================
def _voxel_dir(model_dir: Path) -> Path:
    """碰撞体产物目录 = **模型文件所在目录本身**（不建子目录）。

    ★ 2026-10-30 用户定稿：转换需要的文件就放在「模型列表里那个文件路径」下面，
      与 meta.json / lod-meta.json / 分片同级；不产生 auto-col-* 或 collision/ 目录。
      任务状态与日志不落文件（只写 DB + 服务日志），模型目录只多出 2 个产物文件。
    """
    return model_dir


def _voxel_paths(model_dir: Path) -> tuple:
    d = _voxel_dir(model_dir)
    return d / "scene.voxel.json", d / "scene.voxel.bin"


def _cleanup_voxel(model_dir: Path) -> None:
    for p in _voxel_paths(model_dir):
        try:
            p.unlink(missing_ok=True)
        except OSError:
            pass

def _backup_voxel(model_dir: Path) -> list:
    """把已有产物改名备份（.colbak）。返回 [(bak, orig), ...] 供失败回滚。

    ★ 成功后 .colbak 会被保留一代（见 _retain_backup），所以这里覆盖旧 .colbak
      只会丢弃「上上代」，当前可用产物始终有备份兜底。
    """
    saved = []
    for p in _voxel_paths(model_dir):
        try:
            if p.exists():
                bak = p.with_suffix(p.suffix + ".colbak")
                if bak.exists():
                    bak.unlink()
                p.rename(bak)
                saved.append((bak, p))
        except OSError as e:
            logger.debug(f"[collision] 备份失败 {p}: {e}")
    return saved


def _restore_voxel(saved: list) -> None:
    for bak, orig in saved:
        try:
            if bak.exists():
                orig.unlink(missing_ok=True)
                bak.rename(orig)
        except OSError as e:
            logger.warning(f"[collision] 回滚失败 {orig}: {e}")


def _retain_backup(saved: list) -> None:
    """重建成功：保留上一代产物为 .colbak（可回退），只做体积兜底清理。

    ★ 2026-10-31 教训：原先成功后立即删除 .colbak，一次参数实验把已验证的
      丽水产物覆盖掉且无法回退。碰撞体只有 0.1~5MB 量级，留一代的成本远低于丢产物。
    """
    for bak, orig in saved:
        try:
            if bak.exists() and orig.exists():
                logger.info(f"[collision] 保留上一代碰撞体备份: {bak.name} "
                            f"({bak.stat().st_size // 1024}KB)")
        except OSError as e:
            logger.debug(f"[collision] 备份留存检查失败 {bak}: {e}")


def _recover_stale_backup(model_dir: Path) -> bool:
    """进程被杀/断电后可能残留 .colbak（正式文件已被备份走）→ 启动任务前先恢复。

    ★ 2026-10-29 审计补充：没有这步时，一次中断的重建会让模型「碰撞体凭空消失」，
      而用户看到的是「已生成过但列表显示不适用」，极难排查。
    """
    recovered = False
    for p in _voxel_paths(model_dir):
        bak = p.with_suffix(p.suffix + ".colbak")
        try:
            if bak.exists() and not p.exists():
                bak.rename(p)
                recovered = True
            elif bak.exists() and p.exists():
                pass               # 两个都在：新产物 + 保留的上一代备份，正常状态
        except OSError as e:
            logger.debug(f"[collision] 恢复备份失败 {p}: {e}")
    if recovered:
        logger.info(f"[collision] 已恢复上一次中断留下的碰撞体备份: {model_dir}")
    return recovered


def _validate_voxel(model_dir: Path) -> tuple:
    """产物校验 → (ok, 说明)。空八叉树（carve 空转）视为失败，触发下一跳策略。"""
    js, bn = _voxel_paths(model_dir)
    if not js.exists():
        return False, "scene.voxel.json 未生成"
    if not bn.exists():
        return False, "scene.voxel.bin 未生成"
    meta = _read_json(js)
    if not meta:
        return False, "scene.voxel.json 解析失败"
    try:
        node_count = int(meta.get("nodeCount") or 0)
    except (TypeError, ValueError):
        node_count = 0
    if node_count <= 0:
        return False, "体素八叉树为空（carve 未挖出可通行空间）"
    try:
        if bn.stat().st_size <= 0:
            return False, "scene.voxel.bin 为空"
    except OSError:
        return False, "scene.voxel.bin 不可读"
    return True, f"节点 {node_count}"


def _pick_source(home: Path, model_url: str, extra_urls: tuple = (),
                 model_id: str = "") -> Optional[Path]:
    """选体素化源文件 —— **只挑磁盘上已存在的文件，绝不新建任何缓存/中间文件**。

    性能口径（2026-10-30 实测本库 263 个模型后定稿）：
      · PLY 直读最快（无需 webp 反量化）：例如 output.ply 237MB 直接读点；
      · 单级 SOG / SOG 索引（meta.json）次之：webp 反量化，数据量与原始 .sog 等价
        （实测「大佛寺」.sog 31MB = converted 目录 webp 合计 31MB）；
      · **lod-meta.json 最慢**：它是分级索引，CLI 会把整棵 LOD 树（全级别）解码，
        同模型实测其分块合计 ≈ 单级的 3 倍 ⇒ 只要能拿到单级源就不走它。

    优先级（从快到慢；实测依据见下）：
      ① 同目录 output.ply → *.ply（input.ply 优先）—— 免 webp 反量化
      ② 同目录压缩源 .sog/.splat/.spz/...（单级、单文件、与当前版本一致）
      ③ 同目录 meta.json（单级 SOG 索引，与 ② 解码量相同）
      ④ supersplat/<model_id>/output.ply（原始上传目录，很多 LOD 模型的源就在这）
      ⑤ models 根目录 <model_id 前 8 位>*.ply（历史约定，如 4aa7e495_output.ply）
      ⑥ DB 记录的原始源（model_url_fallback / metadata_json.original_url）—— .ply 优先
      ⑦ model_url 指向的文件本身（扁平上传：上传的 xxx.ply 就在 models 根目录）
      ⑧ 同目录 lod-meta.json（分级索引，最后才用）
    ★ ①②③ 都在「模型自己的目录」里 ⇒ 与前台当前展示的版本严格一致；
      ⑥ 是历史原始地址，仅用于兜底（同目录确实没有单级源时），避免版本漂移导致碰撞体错位。
    ★ 不使用 converted/<stem>/_lod_tmp/_coarse_*.ply：那是 LOD 建造的抽稀中间产物，
      质量低于原始源，用它会生成偏小的碰撞体（宁可多解码也不降质）。
    """
    from app.utils.model_path import get_models_root

    root = get_models_root()

    if home.is_dir():
        # ① 同目录 PLY（最快，且与前台展示版本一致）
        ply = home / "output.ply"
        if ply.exists():
            return ply
        plies = sorted(home.glob("*.ply"))
        if plies:
            for p in plies:
                if p.name.lower() == "input.ply":
                    return p
            return plies[0]

    # ★★ 2026-11-04（实测提速）：LOD 中间件 `_lod_tmp/*_morton.ply` 是**只重排点序、未抽稀**的
    #   全量 PLY —— 与源同点数、同画质（Morton 仅改变存储顺序）。碰撞最终只保留 20 万点，
    #   用它等价无损，却省掉 SOG 的 webp 反量化（实测 30M 点 SOG 解码+抽稀要 5~8 分钟）。
    #   ⚠️ 明确**不用 `_coarse_*.ply`**：那是抽稀过的粗档，质量低于原始源。
    if home.is_dir():
        _tmpdir = home / "_lod_tmp"
        if _tmpdir.is_dir():
            # ★★ 2026-11-04 纠正：`_coarse_*.ply` 是 **LOD 分块**（非整场降采样；实测冰河期
            #   _coarse_* 的点 96% 挤在一小块 ⇒ 用它做碰撞只会得 35㎡ 小口袋却过门 = 危险产物）。
            #   故不用 coarse。`*_morton.ply` 是全量整场，但可能极大（冰河期 7.08GB/3000万点），
            #   normalize 整读会卡死 ⇒ 仅在体积合理(≤2GB)时才用；否则跳过，交给下方兜底链
            #   选原始 .sog/model_url（整场可解码，虽慢但正确）。
            _morts = sorted(_tmpdir.glob("*_morton.ply"))
            for _mp in _morts:
                try:
                    if _mp.stat().st_size <= 2 * 1024 ** 3:
                        return _mp
                    logger.info(f"[collision] 跳过超大 _morton.ply({round(_mp.stat().st_size/1e9,1)}GB)"
                                f"⇒ 改从原始源/整场源解码（避免整读卡死）")
                except OSError:
                    continue

    if home.is_dir():
        # ② 同目录单级压缩源
        for ext in (".sog", ".splat", ".spz", ".ksplat", ".lcc"):
            hits = sorted(home.glob(f"*{ext}"))
            if hits:
                return hits[0]
        # ③ 同目录 meta.json（单级索引；与 ② 解码量相同，但在目录里 ⇒ 版本与前台一致）
        meta = home / "meta.json"
        if meta.exists():
            return meta

    # ④ 原始上传目录 supersplat/<model_id>/output.ply
    if model_id:
        try:
            sp_ply = root / "supersplat" / model_id / "output.ply"
            if sp_ply.is_file():
                return sp_ply
        except OSError:
            pass
        # ⑤ models 根目录短码 PLY（历史约定：<uuid 前 8 位>_output.ply / <短码>.ply）
        try:
            short = model_id.split("-")[0][:8].lower()
            if len(short) >= 6:
                for p in sorted(root.glob(f"{short}*.ply")):
                    if p.is_file():
                        return p
        except OSError:
            pass

    # ⑥ DB 记录的原始源：.ply 优先，再压缩源，最后才 json 索引（仅兜底，防版本漂移）
    cands = []
    for u in extra_urls or ():
        if not u or "/static-models/" not in str(u):
            continue
        rel = urllib.parse.unquote(str(u).split("/static-models/", 1)[1].split("?")[0])
        cand = root / rel
        try:
            if cand.is_file() and cand.suffix.lower() in (COLLISION_EXTS | {'.json'}):
                cands.append(cand)
        except OSError:
            continue
    for ext_group in ((".ply",), (".sog", ".splat", ".spz", ".ksplat", ".lcc"), (".json",)):
        for c in cands:
            if c.suffix.lower() in ext_group:
                return c

    # ⑦ model_url 指向的文件本身（扁平上传）
    src_file = _model_file(model_url)
    if src_file is not None and src_file.suffix.lower() in COLLISION_EXTS:
        return src_file
    if src_file is not None and src_file.name.lower() == "meta.json":
        return src_file

    if home.is_dir():
        # ⑧ 最后才是分级索引（最慢：CLI 要把整棵 LOD 树解码）
        lod = home / "lod-meta.json"
        if lod.exists():
            return lod
    return None


def _source_kind(p: Optional[Path]) -> str:
    """给源文件打一个"格式/快慢"标签，写进 metadata 与状态消息，便于排查耗时。"""
    if p is None:
        return "none"
    ext = p.suffix.lower()
    if ext == ".ply":
        return "ply(最快)"
    if ext == ".splat":
        return "splat(裸数组)"
    if ext == ".sog":
        return "sog(WebP压缩包)"
    if ext == ".spz":
        return "spz(压缩)"
    if ext in (".ksplat", ".lcc"):
        return f"{ext.lstrip('.')}(压缩)"
    if p.name.lower() == "meta.json":
        return "单级索引(meta.json)"
    if p.name.lower() == "lod-meta.json":
        return "分级索引(lod-meta,最慢)"
    # 宽容识别：非标准命名的索引 json（如 xxx-meta.json / lod_meta.json）也给正确标签
    _low = p.name.lower()
    if ext == ".json":
        if "lod" in _low and "meta" in _low:
            return "分级索引(lod-meta,最慢)"
        if "meta" in _low or "index" in _low:
            return "单级索引(meta.json)"
        return "json(索引)"
    return ext.lstrip(".") or "unknown"


def _estimate_splats(p: Optional[Path]) -> Optional[int]:
    """估算源的 splat 数量（决定"直连体素化"还是"先降采样"）。

    逐格式读取，成本都极低（只读文件头/索引，不加载全部数据）：
      · .ply      → 文件头 `element vertex N`
      · .splat    → 32 字节/点 ⇒ N = 文件大小 / 32
      · .spz      → 头 magic('NGSP') + version + pointCount（offset 8，u32）
      · meta.json → count 字段（单级流式索引）
      · lod-meta.json → 取最细层的 count
      · .sog/.ksplat/.lcc → 读不到（返回 None ⇒ 按"偏大"处理，走降采样快路径）
    """
    if p is None:
        return None
    try:
        low = p.name.lower()
        ext = p.suffix.lower()
        if ext == ".splat":
            sz = p.stat().st_size
            return max(1, sz // 32) if sz > 0 else None
        if ext == ".spz":
            with open(p, 'rb') as f:
                head = f.read(12)
            if len(head) >= 12 and head[:4] == b'NGSP':
                import struct as _st
                return _st.unpack('<I', head[8:12])[0]
            return None
        if low.endswith('.json'):
            d = _read_json(p) or {}
            if not isinstance(d, dict):
                return None
            for k in ("count", "numSplats", "splatCount", "numPoints"):
                v = d.get(k)
                if isinstance(v, (int, float)) and v > 0:
                    return int(v)
            levels = d.get("levels") or d.get("lodLevels")
            if isinstance(levels, list) and levels:
                for lv in levels:
                    if isinstance(lv, dict):
                        for k in ("count", "numSplats", "splatCount", "numPoints"):
                            v = lv.get(k)
                            if isinstance(v, (int, float)) and v > 0:
                                return int(v)
            return None
        if low.endswith('.ply'):
            with open(p, 'rb') as f:
                for _ in range(60):
                    line = f.readline()
                    if not line:
                        break
                    if line.startswith(b'element vertex'):
                        return int(line.split()[-1])
                    if line.strip() == b'end_header':
                        break
            return None
    except Exception:  # noqa: BLE001 —— 估算失败不影响主流程
        return None
    return None


def plan_source(src: Optional[Path], est: Optional[int] = None) -> dict:
    """★ 2026-10-30【按源格式定策略】碰撞体生成路径规划器（纯函数，可单测）。

    实测依据（本机真实 CLI）：
      · CLI 的 ▸ Building BVH 阶段**完全静默**，且随点数非线性变慢
        （17 万点 5s / 30 万点 >5min / 100 万点 >10min）；
      · `--decimate N` 受 CLI 限制：必须是最后动作且输出 .ply，
        实测 1.2M SOG → 30 万点 PLY 仅 17.6s，且全程有进度输出。

    策略矩阵（目标：最快 + 不失败）
    ────────────────────────────────────────────────────────────────
      源格式              点数可读     点数 ≤ 阈值   → 策略
      .ply                是          是           direct（单次体素化，最快）
      .ply                是          否           decimate→PLY → 体素化
      .splat              是(/32)     是           direct
      .splat              是          否           decimate→PLY → 体素化
      .spz                是(文件头)   是           direct
      .spz                是          否           decimate→PLY → 体素化
      .sog                否          —            decimate→PLY → 体素化（强制预处理）
      meta.json(单级)      是          是           direct
      meta.json(单级)      是          否           decimate→PLY → 体素化
      lod-meta.json(分级)  是          —            decimate→PLY → 体素化（多级解码最慢）
      .ksplat/.lcc/其它    否          —            decimate→PLY → 体素化（保守）

    失败兜底：预处理失败 → 直接用原始源再试一轮；两轮都失败才报失败，
    失败信息带「格式 + 点数 + 建议」，避免"不知道为什么失败"。
    """
    est = est if est is not None else _estimate_splats(src)
    kind = _source_kind(src)
    if src is None:
        return {"mode": "none", "decimate": None, "kind": kind, "est": None,
                "why": "没有可用源文件"}
    low = src.name.lower()
    multi_level = (low == "lod-meta.json") or kind.startswith("分级索引")

    if est is None or multi_level:
        why = ("分级索引需解码所有层级，直连会被 BVH 拖死" if multi_level
               else f"{kind} 读不出点数，按偏大处理")
        return {"mode": "preprocess", "decimate": DECIMATE_TARGET, "kind": kind,
                "est": est, "why": f"{why} → 先降采样到 {DECIMATE_TARGET:,} 点"}

    if est <= DECIMATE_TARGET:
        return {"mode": "direct", "decimate": None, "kind": kind, "est": est,
                "why": f"{kind} {est:,} 点（≤{DECIMATE_TARGET:,}）→ 直连体素化"}

    return {"mode": "preprocess", "decimate": DECIMATE_TARGET, "kind": kind, "est": est,
            "why": f"{kind} {est:,} 点偏大 → 先降采样到 {DECIMATE_TARGET:,} 点再体素化"}


# ==================== 行走可用性标准（引擎门槛 + 碰撞体质量）====================
# ★ 2026-10-30 依据实测对比（欧式客厅 297 万格/1.5 万节点/0.11MB 可用；
#   丽水世界摄影 62.5 亿格/178 万节点/13MB 进得去但操控不了）固化下来，
#   生成完自动体检，不达标在 metadata 里标 walk_ok=False 并在界面提示重建。
WALK_LIMITS = {
    "max_voxels": 24_000_000,   # 网格体素总数上限（可用案例 297 万~6841 万）
    "max_nodes": 250_000,       # octree 节点数上限（可用案例 1.5 万~13.8 万）
    "max_bin_mb": 4.0,          # scene.voxel.bin 体积上限（可用案例 0.01~1.25MB）
    "max_res": 0.30,            # 体素边长上限（太粗会墙洞/地面断层）
    # ★ 2026-10-30 新增（本轮审查的核心判据）：节点密度 = 节点数 / 体素数。
    #   实测可用样本 0.20%~0.55%；走不动的那两台只有 0.03%（网格被空域/离群点撑爆）。
    #   低于 0.05% 基本可判"引擎在稀疏巨型网格里找不到立足点"。
    "min_node_density": 0.0005,
}


def check_walk_quality(model_dir: Path, max_voxels: Optional[int] = None) -> dict:
    """体检碰撞体产物是否满足「行走可控」标准：返回 {ok, issues[], metrics{}}。

    只读产物文件（voxel.json 的 gridBounds/voxelResolution/nodeCount + bin 大小），
    无副作用、秒级，失败不影响生成结果。

    ★ 2026-10-31：体素上限按**这台模型本次实际用的预算**判（`max_voxels`，产物侧持久化）。
      固定 24M 是"客厅级"标定值，自动放宽已把大场景预算放大到面积相关值，
      两边不同源就会出现"按预算正常产出、自检却报不达标"的自相矛盾提示。
      缺省（老产物/没记预算）仍用 24M。
    """
    out: dict = {"ok": True, "issues": [], "metrics": {}}
    js, bn = _voxel_paths(model_dir)
    try:
        d = _read_json(js) or {}
        if not isinstance(d, dict) or not d:
            return {"ok": False, "issues": ["碰撞体 json 读取失败"], "metrics": {}}
        res = float(d.get("voxelResolution") or 0)
        gb = d.get("gridBounds") or {}
        dims: list = []
        if res > 0 and gb.get("min") and gb.get("max"):
            dims = [int(round((gb["max"][i] - gb["min"][i]) / res)) for i in range(3)]
        total = dims[0] * dims[1] * dims[2] if len(dims) == 3 else 0
        nodes = int(d.get("nodeCount") or 0)
        try:
            bin_mb = round(bn.stat().st_size / 1048576, 2) if bn.exists() else 0.0
        except OSError:
            bin_mb = 0.0
        out["metrics"] = {"voxel_size": res, "grid": dims, "voxels": total,
                          "nodes": nodes, "bin_mb": bin_mb,
                          "node_density": round(nodes / total, 6) if total else None}
        # 上限与「自动放宽」同口径：24M 是客厅级标定值，按水平占地放大（封顶 4 倍），
        # 再留 1.4 容差（CLI 网格比 filter-box 略大）。否则大场景会"按预算正常产出、
        # 自检却回头报不达标"，用户被引导去调一个本来就已经自动调过的参数。
        _foot = (dims[0] * res) * (dims[2] * res) if len(dims) == 3 and res > 0 else 0.0
        _scaled = WALK_LIMITS["max_voxels"] * max(1.0, min(4.0, _foot / 4000.0)) * 1.4
        _vlimit = int(max_voxels) if max_voxels else max(WALK_LIMITS["max_voxels"], int(_scaled))
        if total > _vlimit:
            out["issues"].append(
                f"网格 {total / 1e6:.1f}M 体素 > 上限 {_vlimit / 1e6:.0f}M")
        if nodes > WALK_LIMITS["max_nodes"]:
            out["issues"].append(f"octree 节点 {nodes / 1e4:.1f}万 > 上限 {WALK_LIMITS['max_nodes'] / 1e4:.0f}万")
        if bin_mb > WALK_LIMITS["max_bin_mb"]:
            out["issues"].append(f"体积 {bin_mb}MB > 上限 {WALK_LIMITS['max_bin_mb']}MB")
        if res > WALK_LIMITS["max_res"]:
            out["issues"].append(f"体素边长 {res}m > 上限 {WALK_LIMITS['max_res']}m")
        # ★ 节点密度（核心判据）：可用样本 0.20%~0.55%，低于 0.05% = 网格被空域撑爆
        if total >= 1_000_000:
            _dens = nodes / total
            if _dens < WALK_LIMITS["min_node_density"]:
                out["issues"].append(
                    f"节点密度 {_dens * 100:.3f}%（{nodes} 节点 / {total / 1e6:.1f}M 体素）"
                    f"低于 {WALK_LIMITS['min_node_density'] * 100:.2f}%，网格过于稀疏 ⇒ 引擎难找立足点")
    except Exception as e:  # noqa: BLE001 —— 体检异常不阻塞生成
        return {"ok": False, "issues": [f"体检异常: {str(e)[:80]}"], "metrics": {}}
    # ★ 体素总数是"估计值"（含大量空域），节点数/体积才是引擎真正吃进去的量。
    #   实测刘祠堂背裸 carve：86M 体素超上限，但 166k 节点 / 1.3MB 在真实前端连点三下
    #   走了 3.4m、机位 XZ 不偏 ⇒ 只有当节点数或体积本身也超标时，才把体素数当不达标。
    if len(out["issues"]) == 1 and "体素 > 上限" in out["issues"][0]:
        out["metrics"]["voxel_note"] = out["issues"].pop()
    out["ok"] = not out["issues"]
    return out


# ==================== 产物几何验收门（离线体素查询）====================
# 体积/节点数达标 ≠ 站得起来（丽水的产物各项指标全过，但镜头那一列根本没有地面）。
# 这里直接读 scene.voxel.bin（Laine-Karras 八叉树），按引擎同一套语义做体素查询，
# 验证「海报镜头所在列有可站立地面 + 净空带」以及「地面层在周边是否成片」。
# 语义出处：playcanvas VoxelCollision.isVoxelSolid / checkLeafByIndex（version 1.1）
#   节点字 = (childMask<<24) | childStart；childMask==0xff 且 childStart==0 → 整块实心；
#   childMask==0 → 混合叶子，低 24 位是 leafData 下标（lo/hi 两个 uint32 = 4×4×4 体素掩码）；
#   八分位 = (bitZ<<2)|(bitY<<1)|bitX，子节点 = childStart + popcount(childMask & 前缀)。
_SOLID_LEAF_MARKER = 0xFF000000
_WALK_FREE_BAND = 1.7      # 引擎 hover 0.2 + 胶囊高 1.5：地面顶面之上需要的净空
_WALK_RADIUS = 0.2         # 与引擎胶囊半径一致，横向取净空样本
_GRID_COVERAGE_MIN = 0.25  # 产物水平占地至少要覆盖模型占地的 25%（防 filter-cluster 只留孤岛）
_RELOCATE_MAX = 6.0        # 镜头列站不住时，向外找最近可站点的搜索半径（米）
# ★ 2026-11-04（与引擎同口径）：前端行走控制器 m05-camera.js 的 SEARCH_RADIUS=5m
#   （findCylinderSpawn / findSpawnAlongView / findFallbackSpawn）⇒ 切行走时若机位正下方
#   站不住，会在原点 5m 内**就近落点**，并不要求机位列正下方必须有地面。
#   验收门此前"机位列站不住即判死"，比引擎实际行为更严 —— 会把"就近 3.6m 落点就能正常走"
#   的合格产物永久判死（冰河期实测：裸 carve 档已全覆盖模型、镜头列最近可站在 3.6m，
#   仍被判失败，8 档全部卡在此条）。故此处与引擎 SEARCH_RADIUS 对齐：
#   最近可站点 ≤ 5m 即接受（并在 metrics 记录落点距离，供阶梯按"偏差最小"择优），超出才判死。
_RELOCATE_TOL = 5.0        # 允许的就近落点半径（米，= 引擎 SEARCH_RADIUS）
_GRID_RANGE_MAX = 2.2      # 产物任一轴超过模型对应尺寸的 2.2 倍 = 离群点没裁掉
_MIN_WALK_AREA = 30.0      # 从海报落点能走通的面积下限（m²）；实测正常街道几百 m²
# ★ 2026-11-04（真凶）：可走地面"连续性"门槛——可站列的地面高度必须集中在一个主平面。
#   真地板（房间/街道）几乎所有可站列都在同一 Y；而"展品顶/台座/碎面"会散落在多个高度。
#   冰河期实测：190 个可站列散在 0.7/1.5/2.0/4.3m，主平面仅占 ~14% ⇒ 那是踩在展品顶上，
#   不是室内地面。旧门只看 walk_area≥30m² + 覆盖，把这种"能站但不在室内地面上"的产物
#   误判通过（= 日志说修好了其实没好）。这里要求主平面占比≥50% 才算连续地面。
_FLOOR_CONTINUITY_MIN = 0.5
# 室内可走占比下限：可走面积 / 模型水平占地。街道虽是长条（占比天然低），但连续性高即可；
# 此项仅作"参考指标 + 极低阈值兜底"，主判据是连续性（避免误伤街道/走廊）。
_INTERIOR_COVERAGE_MIN = 0.02


class _VoxelGrid:
    """scene.voxel.{json,bin} 的只读体素查询（与引擎 isFreeAt 同语义）。"""

    def __init__(self, meta: dict, nodes, leaf):
        res = float(meta["voxelResolution"])
        gmin, gmax = meta["gridBounds"]["min"], meta["gridBounds"]["max"]
        self.res = res
        self.min = [float(gmin[i]) for i in range(3)]
        self.num = [int(round((float(gmax[i]) - float(gmin[i])) / res)) for i in range(3)]
        self.leaf_size = int(meta.get("leafSize") or 4)
        self.depth = int(meta.get("treeDepth") or 1)
        self.nodes = nodes
        self.leaf = leaf

    @classmethod
    def load(cls, model_dir: Path) -> Optional["_VoxelGrid"]:
        js, bn = _voxel_paths(model_dir)
        meta = _read_json(js) or {}
        if not isinstance(meta, dict) or not meta.get("gridBounds"):
            return None
        if str(meta.get("version") or "") < "1.1":
            return None                      # legacy v1.0 有 X/Y 翻面，语义不同 ⇒ 不判
        try:
            raw = bn.read_bytes()
            words = len(raw) // 4
            arr = struct.unpack(f"<{words}I", raw[:words * 4])
            n_count = int(meta.get("nodeCount") or 0)
            l_count = int(meta.get("leafDataCount") or 0)
            if n_count <= 0 or n_count + l_count > words:
                return None
            return cls(meta, arr[:n_count], arr[n_count:n_count + l_count])
        except Exception:  # noqa: BLE001 —— 读不动就是判不了，不影响生成结果
            return None

    def _leaf_solid(self, node: int, ix: int, iy: int, iz: int) -> bool:
        bit = (iz & 3) * 16 + (iy & 3) * 4 + (ix & 3)
        i = node & 0x00FFFFFF
        if i * 2 >= len(self.leaf):
            return False
        word = self.leaf[i * 2] if bit < 32 else self.leaf[i * 2 + 1]
        return ((word >> (bit if bit < 32 else bit - 32)) & 1) == 1

    def solid_ix(self, ix: int, iy: int, iz: int) -> bool:
        if not self.nodes or ix < 0 or iy < 0 or iz < 0 or \
                ix >= self.num[0] or iy >= self.num[1] or iz >= self.num[2]:
            return False
        bx, by, bz = ix // 4, iy // 4, iz // 4
        idx = 0
        for level in range(self.depth - 1, -1, -1):
            node = self.nodes[idx]
            if node == _SOLID_LEAF_MARKER:
                return True
            mask = (node >> 24) & 0xFF
            if mask == 0:
                return self._leaf_solid(node, ix, iy, iz)
            oct_ = (((bz >> level) & 1) << 2) | (((by >> level) & 1) << 1) | ((bx >> level) & 1)
            if not (mask >> oct_) & 1:
                return False
            idx = (node & 0x00FFFFFF) + bin(mask & ((1 << oct_) - 1)).count("1")
        node = self.nodes[idx]
        return True if node == _SOLID_LEAF_MARKER else self._leaf_solid(node, ix, iy, iz)

    def solid_at(self, x: float, y: float, z: float) -> bool:
        return self.solid_ix(int(math.floor((x - self.min[0]) / self.res)),
                             int(math.floor((y - self.min[1]) / self.res)),
                             int(math.floor((z - self.min[2]) / self.res)))

    def free_at(self, x: float, y: float, z: float) -> bool:
        """引擎口径：网格外 = 无数据 = 不可用（不是"空"）。"""
        ix = int(math.floor((x - self.min[0]) / self.res))
        iy = int(math.floor((y - self.min[1]) / self.res))
        iz = int(math.floor((z - self.min[2]) / self.res))
        if ix < 0 or iy < 0 or iz < 0 or ix >= self.num[0] or iy >= self.num[1] or iz >= self.num[2]:
            return False
        return not self.solid_ix(ix, iy, iz)

    def body_free(self, x: float, floor_y: float, z: float) -> bool:
        """站立点能否塞下人体胶囊 —— **与引擎 queryCapsule 同一把尺子**（2026-11-05）。

        旧判据只采「中轴 + 4 个轴向点」，而引擎的身体是**扫掠胶囊**（含圆周各方向）。
        实测冰河期：前方 0.6~1.0m 处轴向 9 个高度全判"自由"，`queryCapsule` 却命中
        `push=[-0.12,0,0]` ⇒ 门里"52㎡ 能走"在引擎里走不到 1m 就被顶停。
        门比物理松 = 假绿。现在按圆周 8 点（4 轴向 r + 4 斜向 r/√2）×逐高度采样。
        """
        r = _WALK_RADIUS
        d = round(r * 0.7071, 4)
        step = max(self.res, _WALK_FREE_BAND / 8.0)
        pts = ((x, z), (x + r, z), (x - r, z), (x, z + r), (x, z - r),
               (x + d, z + d), (x + d, z - d), (x - d, z + d), (x - d, z - d))
        h = self.res * 0.5
        while h <= _WALK_FREE_BAND:
            for px, pz in pts:
                if not self.free_at(px, floor_y + h, pz):
                    return False
            h += step
        return True

    def standable_below(self, x: float, z: float, y_from: float) -> Optional[float]:
        """自 y_from 向下找第一个「顶面可站立」的地面高度（体素顶），找不到返回 None。"""
        iy = int(math.floor((y_from - self.min[1]) / self.res))
        while iy >= 0:
            fy = self.min[1] + (iy + 1) * self.res
            if self.solid_ix(int(math.floor((x - self.min[0]) / self.res)), iy,
                             int(math.floor((z - self.min[2]) / self.res))) and \
                    self.body_free(x, fy, z):
                return fy
            iy -= 1
        return None


async def _saved_camera(model_id: str) -> Optional[list]:
    """读海报保存的镜头位置（models_3d.camera_params.position）。

    与前端 /showcase 传给引擎的初始相机同源，且同为引擎世界系（= 碰撞网格系），
    ⇒ 可以直接拿去查碰撞体体素，不需要再做坐标变换。
    """
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker as _asm
        from app.models.model import Model3D as _M
        async with _asm() as db:
            row = (await db.execute(_sel(_M).where(_M.id == model_id))).scalar_one_or_none()
            cp = row.camera_params if row is not None else None
            if isinstance(cp, str):
                cp = json.loads(cp)
            pos = cp.get("position") if isinstance(cp, dict) else None
            if isinstance(pos, (list, tuple)) and len(pos) >= 3:
                return [float(pos[0]), float(pos[1]), float(pos[2])]
    except Exception as e:  # noqa: BLE001 —— 读不到就跳过该判据，不影响生成
        logger.debug(f"[collision] 读海报镜头失败（跳过几何验收）: {e}")
    return None


def interior_obstacle_ratio(grid, floor_y: float, *,
                            band_lo: float = 0.35, band_hi: float = 1.9,
                            margin_ratio: float = 0.08, margin_min: float = 1.5,
                            max_samples: int = 1200) -> dict:
    """只读度量：室内「人体净空带」里有多少比例的采样列被实心体素占据。

    为什么需要（2026-11-07）：`walk_verdict` 只判「能不能走」，**不判「挡不挡室内」**。
    · 合成房间（地板+四周外墙）室内是空的 ⇒ 本指标 ≈ 0（走路会穿展墙/展品）
    · 真实几何 carve（墙/展品都在）⇒ 本指标明显 > 0
    因此它能把"能走但穿墙"这种假达标**量化出来**，用于重建实验的验收取证。

    纪律：纯只读、采样封顶（默认 ≤1200 列 × 带内 0.25m 垂直步长），**不参与 ok 判定**，
    任何异常返回 `{ratio: None, skipped:...}`，绝不影响生成/验收主流程。
    """
    try:
        span_x = float(grid.num[0]) * float(grid.res)
        span_z = float(grid.num[2]) * float(grid.res)
        # 内缩边距：默认 1.5m，但小模型按短边 25% 收缩（避免内区被完全吃掉 ⇒ 直接跳过）
        _small = min(span_x, span_z)
        m = max(0.5, min(float(margin_min), _small * 0.25),
                _small * float(margin_ratio))
        x0, x1 = grid.min[0] + m, grid.min[0] + span_x - m
        z0, z1 = grid.min[2] + m, grid.min[2] + span_z - m
        if x1 <= x0 or z1 <= z0:
            return {"ratio": None, "skipped": "interior_region_empty"}
        step = max(0.5, ((x1 - x0) * (z1 - z0) / max(1, int(max_samples))) ** 0.5)
        nx = max(1, int((x1 - x0) / step) + 1)
        nz = max(1, int((z1 - z0) / step) + 1)
        res = float(grid.res)
        iy0 = max(0, int(math.floor((floor_y + band_lo - grid.min[1]) / res)))
        iy1 = min(int(grid.num[1]) - 1, int(math.floor((floor_y + band_hi - grid.min[1]) / res)))
        if iy1 < iy0:
            return {"ratio": None, "skipped": "free_band_outside_grid"}
        vy = max(1, int(math.ceil(0.25 / res)))       # 带内垂直采样步长 ≤ 0.25m
        iys = list(range(iy0, iy1 + 1, vy)) or [iy0]
        blocked = sampled = 0
        for i in range(nx):
            ix = int(math.floor((x0 + i * step - grid.min[0]) / res))
            for j in range(nz):
                iz = int(math.floor((z0 + j * step - grid.min[2]) / res))
                sampled += 1
                for iy in iys:
                    if grid.solid_ix(ix, iy, iz):
                        blocked += 1
                        break
        return {"ratio": round(blocked / sampled, 3) if sampled else None,
                "blocked": blocked, "sampled": sampled,
                "band_m": [round(band_lo, 2), round(band_hi, 2)],
                "step_m": round(step, 2)}
    except Exception as e:  # noqa: BLE001 —— 只读度量，失败不影响主流程
        return {"ratio": None, "skipped": f"error:{type(e).__name__}"}


def check_walk_geometry(model_dir: Path, cam: Optional[list],
                        grid: Optional["_VoxelGrid"] = None,
                        expected_size: Optional[list] = None) -> dict:
    """几何验收门 → {ok, issues[], metrics{}}。

    ①产物必须覆盖海报机位、且占地不能只剩一个小方块（filter-cluster 选错簇的典型症状：
      刘祠堂背 2026-10-31 重建出 2.6×3.6×2.1m 的孤岛，密度反而"合格"）；
    ②镜头列必须站得起来（自镜头上方往下找可站立地面）；站不起来时给出**最近可站点距离**，
      供阶梯按"偏差最小"挑产物；
    ③以该地面高度为基准，周边抽样列在该高度有地面且塞得下胶囊的比例必须成片，
      否则"只有一个坑能站"的产物会一路绿灯到前端才暴露。
    读不到产物/老格式 → {ok:True, skipped:reason}，不阻塞生成（体积门已经管得住）。
    """
    g = grid if grid is not None else _VoxelGrid.load(model_dir)
    if g is None:
        return {"ok": True, "issues": [], "metrics": {}, "skipped": "产物不可解析或为 v1.0 老格式"}
    out: dict = {"ok": True, "issues": [], "metrics": {}}
    try:
        span_x = g.num[0] * g.res
        span_z = g.num[2] * g.res
        out["metrics"]["grid_span"] = [round(span_x, 2), round(g.num[1] * g.res, 2), round(span_z, 2)]
        # ① 占地覆盖：网格水平跨度 vs 模型自身水平跨度
        if expected_size and len(expected_size) >= 3:
            _ex, _ez = float(expected_size[0]), float(expected_size[2])
            _cov = min(span_x / max(0.1, _ex), span_z / max(0.1, _ez))
            out["metrics"]["coverage"] = round(_cov, 3)
            if _cov < _GRID_COVERAGE_MIN:
                out["issues"].append(
                    f"碰撞体只覆盖模型占地的 {_cov * 100:.0f}%"
                    f"（网格 {span_x:.1f}×{span_z:.1f}m vs 模型 {_ex:.1f}×{_ez:.1f}m）"
                    f"⇒ filter-cluster 选错了连通簇，产物只是一个小孤岛")
                out["ok"] = False
            # ★ 反向：范围远大于模型 = 离群点/天空噪点没裁掉，引擎会在稀疏巨型网格里找不到立足点
            _rng = max(span_x / max(0.1, _ex), span_z / max(0.1, _ez),
                       (g.num[1] * g.res) / max(0.1, float(expected_size[1])))
            out["metrics"]["range_ratio"] = round(_rng, 2)
            if _rng > _GRID_RANGE_MAX:
                out["issues"].append(
                    f"碰撞体范围是模型的 {_rng:.1f} 倍"
                    f"（网格 {span_x:.0f}×{g.num[1] * g.res:.0f}×{span_z:.0f}m vs 模型 "
                    f"{_ex:.0f}×{float(expected_size[1]):.0f}×{_ez:.0f}m）⇒ 离群点没裁掉，行走会不可控")
                out["ok"] = False
        if not cam:
            out["skipped"] = "没有镜头坐标（未按海报机位验收）"
            return out
        cx, cy, cz = float(cam[0]), float(cam[1]), float(cam[2])
        in_grid = (g.min[0] <= cx <= g.min[0] + span_x
                   and g.min[2] <= cz <= g.min[2] + span_z)
        out["metrics"]["camera_in_grid"] = in_grid
        if not in_grid:
            out["issues"].append(
                f"海报机位 ({cx:.1f}, {cy:.1f}, {cz:.1f}) 不在碰撞体范围内"
                f"（网格 x {g.min[0]:.1f}~{g.min[0] + span_x:.1f} / "
                f"z {g.min[2]:.1f}~{g.min[2] + span_z:.1f}）⇒ 切行走必然被搬走")
            out["ok"] = False
        floor = g.standable_below(cx, cz, cy + 0.6) if in_grid else None
        relocated_m = None
        if floor is None:
            # ★ 与引擎同口径（见 _RELOCATE_TOL）：机位列站不住 ≠ 产物不可用。
            #   前端切行走会在原点 5m 内就近落点 ⇒ 最近可站点在半径内即接受，
            #   并以该落点地面高度作为后续"能走通面积"的基准；超出半径才判死。
            nearest = _nearest_standable(g, cx, cz, cy, _RELOCATE_MAX)
            out["metrics"]["nearest_standable"] = nearest
            _d = nearest["dist"] if nearest else None
            if nearest and _d is not None and _d <= _RELOCATE_TOL:
                relocated_m = float(_d)
                floor = nearest["floor_y"]
                out["metrics"]["relocated_m"] = round(relocated_m, 2)
            else:
                out["issues"].append(
                    f"镜头机位 ({cx:.1f}, {cy:.1f}, {cz:.1f}) 这一列向下找不到可站立地面"
                    f"（需要实心地面 + 上方 {_WALK_FREE_BAND}m 净空），"
                    + (f"最近可站处在 {_d:.1f}m 外（超出引擎 {_RELOCATE_TOL:.0f}m 就近落点半径）"
                       f" ⇒ 切行走会跳走" if nearest
                       else f"且 {_RELOCATE_MAX:.0f}m 内没有任何可站点 ⇒ 切行走必然下坠或卡死"))
                out["ok"] = False
                return out
        out["metrics"]["camera_column"] = {
            "cam": [round(cx, 2), round(cy, 2), round(cz, 2)],
            "floor_y": round(floor, 2) if floor else None,
            "drop": round(cy - floor, 2) if floor else None,
            "relocated_m": round(relocated_m, 2) if relocated_m is not None else None,
        }
        # ★ 2026-11-07 只读度量（不参与 ok）：室内净空带被实体占据的比例。
        #   ≈0 ⇒ 空壳房间（能走但穿展墙/展品）；明显>0 ⇒ 室内有真实墙/展品参与碰撞。
        #   重建实验的验收就靠它把"穿墙是否解决"量化出来，避免只能靠肉眼。
        out["metrics"]["interior_obstacle_ratio"] = interior_obstacle_ratio(g, floor)
        # ③ 成片性：不看"平面占比"（长条街道的分母是整包底面，正常街道也只有 6%），
        #    直接算**从海报落点能走通的面积** —— 这才是"进去能不能走"的口径。
        #    实测依据（2026-10-31 刘祠堂背裸 carve）：平面占比 6%，但真实前端连点三下走了
        #    0.11/1.24/2.09m，机位 XZ 一点没偏 ⇒ 占比低不等于走不动。
        step = max(1.0, min(span_x, span_z) / 60.0)
        # ★ 超大网格（>5000㎡，如 200m 长街道）逐列×净空扫描开销巨大（亿级体素查询 ⇒ 分钟级），
        #   这里按面积再抽稀，把采样列数收敛到 ~1500；仅大场景触发，小场景(冰河期/丽水)不受影响。
        _area_m2 = span_x * span_z
        if _area_m2 > 5000.0:
            step = max(step, (_area_m2 / 1500.0) ** 0.5)
        nx = int(span_x / step) + 1
        nz = int(span_z / step) + 1
        band = 3.0                      # 允许 ±3m 的高差（台阶/缓坡）
        ok_cols = [[False] * nz for _ in range(nx)]
        standable = 0
        fy_ok: list = []               # 可站列的地面高度（用于"地面连续性"判定）
        for i in range(nx):
            px = g.min[0] + i * step
            for j in range(nz):
                fy = g.standable_below(px, g.min[2] + j * step, floor + band)
                ok = fy is not None and fy >= floor - band
                ok_cols[i][j] = ok
                if ok:
                    standable += 1
                    fy_ok.append(round(float(fy), 1))
        # 从镜头最近的可站格出发做连通域（4 邻接）
        si = min(nx - 1, max(0, int(round((cx - g.min[0]) / step))))
        sj = min(nz - 1, max(0, int(round((cz - g.min[2]) / step))))
        if not ok_cols[si][sj]:
            best = None
            for i in range(nx):
                for j in range(nz):
                    if ok_cols[i][j]:
                        d2 = (i - si) ** 2 + (j - sj) ** 2
                        if best is None or d2 < best[0]:
                            best = (d2, i, j)
            if best is not None:
                si, sj = best[1], best[2]
        reached = 0
        if ok_cols[si][sj]:
            seen = [[False] * nz for _ in range(nx)]
            stack = [(si, sj)]
            seen[si][sj] = True
            while stack:
                i, j = stack.pop()
                reached += 1
                for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    a, b = i + di, j + dj
                    if 0 <= a < nx and 0 <= b < nz and not seen[a][b] and ok_cols[a][b]:
                        seen[a][b] = True
                        stack.append((a, b))
        area = round(reached * step * step, 1)
        total_cols = nx * nz
        out["metrics"]["plane"] = {"sampled": total_cols, "standable": standable,
                                   "ratio": round(standable / total_cols, 3) if total_cols else 0.0,
                                   "sample_step_m": round(step, 2)}
        out["metrics"]["walk_area_m2"] = area
        # ★ 地面连续性：可站列地面高度的主平面占比（防"展品顶/碎面"冒充室内地面）
        _dom = 0.0
        if fy_ok:
            import collections as _col
            _dom = max(_col.Counter(fy_ok).values()) / len(fy_ok)
        out["metrics"]["floor_continuity"] = round(_dom, 3)
        # 室内可走占比（参考）：可走面积 / 模型水平占地
        if expected_size and len(expected_size) >= 3:
            try:
                _foot = max(1.0, float(expected_size[0]) * float(expected_size[2]))
                out["metrics"]["interior_coverage"] = round(area / _foot, 3)
            except Exception:  # noqa: BLE001
                pass
        # ★ 2026-11-05 与运行时同分辨率（严格审查的最后一环）：
        #   上面用 step≥1m 的 4 邻域做连通，等于允许"一步跨过 1m 内的障碍与高差"；
        #   而 m28 A* 是 0.3m 格 + 8 邻域(禁擦角) + 台阶 ≤0.45m + 扫掠胶囊净空。
        #   冰河期实测两者结论相反：门报 49㎡ 可走，A* 从机位只连通 6 格(0.5㎡)，
        #   用户观感＝"点哪儿都不走" ⇒ 门比运行时宽松就是假绿。
        #   这里按运行时同参再算一遍，并**取两者更严的一份**参与判定。
        _E_CELL, _E_UP, _E_DOWN = 0.3, 0.45, 1.2
        ex = int(span_x / _E_CELL) + 1
        ez = int(span_z / _E_CELL) + 1
        if ex * ez <= 60000:                       # 超大场景仍退回 1m 近似（开销闸门）
            e_ok = [[False] * ez for _ in range(ex)]
            e_fy = [[0.0] * ez for _ in range(ex)]
            for i in range(ex):
                px = g.min[0] + (i + 0.5) * _E_CELL
                for j in range(ez):
                    pz = g.min[2] + (j + 0.5) * _E_CELL
                    fy2 = g.standable_below(px, pz, floor + band)
                    if fy2 is not None and abs(fy2 - floor) <= band:
                        e_ok[i][j] = True
                        e_fy[i][j] = float(fy2)
            esi = min(ex - 1, max(0, int((cx - g.min[0]) / _E_CELL)))
            esj = min(ez - 1, max(0, int((cz - g.min[2]) / _E_CELL)))
            if not e_ok[esi][esj]:
                cand = None
                for i in range(ex):
                    for j in range(ez):
                        if e_ok[i][j]:
                            d2 = (i - esi) ** 2 + (j - esj) ** 2
                            if cand is None or d2 < cand[0]:
                                cand = (d2, i, j)
                if cand is not None:
                    esi, esj = cand[1], cand[2]
            seen2 = set()
            stack2 = []
            if e_ok[esi][esj]:
                seen2.add((esi, esj))
                stack2.append((esi, esj))
            while stack2:
                i, j = stack2.pop()
                for di in (-1, 0, 1):
                    for dj in (-1, 0, 1):
                        if not di and not dj:
                            continue
                        a, b = i + di, j + dj
                        if not (0 <= a < ex and 0 <= b < ez) or (a, b) in seen2 or not e_ok[a][b]:
                            continue
                        if di and dj and (not e_ok[i + di][j] or not e_ok[i][j + dj]):
                            continue                   # 禁擦角，同 m28
                        dh = e_fy[a][b] - e_fy[i][j]
                        if dh > _E_UP or dh < -_E_DOWN:
                            continue                   # 台阶约束，同 m28
                        seen2.add((a, b))
                        stack2.append((a, b))
            area_engine = round(len(seen2) * _E_CELL * _E_CELL, 1)
        else:
            area_engine = area
        out["metrics"]["walk_area_engine_m2"] = area_engine
        area = min(area, area_engine)
        if area < _MIN_WALK_AREA:
            out["issues"].append(
                f"从海报落点能走通的面积只有 {area}m²（1m 格口径 {reached} 格，"
                f"引擎口径 0.3m 格 {area_engine}m²）⇒ 门与运行时同参后仍走不通，"
                f"这个碰撞体不适合行走模式（应改用合成房间或提高几何精度）")
            out["ok"] = False
        if fy_ok and _dom < _FLOOR_CONTINUITY_MIN:
            _top = (__import__("collections").Counter(fy_ok).most_common(3))
            out["issues"].append(
                f"可走地面高度分散（主平面仅占 {_dom * 100:.0f}%：可站面散落在 "
                f"{'、'.join(f'{y}m×{n}' for y, n in _top)} 等高度）⇒ 多数是展品顶/台座而非连续地面，"
                f"切行走会踩在展品顶上/掉进缝里 ⇒ 判定为『能站但不在室内地面』，不可用")
            out["ok"] = False
    except Exception as e:  # noqa: BLE001 —— 验收异常不阻塞生成，但**绝不能因此报"通过"**
        # ★ 2026-11-06（《千年处州入画来》假绿根因之一）：旧写法返回 ok=True ⇒ 几何门一旦抛异常，
        #   生成侧 3713 行 `walk_check.get("ok", True)` 就把这条产物记成 walk_ok=true，
        #   而同一份网格现场重算 walk_verdict 是 ok=false（主平面 44%<50%）。
        #   "判据没跑成"与"判据通过"是两件事：前者必须显式暴露为不达标/待复核，否则面板假绿、
        #   用户按绿灯去走 → 踩展品顶/掉缝，比红难查得多。
        return {"ok": False,
                "issues": [f"几何验收未能执行（{type(e).__name__}: {str(e)[:80]}）"
                           f"⇒ 不能判定可行走，请按『待复核』处理，勿当作达标"],
                "metrics": {}, "skipped": f"几何验收异常: {str(e)[:80]}"}
    return out


def walk_verdict(model_dir: Path, cam: Optional[list],
                 expected_size: Optional[list] = None) -> dict:
    """现行标准下的行走判定 = 质量自检 + 几何验收门（**生成定稿与事后复审共用同一口径**）。

    为什么要抽出来：复审若另抄一份组合逻辑，两边判据就会随版本漂移 ——
    漂移的后果不是报错，而是"同一个产物在界面上一次达标一次不达标"，比 bug 更难查。
    生成侧原来就是这两步顺序组合（check_walk_quality 后并入 check_walk_geometry 的
    issues/metrics），这里逐字保持该顺序与合并方式，语义不变。
    """
    chk = check_walk_quality(model_dir)
    geo = check_walk_geometry(model_dir, cam, None, expected_size)
    if geo.get("issues"):
        chk.setdefault("issues", []).extend(geo["issues"])
        chk["ok"] = False
    if geo.get("metrics"):
        chk.setdefault("metrics", {}).update(geo["metrics"])
    return chk


def _best_layer_coverage(g: "_VoxelGrid", stride: int = 1) -> tuple:
    """最"平铺"的水平层：返回 (best_y, best_cov_pct)。用来判断【点云里到底有没有一片连续地面】。
    覆盖 = 该 Y 层实心 XZ 格 / 采样 XZ 格。低 ⇒ 地面稀疏/碎片，再细体素也补不出"真实地面"。
    stride>1 抽样加速（仅供探针/诊断用，精度够）。"""
    try:
        nx, ny, nz = g.num
        st = max(1, int(stride))
        xs = range(0, nx, st); zs = range(0, nz, st)
        base = len(xs) * len(zs)
        if base <= 0:
            return (None, 0.0)
        best = (0, None)
        for iy in range(ny):
            cnt = 0
            for ix in xs:
                for iz in zs:
                    if g.solid_ix(ix, iy, iz):
                        cnt += 1
            if cnt > best[0]:
                best = (cnt, iy)
        if best[1] is None:
            return (None, 0.0)
        return (round(g.min[1] + best[1] * g.res, 2), round(best[0] / base * 100, 1))
    except Exception:  # noqa: BLE001
        return (None, 0.0)


def floor_diag_line(model_dir: Path, cam: Optional[list],
                    expected_size: Optional[list] = None, check: Optional[dict] = None) -> str:
    """一行"地面判定自证"：明确地面是【按网格相对】判的（不是世界 y=0），
    并说明模型是否跨 y<0、机位列为何可站/不可站、地面连续性、以及**地面可恢复性**
    （最佳水平层覆盖率 → 判断"点云里到底有没有一片连续地面"）——直接回答"到底怎么判/能否真实解决"。"""
    ylo = yhi = None
    try:
        v = _read_json(_voxel_paths(model_dir)[0]) or {}
        gb = v.get("gridBounds") or {}
        ylo = (gb.get("min") or [None, None, None])[1]
        yhi = (gb.get("max") or [None, None, None])[1]
    except Exception as _e:  # noqa: BLE001
        logger.warning(f"[collision] 地面判定自证信息生成失败（诊断里缺少地面可恢复性一行）: {type(_e).__name__}: {_e}")
    below = "（含 y<0，按网格相对照常判）" if (ylo is not None and ylo < 0) else "（均在 y≥0）"
    chk = check if check is not None else walk_verdict(model_dir, cam, expected_size)
    m = chk.get("metrics") or {}
    col = m.get("camera_column") or {}
    _reloc = col.get("relocated_m")
    if col.get("floor_y") is not None and not _reloc:
        cam_desc = f"机位列首可站地面 y={col['floor_y']}m（drop {col.get('drop')}）"
    elif _reloc:
        cam_desc = (f"机位列正下方无『实心+1.7m净空』地面，引擎就近落点 {_reloc}m 处可站"
                    f"(y={col.get('floor_y')}m)")
    else:
        ns = m.get("nearest_standable") or {}
        cam_desc = ("机位列自『相机+0.6m』向下无『实心且上方1.7m净空』的地面"
                    + (f"，最近可站 {ns.get('dist')}m 外(y={ns.get('floor_y')})" if ns else "，且附近无可站点"))
    cont = m.get("floor_continuity")
    # 地面可恢复性：最平铺水平层覆盖率（判断"点云本身有没有连续地面"）
    feas = ""
    try:
        g = _VoxelGrid.load(model_dir)
        if g is not None:
            by, cov = _best_layer_coverage(g, stride=4)
            _verdict = ("较连续（可正常出）" if cov >= 45 else
                        "部分/碎片（室内杂、点多被展品挡；需更细体素/合成地面/补拍）" if cov >= 25 else
                        "地面极稀疏（点云缺连续地面，建议补拍或合成地面）")
            feas = f"；地面可恢复性：最佳水平层 y≈{by}m 覆盖 {cov}% → {_verdict}"
    except Exception:  # noqa: BLE001
        pass
    return (f"地面判定（网格相对，非世界 y=0）：网格Y {ylo}~{yhi}m {below}；{cam_desc}"
            + (f"；地面连续性(可站面主平面占比)={cont}" if cont is not None else "") + feas)


def _nearest_standable(g: "_VoxelGrid", cx: float, cz: float,
                       cy: float, max_r: float) -> Optional[dict]:
    """以海报机位为中心向外找最近的可站立点 → {dist, x, z, floor_y} / None。

    只接受"不高于镜头"的地面（floor_y ≤ cy + 0.5），否则会把屋顶/树冠当成落点。
    阶梯用这个距离挑产物：距离越小，切行走的镜头偏移越小（用户要求"不要有太大偏差"）。
    """
    r = max(g.res * 4, 0.5)
    while r <= max_r:
        n = max(8, int(round(2 * math.pi * r / max(g.res * 4, 0.4))))
        for i in range(n):
            a = 2 * math.pi * i / n
            px, pz = cx + r * math.cos(a), cz + r * math.sin(a)
            fy = g.standable_below(px, pz, cy + 0.6)
            if fy is not None and fy <= cy + 0.5:
                return {"dist": round(r, 2), "x": round(px, 2), "z": round(pz, 2),
                        "floor_y": round(fy, 2)}
        r += max(g.res * 4, 0.75)
    return None


def suggest_voxel_for(size: Optional[list], budget: int = WALK_LIMITS["max_voxels"]) -> Optional[float]:
    """按包围盒给出"落在体素预算内"的建议体素边长（界面/失败提示用）。"""
    try:
        if not size or len(size) < 3:
            return None
        prod = 1.0
        for s in size[:3]:
            prod *= max(0.001, float(s))
        vs = (prod / max(1, budget)) ** (1.0 / 3.0)
        return round(min(0.5, max(0.02, vs)), 2)
    except Exception:  # noqa: BLE001
        return None


# ==================== 官方推荐流程（2026-10-30 对齐 PlayCanvas 文档）====================
# 文档：splat-transform/guides/COLLISION.md + SuperSplat Studio → Collision
#   input ─► filter-cluster（隔离主体）─► voxelize ─► fill（indoor/outdoor/object）─► carve
# 三条铁律（官方原文）：
#   ① filter-cluster 用 seed-pos 选"包含该点的连通簇"，专门去掉 floaters/远离主体的几何；
#   ② fill 与 carve 分两步：室内用 --voxel-external-fill 封壳，户外用 --voxel-floor-fill 补地面，
#      单体对象两者都不加；carve 再从 seed 泛洪出**可站立空间**；
#   ③ **seed 必须落在人站得住的位置**（Studio 里默认取视口相机位置）——
#      "Carve produces nothing" = seed 在实体内或胶囊放不下 ⇒ 必须换 seed 重试。
# 官方默认值：voxel-size 0.05 / opacity 0.1 / carve 1.6,0.2 / fill 1.6
SCENE_PRESETS = {
    # 场景类型 → 补全策略（对应官方 Studio 的 Indoor / Outdoor / Object 三选）
    "indoor": {"fill_mode": "room", "fill_size": 1.6},     # --voxel-external-fill
    "outdoor": {"fill_mode": "outdoor", "fill_size": 2.0},  # --voxel-floor-fill
    "object": {"fill_mode": "none", "fill_size": None},     # 两者都不加
}


def _scene_size_for_detect(size: Optional[list]) -> Optional[list]:
    """场景类型判定专用尺度：高度按"可走层"封顶（≤10m）。

    ★ 2026-11-04 真凶：detect_scene_type 用整包 World bbox 的高度判"室内/户外"，
      而点云里天空/吊顶/塔尖等离群会把 Y 撑到几十米（冰河期场景 Y≈41m）⇒ 43m 的**室内展厅**
      被误判成"户外地形"，于是阶梯先试 floor-fill（补地面）而不是 ext-fill（封外墙），
      直接跑偏。把高度按可走层封顶后，室内展厅能正确判为 indoor；户外大场景靠"水平>60m"仍判户外。
    """
    if not size or len(size) < 3:
        return size
    s = list(size)
    try:
        s[1] = min(float(s[1]), 10.0)
    except (TypeError, ValueError):
        pass
    return s


def detect_scene_type(probe: dict, size: Optional[list]) -> str:
    """粗判场景类型（仅用于决定"先试哪种补全"，失败会自动换另一种，不影响成功率）。

    判据（都很轻量，基于探针已有的信息）：
      · 高度/水平比：室内层高通常 < 5m 且水平较大；户外地形高差大或天空噪点多；
      · 探针 suggest_fill（历史由包围盒形状推断）；
      · 单体对象：水平 < 8m 且高度 ≈ 水平（小摆件）。
    """
    try:
        if probe.get("suggest_fill") in ("room", "outdoor"):
            return "room" == probe["suggest_fill"] and "indoor" or "outdoor"
        if not size or len(size) < 3:
            return "outdoor"
        x, y, z = (float(size[0]), float(size[1]), float(size[2]))
        horiz = max(x, z)
        if horiz < 8.0 and y < max(3.0, horiz * 0.8):
            return "object"     # 小摆件/单体：不补全也够
        if y <= max(6.0, horiz * 0.6) and horiz <= 60.0:
            return "indoor"     # 水平不大 + 层高低 ⇒ 才是"室内房间"
        # ★ 2026-10-31：光看"高度/水平比"会把 160m 长的**开放街道**判成室内（街面当然比街长短得多），
        #   于是阶梯首选 ext-fill ⇒ 把天空/街道开放空间灌成实心，中心柱全实心、找不到立足点。
        #   室内必须有"围合的小空间"这一条硬条件：水平占地 > 60m 一律按户外/地形处理。
        return "outdoor"        # 高差大 / 有天空噪点 ⇒ 户外或地形
    except Exception:  # noqa: BLE001
        return "outdoor"


# ==================== 按模型尺度推导阶梯（2026-10-30 重写，替换单机标定值） ====================
# 为什么旧的必须换掉：旧阶梯里 carve/opacity/fill 全是「丽水莲都 200k 源」一台实测出来的
# 绝对常数，套到 281 台库里必然对相当一部分模型是错的（而且用户调界面参数完全无效）。
# 下面三条量纲关系取自官方源码 splat-transform dist/index.mjs，是推导依据：
#   ① 实心判定（:13845）finalOpacity = 1 - exp(-Σσ) ≥ opacityCutoff，而 σ 取的是
#      「高斯中心到**体素最近点**」的马氏距离（evaluateGaussianForVoxel :13753）
#      ⇒ 体素越大，一堵墙覆盖的体素越多、Σσ 越大 ⇒ 同阈值下墙会被判厚、路会被堵死。
#      官方默认配对 0.05m 体素 ↔ 0.2m 胶囊半径 = 4 体素/半径；体素被预算放宽到 0.27m
#      还按 0.2m 半径 carve，胶囊比一个体素还小，泛洪根本表达不出来。
#   ② 地面补全（writers/write-voxel.d.ts floorFillDilation）语义 = 「距任何实心柱
#      > 2×size 的空 XZ 柱被判为外部、不补地面」⇒ 可补的开放跨度 = 2×fill。
#      写死 2.0 只覆盖 4m：213×108m 的街区街道中间根本不补地面 ⇒ carve 无路可走，
#      这就是户外大场景失败的机制级原因。
#   ③ 胶囊 h/r 是**人的物理尺寸，不随场景大小变**；随场景变的是体素边长（①）与
#      开放跨度（②）。旧阶梯把胶囊缩到 1.2,0.15 低于运行时 walk-controller 的
#      1.5+0.2（m05-camera.js:1197/1238），生成时"挖得开"但引擎里必然穿模卡住。
OFFICIAL_VOXEL = 0.05          # 官方 --voxel-size 默认
OFFICIAL_CARVE_R = 0.2         # 官方 --voxel-carve 默认半径
CARVE_VOXEL_MIN = 3.0          # 胶囊半径至少覆盖的体素数，低于它泛洪表达不出来
FILL_SPAN_FACTOR = 2.0         # 官方语义：可补开放跨度 = 2×fill
FILL_MAX = 20.0                # 与 sanitize_opts 的上限一致
CHESSBOARD_MARGIN = 1.15       # 切比雪夫距离略低估欧氏距离，补个安全系数
# scene_type → 官方补全参数（external-fill 封壳=室内 / floor-fill 补地面=户外）
_SCENE_FILL_FLAG = {"indoor": "--voxel-external-fill", "outdoor": "--voxel-floor-fill"}
_FLAG_SHORT = {"--voxel-external-fill": "ext-fill", "--voxel-floor-fill": "floor-fill"}
# 补全策略是"选错就全盘失败"的维度（室内封壳 vs 户外补地面互不通用），所以阶梯末尾
# 追加对立策略兜底：场景类型只是粗判，判错不该逼用户手动重建一次。
_FILL_OPPOSITE = {"--voxel-external-fill": "--voxel-floor-fill",
                  "--voxel-floor-fill": "--voxel-external-fill"}


def measure_open_span(pts: Optional[list], b_lo: Optional[list], b_hi: Optional[list],
                      cell: float = 0.5, max_cells: int = 400_000,
                      pct: float = 95.0) -> Optional[float]:
    """量「最大开放跨度」（米）：XZ 平面上离实心柱最远的空地有多远。

    用途见上方依据②：--voxel-floor-fill 的 dilation 决定"多宽的空地还算室内、给补地面"，
    所以 fill 必须由实测跨度推出来，不能写死。
    做法：点云 → XZ 占用栅格 → 8 邻域多源 BFS（切比雪夫距离）→ 取空格距离的高分位。
    返回 None = 点云或包围盒不可用（调用方回退到包围盒估算）。
    """
    if not pts or b_lo is None or b_hi is None:
        return None
    try:
        import math
        from collections import deque
        x0, x1 = sorted((float(b_lo[0]), float(b_hi[0])))
        z0, z1 = sorted((float(b_lo[2]), float(b_hi[2])))
        if x1 - x0 <= 0 or z1 - z0 <= 0:
            return None
        # 栅格规模封顶：超预算就按面积放大 cell（用分辨率换内存）
        cell = max(float(cell), math.sqrt((x1 - x0) * (z1 - z0) / max(1000, max_cells)))
        nx = max(1, int((x1 - x0) / cell) + 1)
        nz = max(1, int((z1 - z0) / cell) + 1)
        if nx * nz > max_cells:
            return None
        solid = bytearray(nx * nz)
        q: deque = deque()
        for x, _y, z in pts:
            if not (x0 <= x <= x1 and z0 <= z <= z1):
                continue
            k = int((z - z0) / cell) * nx + int((x - x0) / cell)
            if not solid[k]:
                solid[k] = 1
                q.append(k)
        if not len(q) or len(q) == nx * nz:
            return None
        dist = [-1] * (nx * nz)
        for k in q:
            dist[k] = 0
        while q:
            k = q.popleft()
            ix, iz = k % nx, k // nx
            for dz in (-1, 0, 1):
                jz = iz + dz
                if jz < 0 or jz >= nz:
                    continue
                for dx in (-1, 0, 1):
                    jx = ix + dx
                    if dx == 0 and dz == 0 or jx < 0 or jx >= nx:
                        continue
                    j = jz * nx + jx
                    if solid[j] or dist[j] >= 0:
                        continue
                    dist[j] = dist[k] + 1
                    q.append(j)
        empty = sorted(d * cell for d in dist if d > 0)
        if not empty:
            return None
        return round(empty[min(len(empty) - 1, int(len(empty) * pct / 100))], 2)
    except Exception:  # noqa: BLE001
        return None


def capsule_floor(opts: dict) -> tuple:
    """给定参数（含实际下发的体素边长）算胶囊的**物理+可解析**下限 (h, r)。

    只放大不缩小：胶囊小于人体（运行时 1.5+0.2 / 0.2）必然穿模卡住，
    小于体素分辨率则泛洪表达不出来，两者都取 max。
    """
    vs = float(opts.get("voxel_size") or OFFICIAL_VOXEL)
    h = max(float(opts.get("carve_h") or _CARVE_MIN_H), _CARVE_MIN_H, CARVE_VOXEL_MIN * vs)
    r = max(float(opts.get("carve_r") or _CARVE_MIN_R), _CARVE_MIN_R, CARVE_VOXEL_MIN * vs)
    return round(h, 2), round(r, 2)


def derive_ladder(opts: dict, scene_type: str,
                  open_span: Optional[float] = None) -> list:
    """生成尝试阶梯：第 1 档 = 用户填的参数原样生效，后续档按官方方向单调放宽。

    每一档放宽什么都有依据（见上方 ①②③）：
      · fill    ← 实测开放跨度 / 2，不够再乘 1.6；
      · opacity ← 体素变粗后同阈值会把墙判厚，堵路时往**高**调削薄墙
                  （旧阶梯往低调，方向是反的）；
      · seed dy ← 至少胶囊半高，否则胶囊放不下；
      · 胶囊    ← 全程固定在 capsule_floor() 的结果上，不参与放宽（人的尺寸不是旋钮）。
    末尾追加"另一种补全策略"兜底：场景类型只是粗判，判错时不必让用户手动重建一次。
    """
    h, r = capsule_floor(opts)
    op0 = float(opts.get("voxel_opacity") or VOXEL_OPACITY)
    dy0 = max(SEED_GROUND_OFFSET, h * 0.5)
    fill0 = float(opts.get("fill_size") or FILL_SIZE)
    # ★ 2026-11-04：need_raw 是"按开放跨度该补多大"的**未封顶**值；need 是给
    #   floor-fill 主档用的（受 FILL_DILATE_MAX 封顶，防止 XZ 大膨胀吞掉贴墙机位）。
    #   另一条实测：大跨度展厅（开放跨度 15m）里，**未封顶**的 floor-fill(≈8.6m) 才产出
    #   通过全部验收门的产物（29,595 节点 / 密度 0.2528%）；封顶到 0.6/1.6/2.56 全部因
    #   "机位列向下无地面"被判不合格。故 opposite 兜底档保留 need_raw，并在大跨度时前置。
    need_raw = 0.0 if not open_span else open_span / FILL_SPAN_FACTOR * CHESSBOARD_MARGIN
    need = need_raw
    flag = _SCENE_FILL_FLAG.get(scene_type)
    if flag == "--voxel-floor-fill" and need > FILL_DILATE_MAX:
        need = FILL_DILATE_MAX      # 只封顶自动放宽的那一截，依据见 FILL_DILATE_MAX 注释
    fill1 = round(min(FILL_MAX, max(fill0, need)), 2)
    fill2 = round(min(FILL_MAX, fill1 * 1.6), 2)
    op1 = round(min(0.6, max(op0 * 3.0, op0 + 0.15)), 3)
    carve = f"{h},{r}"
    plans: list = []
    if flag:
        # 档位名会直接出现在进度条和诊断日志里，必须看得出"用的哪种补全"
        short = _FLAG_SHORT[flag]
        plans += [
            {"label": f"{scene_type}/{short}{fill1}", "fill": (flag, str(fill1)),
             "carve": carve, "opacity": str(op0), "dy": round(dy0, 2)},
            {"label": f"{scene_type}/{short}{fill2}", "fill": (flag, str(fill2)),
             "carve": carve, "opacity": str(op0), "dy": round(dy0 + 1.0, 2)},
            {"label": f"{scene_type}/{short}{fill2}/削薄墙", "fill": (flag, str(fill2)),
             "carve": carve, "opacity": str(op1), "dy": round(dy0 + 1.0, 2)},
        ]
        if scene_type == "outdoor":
            # ★ 2026-10-31 实测（刘祠堂背）：裸 carve 能让海报那一列站住（地面 -1.17，只比
            #   海报机位低 1.54m），但可站平面只有 6%（splat 地面本身有孔洞）；而 floor-fill
            #   1.6/2.56 的 XZ 膨胀会把镜头那列连同附近的墙一起填死（最近可站反而被推到 2m 外）。
            #   ⇒ 补一档"小半径 floor-fill"：补地面孔洞，又不至于吞掉贴墙的机位。
            plans.insert(0, {"label": f"outdoor/{short}{FILL_DILATE_MAX}",
                             "fill": (flag, str(FILL_DILATE_MAX)),
                             "carve": carve, "opacity": str(op0), "dy": round(dy0, 2)})
            # ★ 再补一档「带聚类的裸 carve」：splat 拍到的地面本身就是实心，补全只会在开阔街道上
            #   帮倒忙（floor-fill 把贴墙机位填死、ext-fill 只留孤岛）。此前户外阶梯里只有
            #   "不聚类"的裸 carve ⇒ 关掉聚类后离群点把产物撑到模型的 2.5 倍（86M 体素）。
            #   聚类 seed 现在优先取海报机位，能保住机位所在的那段街道。
            plans.insert(1, {"label": "outdoor/裸carve", "fill": None,
                             "carve": carve, "opacity": str(op0), "dy": round(dy0, 2)})
    else:
        plans += [
            {"label": "object/裸carve", "fill": None, "carve": carve,
             "opacity": str(op0), "dy": round(dy0, 2)},
            {"label": "object/裸carve/削薄墙", "fill": None, "carve": carve,
             "opacity": str(op1), "dy": round(dy0 + 1.0, 2)},
        ]
    other = _FILL_OPPOSITE.get(flag or "")
    if other:
        # ★ 2026-11-04：opposite 档用**未封顶**的 need_raw（大跨度场景实测才够）；
        #   开放跨度 ≥12m（大厅/街区级）时前移到第 2 档，避免把 8 次尝试耗在注定失败的
        #   小半径补全上（冰河期实测：第 8 次才命中，单次 ~70s ⇒ 白花 ~9 分钟）。
        _fill_other = round(min(FILL_MAX, max(float(opts.get("fill_size") or FILL_SIZE), need_raw)), 2)
        plans.append({"label": f"兜底-{_FLAG_SHORT[other]}{_fill_other}",
                      "fill": (other, str(_fill_other)),
                      "carve": carve, "opacity": str(op0), "dy": round(dy0 + 1.0, 2)})
    # ★★ 2026-11-04（冰河期实测，一次性成功的关键）：**大跨度场景前置一档"大半径 floor-fill"**。
    #   证据：该展厅（开放跨度 15m）在 8 次尝试里，只有 fill≈8.6m 的 floor-fill 产出通过
    #   全部验收门的产物（29,595 节点 / 密度 0.2528% / 机位列站得住）；而 0.6/1.6/2.56
    #   全部因"机位列向下无地面"被拒、ext-fill 只留 9% 孤岛。
    #   做法：floor 主档 + 跨度≥12m 时，在第 2 档插入 need_raw 半径的 floor-fill
    #   （不封顶到 FILL_DILATE_MAX —— 封顶值是为"贴墙机位"设的，大跨度展厅不适用）。
    # ★★ 2026-11-04（两轮实测同一结论）：**大跨度场景第 1 档就用大半径 floor-fill**。
    #   冰河期（开放跨度 15m）两轮独立运行，最终产出合格产物的唯一策略都是
    #   floor-fill≈8.6m（另一轮耗时 471s 才在第 7 档命中）；而 ext-fill 因"只留 seed 小簇"
    #   或"机位列无地面"连续失败。故 span≥12m 时把它提到**第 1 档**，后面原有阶梯全部保留
    #   作为回退（判错场景最多多花一次 ~70s，不会再逼近 9 分钟）。
    if open_span and open_span >= 12.0 and need_raw > FILL_DILATE_MAX:
        _big = round(min(FILL_MAX, need_raw), 2)
        # ★ 必须与实测胜出的那份「兜底-floor-fill8.62」完全同参：dy=dy0+1.0（抬高 1m）。
        #   上一版只改了 fill 却用 dy=dy0，导致机位列差 1m 找不到地面而失败（run5 实测）。
        plans.insert(0, {"label": f"floor-fill{_big}",
                         "fill": ("--voxel-floor-fill", str(_big)),
                         "carve": carve, "opacity": str(op0), "dy": round(dy0 + 1.0, 2)})
    if flag:
        # ★★ 2026-10-30（2026年丽水世界摄影 实测）：开放场景里"补全"恰恰会把可走空间填死 ——
        #    external-fill 把整片街区空中封壳灌满 ⇒ CLI 报 "blocked after dilation, no free
        #    cell"，换 floor-fill 也一样。这种场景唯一挖得出路的是**不补全的裸 carve**。
        #    同一条实测：--filter-cluster 只留下 31.9K/200K 点的一个碎簇，seed 直接被裁到
        #    网格外（"outside grid"）⇒ 这一档同时关掉聚类。
        # ★★ 2026-11-04（关键前移，解决"被预算打断仍在第 8 档"）：裸 carve(不聚类) 是实测
        #    最稳的"救活"档 —— 刘祠堂背 / 丽水世界摄影 / 冰河期三个硬场景最终都靠它通过
        #    （保留全场覆盖、不被 filter-cluster 剪成小孤岛；filter-box 仍裁离群点，范围门把关）。
        #    此前它排在阶梯**最末**（第 8~10 档），一轮 8×~50s 常把 9 分钟预算耗在注定失败的
        #    补全档上 ⇒ 永远在它之前被打断。现前移到**第 2 档**：首个自动档若失败立即兜这条，
        #    硬场景由 9 次降到 2 次（冰河期实测 338s → 预计 ~100s）。原有各档全部保留为回退。
        plans.insert(1, {"label": "兜底-裸carve(不聚类)", "fill": None, "carve": carve,
                         "opacity": str(op0), "dy": round(dy0, 2), "cluster": False})
    return plans


def _parse_voxel_stats(out: str) -> dict:
    """从 CLI 输出里解析体素化统计（官方关键判据：mixed leaves / interior nodes / seed 越界）。

    官方排障原文：Carve 无输出 = seed 在实体内或胶囊放不下；本函数把这些信号抓出来，
    让上层能"换 seed 重试"而不是把空产物当成功。
    """
    import re as _re
    txt = out or ""
    stats = {"mixed_leaves": None, "interior_nodes": None, "depth": None,
             "seed_outside": ("outside grid" in txt) or ("skipping carve" in txt),
             "carve_skipped": ("skipping carve" in txt)}
    def _num(pattern):
        m = _re.search(pattern, txt)
        if not m:
            return None
        try:
            v = float(m.group(1))
            unit = (m.group(2) or "").upper()
            return int(v * (1000 if unit == "K" else 1000000 if unit == "M" else 1))
        except Exception:  # noqa: BLE001
            return None
    stats["mixed_leaves"] = _num(r"mixed leaves:\s*([\d.]+)\s*([KM]?)")
    stats["interior_nodes"] = _num(r"interior nodes:\s*([\d.]+)\s*([KM]?)")
    m = _re.search(r"octree depth:\s*(\d+)", txt)
    stats["depth"] = int(m.group(1)) if m else None
    return stats


def _read_ply_points(ply: Path, max_samples: int = 200_000) -> Optional[list]:
    """从 PLY 里抽样读 x/y/z（仅支持常见的 binary_little_endian float 布局）。

    用途：① 算 **P1/P99 稳健包围盒**（比 min/max 抗离群点）；② 算 XZ 密度直方图挑 seed。
    失败返回 None（调用方回退到 meta.json 包围盒）。
    """
    import struct as _struct
    try:
        with open(ply, 'rb') as f:
            header = b''
            while b'end_header' not in header:
                chunk = f.readline()
                if not chunk:
                    return None
                header += chunk
            txt = header.decode('ascii', 'ignore')
            if 'format binary_little_endian' not in txt:
                return None
            count = 0
            props: list[str] = []
            for line in txt.splitlines():
                line = line.strip()
                if line.startswith('element vertex'):
                    count = int(line.split()[-1])
                elif line.startswith('property'):
                    parts = line.split()
                    if parts[1] not in ('list',):
                        props.append(parts[-1])
            if not count or not props:
                return None
            idx = {name: props.index(name) for name in ('x', 'y', 'z') if name in props}
            if len(idx) < 3:
                return None
            stride = len(props) * 4          # 假定全 float32（3DGS 输出常见）
            step = max(1, count // max_samples)
            pts = []
            base = f.tell()
            for i in range(0, count, step):
                f.seek(base + i * stride)
                rec = f.read(stride)
                if len(rec) < stride:
                    break
                vals = _struct.unpack(f'<{len(props)}f', rec)
                pts.append((vals[idx['x']], vals[idx['y']], vals[idx['z']]))
            return pts or None
    except Exception:  # noqa: BLE001
        return None


def robust_bounds_from_points(pts: list, lo_pct: float = 1.0, hi_pct: float = 99.0) -> tuple:
    """按分位数算稳健包围盒（丢弃 1% 最远的离群点）。"""
    out_lo, out_hi = [], []
    for axis in range(3):
        col = sorted(p[axis] for p in pts)
        n = len(col)
        lo = col[min(n - 1, int(n * lo_pct / 100))]
        hi = col[min(n - 1, int(n * hi_pct / 100))]
        if hi <= lo:
            lo, hi = col[0], col[-1]
        out_lo.append(round(float(lo), 3))
        out_hi.append(round(float(hi), 3))
    return out_lo, out_hi


MIN_BBOX_COVERAGE = 0.8      # 索引包围盒至少要框住这么比例的实测点，否则它不代表场景范围
# meta.json 的 means.mins/maxs 是**编码用的量化范围**，不保证等于场景真实范围。
# 真机教训（2026年丽水世界摄影）：meta 只 8.3×5.7×8.5m，实际高斯 124×39×137m、
# P1/P99 是 32.7×11×70.8m ⇒ 按 meta 裁剪后产物只覆盖 5% 场景，人落在真空里走不了。


def _bbox_coverage(b_lo: Optional[list], b_hi: Optional[list], pts: list) -> float:
    """实测点云中落在包围盒内的比例（判"索引声明的范围"是否可信）。

    无包围盒/无点 → 0.0（不可信，交给点云范围）；计算异常 → 1.0（保守，不推翻索引值）。
    """
    try:
        if b_lo is None or b_hi is None or not pts:
            return 0.0
        lo = [float(v) for v in b_lo]
        hi = [float(v) for v in b_hi]
        n = len(pts)
        c = sum(1 for p in pts
                if lo[0] <= p[0] <= hi[0] and lo[1] <= p[1] <= hi[1] and lo[2] <= p[2] <= hi[2])
        return c / n
    except Exception:  # noqa: BLE001
        return 1.0


# ==================== 世界系烘焙（网格必须落在引擎采样的坐标系） ====================
# 三条都是 2026-10-31 用合成点云 + splat-transform 3.10.0 **实测标定**的，不是推断：
#   ① 引擎：世界坐标 = E(euler)·缩放·文件坐标 + 位移，E(e)=Rz(ez)·Ry(ey)·Rx(ex)
#      （与 PlayCanvas Quat.setFromEulerAngles 逐点核对；没有 modelTransform 时兜底 Rz(180°)，
#       见 supersplat-viewer26/mods/m12-entry.js）。
#   ② CLI：体素化网格 = E(r)·Rz(180°)·缩放·文件坐标 + 位移（-s/-r/-t 按命令行先后作用）。
#   ③ --filter-box 与 --seed-pos 都在**网格系**里解释：单点 (5,0,0) 落在网格 (-5,0,0)，
#      seed 给 (5,0,0) 直接报 "seed outside grid"，给 (-5,0,0) 才挖得动。
# ⇒ 令 E(r)·Rz180 = E(e) ⇒ r = euler_of(E(e)·Rz180)：无 modelTransform 时 r=(0,0,0)
#   （等于现状，历史产物口径不变），只有用户在「模型朝向」里改过才真的烘。
# ⇒ 但 ③ 意味着：filter-box / seed / 包围盒**一直**得在世界系里算。过去拿文件系坐标当
#   网格系用 ⇒ X/Y 镜像 ⇒ 刘祠堂背 20/20 次 seed_outside、裁剪盒裁错边的真因之一。
def _rot_mat(euler_deg: list) -> list:
    """欧拉角（度）→ 旋转矩阵，口径 = PlayCanvas setLocalEulerAngles：Rz·Ry·Rx。"""
    import math

    def _rx(t):
        s, c = math.sin(t), math.cos(t)
        return [[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]]

    def _ry(t):
        s, c = math.sin(t), math.cos(t)
        return [[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]]

    def _rz(t):
        s, c = math.sin(t), math.cos(t)
        return [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]]

    ex, ey, ez = (math.radians(float(v)) for v in euler_deg)

    def _mul(a, b):
        return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]

    return _mul(_rz(ez), _mul(_ry(ey), _rx(ex)))


def _euler_of(m: list) -> list:
    """_rot_mat 的逆：矩阵 → 欧拉角（度）。m = Rz(c)·Ry(b)·Rx(a) ⇒ m20=-sin b。"""
    import math

    b = math.asin(max(-1.0, min(1.0, -float(m[2][0]))))
    if abs(math.cos(b)) > 1e-9:
        a = math.atan2(float(m[2][1]), float(m[2][2]))
        c = math.atan2(float(m[1][0]), float(m[0][0]))
    else:   # 万向锁：把自由度并到 a 上（结果等价，只是分解不唯一）
        a = math.atan2(-float(m[1][2]), float(m[1][1]))
        c = 0.0
    return [round(math.degrees(v), 4) for v in (a, b, c)]


async def _display_transform(model_id: str) -> dict:
    """读模型的「模型朝向」（metadata_json.renderConfig.modelTransform）→ 烘焙参数。

    返回 {"mat": 3×3 世界旋转, "pos":[..], "scale":k, "cli":[参数...], "euler":[度...],
          "source": "modelTransform"|"默认Rz180"}；任何读取失败都退回默认 Rz180（与引擎一致）。
    单位契约：rotation 存**弧度**（后台 toRad / 引擎 RAD2DEG 已定稿），这里换成度。
    """
    mt: dict = {}
    custom = False
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker as _asm
        from app.models.model import Model3D as _M
        async with _asm() as db:
            row = (await db.execute(_sel(_M).where(_M.id == model_id))).scalar_one_or_none()
            meta = row.metadata_json if row is not None and isinstance(row.metadata_json, dict) else {}
            rc = meta.get("renderConfig") if isinstance(meta.get("renderConfig"), dict) else {}
            cand = rc.get("modelTransform")
            # 引擎判据完全照搬 m12：`modelTransform && modelTransform.rotation` 为真才用自定义值，
            # 否则整套（含 position/scale）忽略并兜底 Rz180。
            if isinstance(cand, dict) and cand.get("rotation"):
                mt = cand
                custom = True
    except Exception as e:  # noqa: BLE001 —— 读不到就按引擎默认，不影响生成
        logger.warning(f"[collision] 读 modelTransform 失败（按默认 Rz180 处理）: {e}")
    _def = {"mat": _rot_mat([0, 0, 180]), "pos": [0.0, 0.0, 0.0], "scale": 1.0,
            "cli": [], "euler": [0.0, 0.0, 180.0], "source": "默认Rz180"}
    if not custom:
        # 没设过「模型朝向」⇒ 引擎兜底 Rz(180°)，而 CLI 的网格系本来就 = Rz(180°)·文件系，
        # 两者已经重合：不烘任何参数（历史产物口径不变）。
        return _def
    try:
        rad = [float(v) for v in (mt.get("rotation") or [0, 0, 0])[:3]]
        if len(rad) < 3:
            rad = [0.0, 0.0, 0.0]
        import math as _m
        euler = [round(_m.degrees(v), 4) for v in rad]
        pos = [float(v) for v in (mt.get("position") or [0, 0, 0])[:3]]
        if len(pos) < 3:
            pos = [0.0, 0.0, 0.0]
        sc = mt.get("scale", 1)
        scale = float(sc[0] if isinstance(sc, (list, tuple)) else sc)
        mat = _rot_mat(euler)
        # CLI 的 -r 参数：E(r)·Rz180 = E(e) ⇒ r = euler_of(E(e)·Rz180)
        c180 = _rot_mat([0, 0, 180])
        prod = [[sum(mat[i][k] * c180[k][j] for k in range(3)) for j in range(3)] for i in range(3)]
        r = _euler_of(prod)
        cli: list = []
        if abs(scale - 1.0) > 1e-6:
            cli += ["-s", f"{scale:g}"]
        if any(abs(v) > 1e-4 for v in r):
            cli += ["-r", ",".join(f"{v:.4f}" for v in r)]
        if any(abs(v) > 1e-6 for v in pos):
            cli += ["-t", ",".join(f"{v:g}" for v in pos)]
        return {"mat": mat, "pos": pos, "scale": scale, "cli": cli,
                "euler": euler, "source": "modelTransform"}
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] modelTransform 解析失败（按默认 Rz180 处理）: {e}")
        return _def


def _to_world(pts: Optional[list], tf: dict) -> Optional[list]:
    """把文件系采样点搬到世界/网格系：w = R·(k·p) + t（与引擎实体变换同式）。"""
    if not pts:
        return pts
    m, t, k = tf["mat"], tf["pos"], tf["scale"]
    out = []
    for p in pts:
        x, y, z = p[0] * k, p[1] * k, p[2] * k
        out.append((round(m[0][0] * x + m[0][1] * y + m[0][2] * z + t[0], 4),
                    round(m[1][0] * x + m[1][1] * y + m[1][2] * z + t[1], 4),
                    round(m[2][0] * x + m[2][1] * y + m[2][2] * z + t[2], 4)))
    return out


def _aabb_to_world(lo: Optional[list], hi: Optional[list], tf: dict) -> tuple:
    """包围盒搬到世界系：旋转会把 AABB 变成 OBB ⇒ 取 8 角点的新 AABB（偏大但安全）。"""
    if lo is None or hi is None:
        return lo, hi
    corners = [(lo[0], lo[1], lo[2]), (lo[0], lo[1], hi[2]), (lo[0], hi[1], lo[2]),
               (lo[0], hi[1], hi[2]), (hi[0], lo[1], lo[2]), (hi[0], lo[1], hi[2]),
               (hi[0], hi[1], lo[2]), (hi[0], hi[1], hi[2])]
    pts = _to_world(corners, tf)
    nlo = [round(min(p[i] for p in pts), 3) for i in range(3)]
    nhi = [round(max(p[i] for p in pts), 3) for i in range(3)]
    return nlo, nhi


def upright_euler_for(file_best: Optional[int], cur_euler: list) -> Optional[list]:
    """源系竖直轴 → 引擎欧拉角（度）的建议值：只做"把源的上方向搬到 +Y"这件事。

    Why 需要它：引擎世界 = E(euler)·文件坐标。轴向对齐的源（Z-up 相机/建模软件、
    X-up 的少数管线）只要绕水平轴转 90° 就正立；用户手填的角度（如 -60°）会把场景
    斜 30°——碰撞体守卫届时判"没正立"直接失败（刘祠堂背真机）。
    保留用户在原竖直轴上的偏航（Z-up 源的 ez / X-up 源的 ex），其余归零。
    返回 None ⇒ 该源不是轴向对齐的（需要人工判断），保持原行为。
    """
    try:
        ez = round(float(cur_euler[2]), 4) if cur_euler and len(cur_euler) > 2 else 0.0
        ex = round(float(cur_euler[0]), 4) if cur_euler else 0.0
    except (TypeError, ValueError):
        ez, ex = 0.0, 0.0
    if file_best == 2:      # 源 Z-up ⇒ Rx(-90)：+Z → +Y（正立，不是倒立）
        return [-90.0, 0.0, ez]
    if file_best == 0:      # 源 X-up ⇒ Rz(+90)：+X → +Y
        return [ex, 0.0, 90.0]
    return None


async def _write_render_rotation(model_id: str, euler_deg: list) -> bool:
    """把正立纠正写回 metadata_json.renderConfig.modelTransform.rotation（弧度）。

    ★ 必须回写：碰撞体烘焙用的是同一份 modelTransform，只改烘焙不改显示会得到
      「碰撞是正的、渲染是斜的」——那比直接失败更难查。position/scale 原样保留。
    """
    import math as _m
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker as _asm
        from app.models.model import Model3D as _M
        async with _asm() as db:
            row = (await db.execute(_sel(_M).where(_M.id == model_id))).scalar_one_or_none()
            if row is None:
                return False
            meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
            rc = dict(meta.get("renderConfig")) if isinstance(meta.get("renderConfig"), dict) else {}
            mt = dict(rc.get("modelTransform")) if isinstance(rc.get("modelTransform"), dict) else {}
            mt["rotation"] = [round(_m.radians(float(v)), 6) for v in euler_deg[:3]]
            mt.setdefault("position", [0, 0, 0])
            mt.setdefault("scale", 1)
            rc["modelTransform"] = mt
            meta["renderConfig"] = rc
            row.metadata_json = meta
            await db.commit()
        logger.warning(f"[collision] 自动正立：模型 {model_id} 朝向已写回 {euler_deg}°（rad 见 metadata）")
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] 自动正立写回失败（保持原朝向）: {e}")
        return False


def core_region_xz(xz, cell: float = 1.0, max_cells: int = 250_000) -> Optional[dict]:
    """从水平点集里找「主区域」：1m 体素 8 邻接连通分量的最大簇的 XZ 范围。

    用途（用户口径「碰撞只覆盖真正可走的室内区域」）：200×232m 的点云里常混着
    远处散点/天空噪点，直接用整包 bbox 建碰撞会把体素预算浪费在空地上。
    这里只做**统计**（不生成任何东西），返回的 lo/hi 供 `_world_layout` 收紧
    --filter-box，并把数字回报给界面/日志（"主区域 76×110m，原 bbox 200×232m"）。
    xz：可迭代的 (x, z) 元组（世界系）。失败返回 None。
    """
    import math as _math
    try:
        cells: dict = {}
        for x, z in xz:
            c = (int(_math.floor(float(x) / cell)), int(_math.floor(float(z) / cell)))
            cells[c] = cells.get(c, 0) + 1
        while len(cells) > max_cells:
            cell *= 2.0
            _c2: dict = {}
            for (ix, iz), n in cells.items():
                _c2[(ix // 2, iz // 2)] = _c2.get((ix // 2, iz // 2), 0) + n
            cells = _c2
        if not cells:
            return None
        seen: set = set()
        best: list = []
        for c0 in cells:
            if c0 in seen:
                continue
            stack = [c0]
            seen.add(c0)
            comp = []
            while stack:
                c = stack.pop()
                comp.append(c)
                for dx in (-1, 0, 1):
                    for dz in (-1, 0, 1):
                        if dx == 0 and dz == 0:
                            continue
                        nb = (c[0] + dx, c[1] + dz)
                        if nb in cells and nb not in seen:
                            seen.add(nb)
                            stack.append(nb)
            if len(comp) > len(best):
                best = comp
        if not best:
            return None
        _xs = [c[0] for c in best]
        _zs = [c[1] for c in best]
        lo = [round(min(_xs) * cell, 3), round(min(_zs) * cell, 3)]
        hi = [round((max(_xs) + 1) * cell, 3), round((max(_zs) + 1) * cell, 3)]
        _all_x = [c[0] for c in cells]
        _all_z = [c[1] for c in cells]
        all_lo = [min(_all_x) * cell, min(_all_z) * cell]
        all_hi = [(max(_all_x) + 1) * cell, (max(_all_z) + 1) * cell]
        _ext = [max(1e-3, hi[0] - lo[0]), max(1e-3, hi[1] - lo[1])]
        _aext = [max(1e-3, all_hi[0] - all_lo[0]), max(1e-3, all_hi[1] - all_lo[1])]
        return {
            "lo": lo, "hi": hi,
            "center": [round((lo[0] + hi[0]) / 2, 3), round((lo[1] + hi[1]) / 2, 3)],
            "extent": [round(_ext[0], 2), round(_ext[1], 2)],
            "all_extent": [round(_aext[0], 2), round(_aext[1], 2)],
            "cells": len(best), "clusters": 0,
            "area_m2": round(_ext[0] * _ext[1], 1),
            "area_ratio": round((_ext[0] * _ext[1]) / max(1e-3, _aext[0] * _aext[1]), 3),
            "cell": round(cell, 2),
        }
    except Exception:  # noqa: BLE001
        return None


def _grid_core_region(g: "_VoxelGrid", floor_y: float, walk_h: float = 4.0) -> Optional[dict]:
    """从**现网格**统计主区域（不读源，房间重建用）。

    为什么需要：批量兜底/切换方案时，现网格可能是上一版 carve 产物，footprint 被离群点撑大；
    room 若照抄这个 footprint，会铺出一间空荡的大房子。这里按「人体净空带内是否有实心体素」
    采样出真正有结构的 XZ 区域，再复用 core_region_xz 的连通簇；同时把 all_extent 换成
    网格整幅，area_ratio 才能反映"主区域只占整包一小块"。
    """
    try:
        import math as _math
        res = float(g.res)
        nx, ny, nz = int(g.num[0]), int(g.num[1]), int(g.num[2])
        if nx <= 0 or nz <= 0 or res <= 0:
            return None
        st = max(1, int(round(1.0 / res)))          # 水平约 1m 采样
        iy0 = max(0, int(_math.floor((float(floor_y) + 0.3 - float(g.min[1])) / res)))
        iy1 = min(ny - 1, int(_math.floor((float(floor_y) + max(1.7, min(float(walk_h), 3.0))
                                           - float(g.min[1])) / res)))
        if iy1 < iy0:
            return None
        step_y = max(1, (iy1 - iy0) // 4 or 1)
        iys = list(range(iy0, iy1 + 1, step_y))
        pts = []
        for ix in range(0, nx, st):
            x = float(g.min[0]) + (ix + 0.5) * res
            for iz in range(0, nz, st):
                for iy in iys:
                    if g.solid_ix(ix, iy, iz):
                        pts.append((x, float(g.min[2]) + (iz + 0.5) * res))
                        break
        core = core_region_xz(pts, cell=1.0)
        if not core:
            return None
        gx0, gz0 = float(g.min[0]), float(g.min[2])
        gx1, gz1 = gx0 + nx * res, gz0 + nz * res
        # 1m 格取整会略微越界（79 vs 78.4）⇒ 夹回网格范围，比例不超过 100%
        lo = [round(max(gx0, core["lo"][0]), 3), round(max(gz0, core["lo"][1]), 3)]
        hi = [round(min(gx1, core["hi"][0]), 3), round(min(gz1, core["hi"][1]), 3)]
        ext = [round(max(1e-3, hi[0] - lo[0]), 2), round(max(1e-3, hi[1] - lo[1]), 2)]
        core.update({
            "lo": lo, "hi": hi, "extent": ext,
            "center": [round((lo[0] + hi[0]) / 2, 3), round((lo[1] + hi[1]) / 2, 3)],
            "area_m2": round(ext[0] * ext[1], 1),
            "all_extent": [round(nx * res, 2), round(nz * res, 2)],
            "area_ratio": round(min(1.0, (ext[0] * ext[1])
                                    / max(1e-3, (nx * res) * (nz * res))), 3),
            "source": "grid",
        })
        return core
    except Exception:  # noqa: BLE001
        return None


def _filter_box_world(b_lo: Optional[list], b_hi: Optional[list], seed, opts: dict,
                      core: Optional[dict] = None) -> dict:
    """世界系包围盒 + 可走层裁剪 + 水平收紧 → --filter-box 参数（单一真源）。

    ★ 2026-11-20：此前 `_collision_task` 在采样后又按整包 bbox 重算了一次
      `_extra_box`，把 `_world_layout` 里的可走层/裁剪整套覆盖掉 ⇒ 竖直裁剪实际没生效。
      现在两条路径都走这里，保证「界面参数 = 实际下发的盒」。
    clip_mode：auto（默认，用 core_region_xz 的主区域）/ manual（seed ± clip_half）/ off。
    返回 {box:[x0,y0,z0,x1,y1,z1]|None, clip:{mode, applied, core}}
    """
    if not opts.get("filter_box", True) or b_lo is None or b_hi is None:
        return {"box": None, "clip": {"mode": str(opts.get("clip_mode") or "auto"), "applied": False}}
    try:
        _mg = float(opts.get("filter_box_margin") or 1.0)
        _ext = [abs(float(b_hi[i]) - float(b_lo[i])) for i in range(3)]
        _pad = [max(_mg, 0.15 * e) for e in _ext]
        _lo3 = [float(b_lo[i]) - _pad[i] for i in range(3)]
        _hi3 = [float(b_hi[i]) + _pad[i] for i in range(3)]
        _wh = float(opts.get("walk_height") or 4.0)
        _g = float(seed[1]) if seed else (_lo3[1] + _hi3[1]) / 2.0
        _lo3[1] = max(_lo3[1], _g - 1.2)
        _hi3[1] = min(_hi3[1], _g + _wh)
        _mode = str(opts.get("clip_mode") or "auto").lower()
        _ch = float(opts.get("clip_half") or 0.0)
        _applied = False
        if _mode == "manual" and _ch > 0 and seed:
            _lo3[0] = max(_lo3[0], float(seed[0]) - _ch)
            _hi3[0] = min(_hi3[0], float(seed[0]) + _ch)
            _lo3[2] = max(_lo3[2], float(seed[2]) - _ch)
            _hi3[2] = min(_hi3[2], float(seed[2]) + _ch)
            _applied = True
        elif _mode == "auto" and isinstance(core, dict):
            # 只有「主区域确实明显小于整包」才裁：避免把小房间/稀疏场景误切
            _ratio = float(core.get("area_ratio") or 1.0)
            _ex, _ez = (core.get("extent") or [0, 0])[:2]
            _ax, _az = (core.get("all_extent") or [0, 0])[:2]
            _small = (_ex <= 0.85 * max(1e-3, _ax)) or (_ez <= 0.85 * max(1e-3, _az))
            # 主区域至少占整包 8% 且面积 ≥1000m² 才算"可信主区域"（防止在巨型噪声场里裁到一个小角落）
            if _ratio >= 0.08 and float(core.get("area_m2") or 0) >= 1000 and _small:
                _cp = max(1.5, 0.06 * max(_ex, _ez))
                _lo3[0] = max(_lo3[0], float(core["lo"][0]) - _cp)
                _hi3[0] = min(_hi3[0], float(core["hi"][0]) + _cp)
                _lo3[2] = max(_lo3[2], float(core["lo"][1]) - _cp)
                _hi3[2] = min(_hi3[2], float(core["hi"][1]) + _cp)
                _applied = True
        clip = {"mode": _mode, "applied": _applied,
                "core": ({k: core[k] for k in ("lo", "hi", "extent", "all_extent", "area_m2",
                                               "area_ratio", "cell") if k in core}
                         if isinstance(core, dict) else None)}
        if all(_hi3[i] > _lo3[i] for i in range(3)):
            box = [round(_lo3[i], 3) for i in range(3)] + [round(_hi3[i], 3) for i in range(3)]
            return {"box": box, "clip": clip}
        return {"box": None, "clip": clip}
    except Exception:  # noqa: BLE001
        return {"box": None, "clip": {"mode": str(opts.get("clip_mode") or "auto"), "applied": False}}


def _world_layout(b_raw_lo: Optional[list], b_raw_hi: Optional[list],
                  probe_seed, opts: dict, tf: dict) -> dict:
    """按 tf 把「文件系包围盒 + 探针 seed」搬到世界系并生成 --filter-box。

    ★ 每次 tf 变化都必须重算：CLI 的 --filter-box / --seed-pos 在网格系（=世界系）里解释，
      tf 一换（自动正立纠正）旧盒/旧 seed 就整体错位 ⇒ seed_outside、裁错边。
    """
    b_lo, b_hi = _aabb_to_world(b_raw_lo, b_raw_hi, tf)
    seed = None
    if isinstance(probe_seed, (list, tuple)) and len(probe_seed) == 3:
        try:
            seed = list(_to_world([(float(probe_seed[0]), float(probe_seed[1]),
                                    float(probe_seed[2]))], tf)[0])
        except (TypeError, ValueError):
            seed = None
    if not seed and b_lo is not None:
        seed = [round((float(b_lo[0]) + float(b_hi[0])) / 2, 3),
                round(float(b_lo[1]) + SEED_GROUND_OFFSET, 3),
                round((float(b_lo[2]) + float(b_hi[2])) / 2, 3)]
    seed = seed or [0, SEED_GROUND_OFFSET, 0]
    # ★★ 2026-11-20（用户实锤：室内 46m 高线缆把碰撞体撑到 0.39m，核显降不到 0.3m）：
    #   竖直只保留「地面上下可走层」，水平按 clip_mode 收紧 —— 盒逻辑统一在 _filter_box_world。
    _fb = _filter_box_world(b_lo, b_hi, seed, opts)
    fbox = ["--filter-box", ",".join(str(v) for v in _fb["box"])] if _fb["box"] else []
    return {"b_lo": b_lo, "b_hi": b_hi, "seed": seed,
            "seed_str": ",".join(str(v) for v in seed), "filter_box": fbox,
            "clip": _fb["clip"]}


def detect_up_axis(pts: Optional[list], cell: float = 1.0, max_pts: int = 60_000) -> Optional[dict]:
    """按"地面最平的那根轴就是竖直轴"判场景朝向（纯 python，20 万点约 0.2s）。

    做法：对每个候选轴 A，把另外两轴切成 cell 米见方的柱，取每柱在 A 上的最低点，
    量这批"柱底"的 IQR——真正的竖直轴 ⇒ 所有柱底几乎同高（IQR 小）；侧躺/倒立的场景
    在别的轴上才平。实测：刘祠堂背（源 Z-up）Z=3.0 ≪ X=12.3 / Y=73.6；
    正立的 2026年丽水世界摄影 Y=5.1 为三者最小。
    返回 {"best": 轴号, "iqr": [x,y,z], "tilt_ok": 竖直轴是否就是 Y}；点数不足返回 None。
    """
    if not pts or len(pts) < 300:
        return None
    step = max(1, len(pts) // max_pts)
    sample = pts[::step]
    iqrs: list = []
    for axis in range(3):
        u, v = [i for i in range(3) if i != axis]
        cols: dict = {}
        for p in sample:
            key = (int(p[u] // cell), int(p[v] // cell))
            cur = cols.get(key)
            val = p[axis]
            if cur is None or val < cur:
                cols[key] = val
        if len(cols) < 30:
            return None
        bottoms = sorted(cols.values())
        n = len(bottoms)
        q1 = bottoms[int(0.25 * (n - 1))]
        q3 = bottoms[int(0.75 * (n - 1))]
        iqrs.append(round(q3 - q1, 3))
    best = min(range(3), key=lambda i: iqrs[i])
    return {"best": best, "iqr": iqrs, "tilt_ok": best == 1 or iqrs[1] <= 1.5 * min(iqrs)}


def _seed_candidates(b_lo: Optional[list], b_hi: Optional[list], pts: Optional[list]) -> list:
    """生成候选 seed（官方要求：必须落在"人站得住"的位置）。

    ★ 2026-10-30 真机教训：必须**先用模型包围盒把点云过滤一遍**再用密度——
      丽水莲都的 200k 源里 96.5% 的点在包围盒之外（远尾噪声），直接用密度会选到 y=-159
      的噪声柱上，CLI 报 "seed outside grid"、carve 什么都不挖。
    顺序：① 盒内点云最密柱中心（≈地面/房间中心）；② bbox 中心 + 1.0m；③ +0.5m；④ +1.5m。
    """
    cands: list = []
    try:
        if pts and b_lo is not None and b_hi is not None:
            inside = [p for p in pts
                      if b_lo[0] <= p[0] <= b_hi[0] and b_lo[1] - 2 <= p[1] <= b_hi[1]
                      and b_lo[2] <= p[2] <= b_hi[2]]
            if inside:
                cell = 1.0
                buckets: dict = {}
                for x, y, z in inside:
                    key = (int(x // cell), int(z // cell))
                    b = buckets.get(key)
                    if b is None:
                        buckets[key] = [1, y, y, x, x, z, z]
                    else:
                        b[0] += 1
                        b[1] = min(b[1], y); b[2] = max(b[2], y)
                        b[3] = min(b[3], x); b[4] = max(b[4], x)
                        b[5] = min(b[5], z); b[6] = max(b[6], z)
                for b in sorted(buckets.values(), key=lambda v: -v[0])[:2]:
                    cands.append([round((b[3] + b[4]) / 2, 3),
                                  round(float(b[1]) + SEED_GROUND_OFFSET, 3),
                                  round((b[5] + b[6]) / 2, 3)])
    except Exception:  # noqa: BLE001
        pass
    try:
        if b_lo is not None and b_hi is not None:
            cx = round((float(b_lo[0]) + float(b_hi[0])) / 2, 3)
            cz = round((float(b_lo[2]) + float(b_hi[2])) / 2, 3)
            gy = float(b_lo[1])
            for dy in (SEED_GROUND_OFFSET, 0.5, 1.5):
                cands.append([cx, round(gy + dy, 3), cz])
    except Exception:  # noqa: BLE001
        pass
    uniq, seen = [], set()
    for c in cands:
        key = tuple(round(float(v), 2) for v in c)
        if key in seen:
            continue
        seen.add(key)
        uniq.append(c)
    return uniq[:5] or [[0, SEED_GROUND_OFFSET, 0]]


def _gpu_hint(err: str) -> str:
    low = (err or "").lower()
    if any(k in low for k in ("gpu", "adapter", "device", "webgpu", "dawn")):
        return "（疑似 GPU/WebGPU 不可用或驱动挂起：splat-transform 体素化依赖 GPU，可稍后重试或检查显卡驱动）"
    return ""


# ==================== 生成参数（P1：可调，且有硬边界） ====================
# 默认值 == splat-transform 官方默认，与运行时胶囊（1.5m/0.2m）配套
DEFAULT_OPTS = {
    "voxel_size": float(VOXEL_SIZE),      # 0.01~0.5 m：越小越精细、文件越大、越慢（界面可自由设置）
    "voxel_opacity": float(VOXEL_OPACITY),  # 0.01~0.99：判实心的最低不透明度
    # ★ 2026-10-30：默认值对齐运行时胶囊（1.5 高 + 0.2 悬空 = 1.7），避免"默认 1.6 却被夹到 1.7"
    #   导致前后端口径不一致（实测日志里 carve 一直显示 1.7，界面却写 1.6）。
    "carve_h": 1.7,                       # 1.7~6.0 m：必须 ≥ 运行时胶囊 1.5+悬空 0.2
    "carve_r": 0.2,                       # 0.2~3.0 m：必须 ≥ 运行时半径 0.2
    "fill_size": float(FILL_SIZE),        # 0.2~20 m：补全膨胀距离
    "fill_mode": "auto",                  # auto（三跳）/ room（只补外墙）/ outdoor（只补地面）/ none（不补）
    # ★ 2026-10-30 对齐官方 Studio 的 Scene type：auto=自动判定；indoor/outdoor/object 强制指定
    #   （决定补全阶梯的起点：indoor→external-fill、outdoor→floor-fill、object→不补全）
    "scene_type": "auto",
    # ★ 速度/资源相关（全部可在界面调，不写死）：
    "auto_voxel": True,                   # 超大场景按体素预算自动放宽体素边长
    # ★ 2026-10-30：默认预算与「行走自检上限」对齐（WALK_LIMITS.max_voxels=2400 万），
    #   否则自动放宽后的结果永远踩到自检红线（实测丽水莲都 213×108m 场景：
    #   预算 1200 万 → 体素 0.34m（>0.30 超标）；预算 2400 万 → 0.27m（合规））。
    "max_voxels": 24_000_000,
    "decimate_target": 0,                 # 0 = 用默认 DECIMATE_TARGET(20 万点)；>0 覆盖
    # ★ 2026-10-30 P0：离群点裁剪（CLI `--filter-box`）——解决"碰撞体被天空噪点撑到 300m 高、
    #   91 亿格、引擎找不到立足点 ⇒ 行走不可用"。按模型自身包围盒 + 边距裁剪，默认开启。
    "filter_box": True,
    "filter_box_margin": 1.0,             # 边距（米）；实际生效 = max(该值, 包围盒边长 15%)
    "filter_cluster": True,               # ★ 官方第一步：用 seed 选连通簇，去掉远离主体的 floaters
    # ★ 2026-11-20 可走层/主区域收紧（默认 auto：只有主区域明显小于整包时才裁）
    "walk_height": 4.0,
    "clip_mode": "auto",                  # auto=主区域 / manual=手填半宽 / off=整包
    "clip_half": 0.0,
}
# 运行时胶囊下限（walk-controller.ts）：carve 小于它 ⇒ 出生点找不到、贴墙就卡
_CARVE_MIN_H, _CARVE_MIN_R = 1.5 + 0.2, 0.2


def sanitize_opts(opts: Optional[dict]) -> dict:
    """参数白名单 + 安全边界（**不再偷偷夹到很窄的区间**，边界只保护"跑不坏"的最低要求）。

    ★ 2026-10-30 用户口径：参数要在界面里自由设置，不要硬编码。
      因此这里只保留两类边界：
        ① 运行时可走路的下限（胶囊必须 ≥ 1.5+0.2 高、≥0.2 半径）——低于它必然卡住，必须挡；
        ② 防爆边界（体素边长 ≥0.01、补全距离 ≤20m）——再极端也还能跑完，不会把机器打挂。
      其余全部按用户填的原样下发，并在 metadata.opts 里记录**实际生效值**便于复盘。
    """
    o = dict(DEFAULT_OPTS)
    src = opts if isinstance(opts, dict) else {}

    def _num(key, lo, hi):
        try:
            v = float(src[key])
        except (KeyError, TypeError, ValueError):
            return
        if v != v:  # NaN
            return
        o[key] = round(min(max(v, lo), hi), 4)

    _num("voxel_size", 0.01, 0.5)          # 1cm~50cm：自由设置（0.01 很慢但可用）
    _num("voxel_opacity", 0.01, 0.99)      # 判实心阈值：越低越"实"、越容易堵路
    _num("carve_h", max(_CARVE_MIN_H, 1.7), 6.0)   # 下限=运行时胶囊 1.7，上限 6m
    _num("carve_r", max(_CARVE_MIN_R, 0.2), 3.0)   # 下限=运行时半径 0.2，上限 3m
    _num("fill_size", 0.2, 20.0)           # 补全膨胀距离：0.2m~20m
    _num("max_voxels", 1_000_000, 120_000_000)     # 体素预算（自动放宽体素边长的依据）
    _num("decimate_target", 0, 8_000_000)  # 0 = 用默认（DECIMATE_TARGET）；>0 按用户指定
    _num("filter_box_margin", 0.0, 20.0)   # 离群点裁剪的额外边距（米）
    _num("walk_height", 1.7, 8.0)          # ★ 2026-11-20 可走层高度：竖直只保留地面以上这么多
    _num("clip_half", 0.0, 500.0)          # ★ 2026-11-20 水平收紧半宽（0=不裁）
    _cm = str(src.get("clip_mode") or "auto").lower()
    o["clip_mode"] = _cm if _cm in ("auto", "manual", "off") else "auto"
    for bkey in ("auto_voxel", "filter_box", "filter_cluster"):
        if bkey in src:
            o[bkey] = bool(src[bkey])
    mode = str(src.get("fill_mode") or "auto").lower()
    if mode in ("auto", "room", "outdoor", "none"):
        o["fill_mode"] = mode
    st = str(src.get("scene_type") or "auto").lower()
    if st in ("auto", "indoor", "outdoor", "object"):
        o["scene_type"] = st
    # ★ 2026-11-04 合成房间（碰撞专用稳定兜底）：显式开启才走「地板+四周墙」空心壳，
    #   与常规 carve 完全互斥（默认关，避免误伤有真实几何的室内模型）。
    o["room_mode"] = bool(src.get("room_mode"))
    # ★ 混合模式：真实几何粗体素 + 合成地板（保留展品/墙碰撞，地面连续）；与 carve / room 互斥。
    o["hybrid_mode"] = bool(src.get("hybrid_mode"))
    # ★★ 2026-11-20（用户口径「不一定非得真实墙体，默认可以不是真实墙体，GPU 要求低优先」）：
    #   wall_mode=simple ⇒ 轻量方案（合成房间，空壳+地板，GPU 最省；展品不挡路）
    #   wall_mode=real   ⇒ 真实几何（carve/hybrid，贴合墙体但 GPU 重）
    #   户外/不填充场景不套合成房间（房间壳对开放地形是错的）。
    _wall = str(src.get("wall_mode") or "").lower()
    if _wall in ("simple", "real"):
        o["wall_mode"] = _wall
        if _wall == "simple" and o["fill_mode"] not in ("outdoor", "none"):
            o["room_mode"] = True
            o["hybrid_mode"] = False
        elif _wall == "real":
            o["room_mode"] = False
    _num("room_wall_h", 1.5, 8.0)          # 房间墙高（米），默认 3.0
    # ★ 2026-11-20：历史 room 产物只落库了 `wall_h`（不是 room_wall_h）⇒ 无参重建会把
    #   用户调的墙高丢回 3.0。这里做一次兼容读取。
    if "room_wall_h" not in src and "wall_h" in src:
        try:
            _wh_old = float(src["wall_h"])
            if _wh_old == _wh_old:
                o["room_wall_h"] = round(min(max(_wh_old, 1.5), 8.0), 4)
        except (TypeError, ValueError):
            pass
    # ★ 自动兜底（默认开）：常规 carve 若判不过几何门（"能站但不在室内地面/走不通"），
    #   自动改用「合成房间」保证产出可走进的碰撞体（.colbak 保留旧产物，可手动重建精确版）。
    if "auto_room_fallback" in src:
        o["auto_room_fallback"] = bool(src["auto_room_fallback"])
    else:
        o.setdefault("auto_room_fallback", True)
    if "ground_y" in src:
        try:
            _gy = float(src["ground_y"])
            if _gy == _gy:                 # 允许负值（模型跨 y<0 时用户手填真实地面）
                o["ground_y"] = round(_gy, 3)
        except (TypeError, ValueError):
            pass
    return o


_WEAK_GPU_CACHE: Optional[bool] = None


def gpu_is_weak() -> bool:
    """是否弱 GPU（Intel 核显/软件渲染）。

    为什么需要：`.voxel.json` 是**官方 GPU-only 特性**（`splat-transform --help`：
    "GPU (used by ... GPU voxelization: --filter-cluster, --filter-floaters, .voxel.json output)"，
    且 `-g cpu` 明确"incompatible with GPU-only features"）⇒ 体素化没有 CPU 兜底，
    单次 GPU 负载一旦超过 TDR(20s) 就必然失败。实测冰河期 30M 点：0.15m → 2344 万体素，
    跑 149.5s 后 DXGI_ERROR_DEVICE_HUNG 被看门狗终止。
    ⇒ 弱 GPU 上把"体素预算"压到 800 万（同一场景放宽到约 0.22m，仍在行走自检 0.30m 门槛内）。
    覆盖开关：COLLISION_GPU_WEAK=1/0。
    """
    global _WEAK_GPU_CACHE
    env = str(os.environ.get("COLLISION_GPU_WEAK", "")).strip()
    if env in ("0", "1"):
        return env == "1"
    if _WEAK_GPU_CACHE is not None:
        return _WEAK_GPU_CACHE
    weak = False
    try:
        if os.name == "nt":
            import subprocess as _sp
            r = _sp.run(["powershell", "-NoProfile", "-Command",
                         "(Get-CimInstance Win32_VideoController).Name -join ';'"],
                        capture_output=True, text=True, timeout=15)
            n = (r.stdout or "").lower()
            weak = bool(n.strip()) and any(k in n for k in
                                           ("intel", "iris", "uhd", "hd graphics",
                                            "llvmpipe", "swiftshader", "basic display"))
    except Exception:  # noqa: BLE001
        weak = False
    _WEAK_GPU_CACHE = weak
    try:
        logger.info(f"[collision] GPU 分级：{'弱(核显/软件渲染)' if weak else '独显/未知'}")
    except Exception:  # noqa: BLE001
        pass
    return weak


def apply_auto_voxel(opts: dict, size: Optional[list],
                     hard_cap: int = 120_000_000) -> tuple:
    """按包围盒 + 体素预算自动放宽体素边长（可关；用户显式设的值只会被"变大"不会变小）。

    Why：大场景用 0.05 会产生上亿体素，体素化/雕刻阶段直接把机器拖死；
      一般 1200~2400 万体素已足够表达 5cm~10cm 级碰撞细节。
    ★ 2026-10-30 补充：即使用户关掉"自动放宽"，也保留一条**安全上限保护**——
      预估体素超过 hard_cap（默认 1.2 亿）时仍强制放宽并说明原因，
      否则会产出像丽水莲都那样 91.6 亿体素 / 17MB / 完全无法操控的产物。
    返回 (opts_effective, note)：
      · opts_effective["voxel_size"] 是最终实际下发值；
      · note 是给状态/日志的一行说明（None = 无需调整）。
    """
    o = dict(opts)
    if not size or len(size) < 3:
        return o, None
    try:
        vs = float(o.get("voxel_size") or VOXEL_SIZE)
        dims = [max(1.0, float(s)) / vs for s in size[:3]]
        total = dims[0] * dims[1] * dims[2]
        auto_on = bool(o.get("auto_voxel", True))
        o["_voxel_budget_src_total"] = int(total)
        budget = float(o.get("max_voxels") or 24_000_000) if auto_on else float(hard_cap)
        # ★ 2026-11-04：弱 GPU 单次体素化扛不住大网格（GPU-only、无 CPU 兜底，见 gpu_is_weak）
        _weak = gpu_is_weak()
        if _weak:
            hard_cap = min(hard_cap, 8_000_000)
            if not auto_on:
                budget = min(budget, 8_000_000.0)
        o["_voxel_budget"] = int(budget)      # 放宽前的预算（下面可能按面积放大后再覆盖）
        # ★ 2026-10-31 预算随占地面积自动放大（封顶 9600 万）：24M 是按「客厅级」场景定的，
        #   直接套到 4 万 m² 的街区会放宽到 0.25m+、胶囊被抬到 0.7m+，走起来像巨人。
        #   按「面积每 4000 m² 给 2400 万」线性放大，小场景口径完全不变（丽水 4014 m² → 24.1M）。
        if auto_on:
            _area = max(1.0, float(size[0]) * float(size[2]))
            if _area > 4000.0:
                budget = min(96_000_000.0, budget * _area / 4000.0)
            if _weak:
                budget = min(budget, 8_000_000.0)   # 弱 GPU 硬上限（见 gpu_is_weak）
        o["_voxel_budget"] = int(budget)
        if total <= budget:
            return o, None
        import math
        scale = (total / budget) ** (1.0 / 3.0)
        new_vs = min(0.5, max(vs, math.ceil(vs * scale * 100) / 100))
        if new_vs <= vs:
            return o, None
        o["voxel_size"] = round(new_vs, 4)
        _why = ("" if auto_on else "（安全上限保护：自动放宽已关闭，但预估体素数过大）")
        note = (f"体素边长自动放宽 {vs}→{o['voxel_size']}m{_why}"
                f"（包围盒 {size[0]:.1f}×{size[1]:.1f}×{size[2]:.1f}m，"
                f"原体素数约 {int(total):,} > 预算 {int(budget):,}）")
        return o, note
    except Exception:  # noqa: BLE001 —— 任何计算异常都退回用户设置，不影响生成
        return o, None


def _pick_coarse_for_collision(src: Optional[Path], size, voxel: float,
                               target_pts: int) -> Optional[Path]:
    """快路径：直接拿 LOD 的**粗档 PLY** 体素化，跳过 10 分钟级的全量抽稀。

    为什么可以：`_coarse_*.ply` 是 LOD 建造时按同一批点抽稀出来的，点集是原模型的子集；
    碰撞体只用到 0.2m 级几何，只要**点间距 ≤ 体素边长/2**（每体素边至少 2 个点）就够表达面。
    例：冰河期 _coarse_2.ply = 1.5M 点 / 43.7×43.9m ⇒ 间距 3.6cm ≪ 0.22m/2=11cm。

    选中条件（全部满足）：
      ① 存在 `_lod_tmp/_coarse_*.ply`（即 LOD 已建过，中间件还在）；
      ② 点数 ≥ 本次降采样目标（否则比"降采样到 X 点"还稀，没意义）；
      ③ 点间距 sqrt(面积/点数) ≤ voxel/2。
    由**粗到细**试，命中即用（最粗=最快）；验收门不过时，调用方的多轮逻辑会自动回退全量源。
    `COLLISION_FAST_COARSE=0` 可整体关闭。
    """
    try:
        if not src or str(os.environ.get("COLLISION_FAST_COARSE", "1")).strip() == "0":
            return None
        if not size or len(size) < 3:
            return None
        d = src.parent if src.parent.name == "_lod_tmp" else (src.parent / "_lod_tmp")
        if not d.is_dir():
            return None
        cands = sorted(d.glob("_coarse_*.ply"), key=lambda q: q.stat().st_size)
        if not cands:
            return None
        area = max(1.0, float(size[0]) * float(size[2]))
        need_spacing = max(0.01, float(voxel) / 2.0)
        for q in cands:
            n = _estimate_splats(q)
            if not n or n < max(1, int(target_pts)):
                continue
            if (area / n) ** 0.5 <= need_spacing:
                return q
        return None
    except Exception:  # noqa: BLE001 —— 快路径失败一律回退（不影响原流程）
        return None


def _fill_plan(opts: dict, suggest: Optional[str] = None) -> tuple:
    """按 fill_mode 生成「跳数计划」；auto = 三跳兜底（默认）。

    ★ 2026-10-30：auto 模式按探针建议（probe.suggest_fill）调整尝试顺序 ——
      户外/地形先试 floor-fill、室内先试 external-fill，**少跑一跳就少一次全量 GPU 体素化**，
      直接对应「批量处理不影响电脑性能」。
    """
    fill = str(opts.get("fill_size") or FILL_SIZE)
    mode = opts.get("fill_mode") or "auto"
    if mode == "room":
        return (("room", ("--voxel-external-fill", fill)),)
    if mode == "outdoor":
        return (("outdoor", ("--voxel-floor-fill", fill)),)
    if mode == "none":
        return (("carve", ()),)
    room = ("room", ("--voxel-external-fill", fill))
    outdoor = ("outdoor", ("--voxel-floor-fill", fill))
    ordered = (outdoor, room) if suggest == "outdoor" else (room, outdoor)
    return (("carve", ()), *ordered)


def _norm_workdir(task_id: str, home: Path) -> Optional[Path]:
    """归一化临时目录（只在首轮失败后才会真的往里写几百 MB 的临时 PLY）。

    候选顺序（2026-10-30 定稿：产物必须落在模型目录，因此临时区优先放系统临时区）：
      ① 系统临时区 collision_norm/<task_id>（默认，跑完即删）；
      ② 兜底：模型目录下 .norm_<task_id>（目录名带 task 后缀，用完连目录一起删）。
    ★ 2026-10-29 审计：硬编码 OUTPUT_DIR 在只读/权限受限环境下会让归一化兜底整体失效
      （实测 WinError 5），必须逐级降级，否则「源格式读不动」的模型永远救不回来。
    """
    candidate: list[Path] = []
    try:
        candidate.append(Path(tempfile.gettempdir()) / "collision_norm" / task_id)
    except Exception:  # noqa: BLE001
        pass
    # 兜底：模型目录下用带 task 后缀的临时目录（用完即删，不会长期留目录）
    candidate.append(home / f".norm_{task_id}")
    for c in candidate:
        try:
            c.mkdir(parents=True, exist_ok=True)
            probe = c / ".w"
            probe.write_bytes(b"x")
            probe.unlink()
            return c
        except OSError:
            continue
    return None


def _stream_decimate_ply(src: Path, out: Path, target: int) -> Optional[Path]:
    """超大整场 PLY（如 `_lod_tmp/*_morton.ply`，实测 7.08GB / 3000 万点）流式抽稀。

    ★ 为什么需要（2026-11-05，冰河期实锤）：`_normalize_to_ply` 走 CLI 整读，GB 级 PLY 会
      把内存/时间打爆；此前 `_pick_source` 因此加了"仅 ≤2GB 才用 morton"的护栏，结果超大
      morton 被跳过，hybrid 退而用 **LOD 分块** `_coarse_2.ply` —— 分块的 splat 尺寸被放得
      极大，体素域被撑到 26.4×6.4×38.4m，而真实密集内容只有 5.8×3.6×25.1m，于是产物同时
      出现"隐形墙（+z 少 8m）/ 空气地板（76.9% 在厅外）/ 走远端掉出世界"。
      流式抽稀让"整场同口径源"重新可用：既不整读内存，也不降级到分块。
    ★ 步长用质数：Morton 序是位交错的，2^k 步长会落在子格上（实测系统性漏掉离群区，
      占地估计偏小 4 倍），质数步长打破混叠。
    返回 None 表示不可用（非 binary_little_endian / 缺 xyz / 读失败），调用方回退 CLI 路径。
    """
    import numpy as np

    try:
        with open(src, "rb") as f:
            hdr = b""
            while not hdr.endswith(b"end_header\n"):
                line = f.readline()
                if not line:
                    return None
                hdr += line
                if len(hdr) > 1_000_000:
                    return None
            txt = hdr.decode("ascii", "replace").splitlines()
            if len(txt) < 2 or txt[0].strip() != "ply" or "binary_little_endian" not in txt[1]:
                return None
            nv = 0
            props: list = []
            for ln in txt[1:]:
                if ln.startswith("element vertex"):
                    nv = int(ln.split()[-1])
                elif ln.startswith("property"):
                    p = ln.split()[1:]
                    if len(p) == 2 and p[0] == "float":
                        props.append(p[1])
                elif ln == "end_header":
                    break
            if nv <= 0 or "x" not in props or "y" not in props or "z" not in props:
                return None
            rec = 4 * len(props)
            off = {nm: 4 * i for i, nm in enumerate(props)}
            base = len(hdr)

            stride = max(1, nv // max(1, target))
            if stride % 2 == 0:
                stride += 1                      # 避开 2 的因子，减少 Morton 子格混叠
            keep_idx = range(0, nv, stride)
            buf = np.empty((len(keep_idx), len(props)), dtype="<f4")
            w = 0
            # 逐记录 seek 读取：实测 7.08GB 文件上 2 万次随机读仅 ~1s，20 万次约 10~20s，
            # 远好过自己分块（分块边界一旦算错就会静默产出天文数字坐标 —— 已踩过）。
            for k in keep_idx:
                f.seek(base + k * rec)
                rb = f.read(rec)
                if len(rb) < rec:
                    break
                buf[w] = np.frombuffer(rb, dtype="<f4")
                w += 1
            if w == 0:
                return None
            buf = buf[:w]
            # ★ 自证闸门：坐标必须有限且在合理量级（>1e5 一律视为读错位）。
            #   流式读取一旦错位就会静默产出 1e31 这类天文数字，下游 percentile/占地/体素
            #   全被带偏却不报错 —— 这类"静默错"必须在这里拦住，而不是留给验收门猜。
            _cix = [i for i, nm in enumerate(props) if nm in ("x", "y", "z")]
            _v = buf[:, _cix]
            if not np.isfinite(_v).all() or float(np.abs(_v).max()) > 1e5:
                logger.warning(f"[collision] 流式抽稀坐标异常（疑似读取错位）"
                               f"max|xyz|={float(np.nanmax(np.abs(_v))):.3g} ⇒ 放弃，回退 CLI")
                return None
            head = [f"ply", "format binary_little_endian 1.0",
                    f"element vertex {w}"] + [f"property float {nm}" for nm in props] + ["end_header", ""]
            out.parent.mkdir(parents=True, exist_ok=True)
            with open(out, "wb") as g:
                g.write("\n".join(head).encode("ascii"))
                g.write(buf.tobytes())
            logger.info(f"[collision] 整场 PLY 流式抽稀 {src.name}: {nv} → {w} 点"
                        f"（步长 {stride}，质数避免 Morton 子格混稀）")
            return out if out.is_file() else None
    except Exception as e:  # noqa: BLE001 —— 流式不可用就回退 CLI，不影响主流程
        logger.warning(f"[collision] 流式抽稀失败（回退 CLI 解码）: {str(e)[:120]}")
        return None


def _dec_cache_path(src: Path, decimate: Optional[int]) -> Optional[Path]:
    """预处理缓存文件路径（唯一真源：`_normalize_to_ply` 写入、便宜判据读取都用它）。

    键 = 源绝对路径 + 大小 + mtime + 目标点数 ⇒ 源一变自动失效；只算路径，**不创建目录、不碰缓存内容**。
    任何异常返回 None（调用方按"缓存不可用"处理，绝不影响主流程）。
    """
    try:
        import hashlib as _hl
        _st = src.stat()
        _key = f"{src.resolve()}|{_st.st_size}|{int(_st.st_mtime)}|{decimate or 0}"
        _h = _hl.md5(_key.encode('utf-8')).hexdigest()[:16]
        return Path(tempfile.gettempdir()) / "collision_dec" / f"{_h}.ply"
    except Exception:  # noqa: BLE001
        return None


async def _normalize_to_ply(src: Path, work_dir: Path, task_id: str,
                            timeout_sec: int, decimate: Optional[int] = None) -> Optional[Path]:
    """预处理：源 → 临时 PLY（可选**同时降采样**），供体素化使用。

    ★ 为什么需要（两条原因，都有实测）：
      ① 兼容：体素化对输入点属性要求严格，部分压缩源/分片索引直接喂 CLI 会在 voxelize 失败；
      ② **速度**（2026-10-30）：CLI 的 BVH 构建阶段全程静默且随点数非线性变慢
         （17 万点 5s / 30 万点 >5min / 100 万点 >10min）。碰撞体是 5cm 体素 + 1.7m 胶囊，
         20 万点与 400 万点结果几乎无差，所以先用 `--decimate 200000` 降采样：
         实测 1.2M SOG → 30 万点 PLY 仅 17.6s，且这一步**有进度输出**。
      注意：CLI 要求 `--decimate` 必须是最后动作且输出 .ply，所以必须先落 PLY 再体素化。
    """
    from app.api.v1.model_convert import _run_cli_capture, _splat_transform_cmd

    try:
        work_dir.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        logger.warning(f"[collision] {task_id} 预处理目录不可用: {e}")
        return None
    out_ply = work_dir / "collision_src.ply"
    try:
        out_ply.unlink(missing_ok=True)
    except OSError:
        pass
    # ★ 预处理结果缓存（系统临时区，7 天）：重试/重建同一模型时秒开，不必重复解码。
    #   键 = 源路径 + 大小 + mtime + 目标点数 ⇒ 源一变就自动失效。
    cache_file = _dec_cache_path(src, decimate)
    try:
        cache_file.parent.mkdir(parents=True, exist_ok=True)
        # 顺手清理超过 7 天的旧缓存
        _cut = time.time() - 7 * 86400
        for _old in cache_file.parent.glob("*.ply"):
            try:
                if _old.stat().st_mtime < _cut:
                    _old.unlink(missing_ok=True)
            except OSError:
                pass
        if cache_file.exists() and cache_file.stat().st_size > 0:
            logger.info(f"[collision] {task_id} 命中预处理缓存: {cache_file.name}（跳过解码/降采样）")
            return cache_file
    except Exception:  # noqa: BLE001 —— 缓存不可用不影响主流程
        cache_file = None
    # ★ 不再强制 -g cpu：降采样/合并走 GPU 更快（实测 1.2M→30 万 17.6s），
    #   且输出有进度，看门狗已改为 CPU 活性判定，不会误杀静默阶段。
    # ★★ SOG/压缩源失败兜底（2026-10-30）：GPU 解码偶发 DEVICE_HUNG 时，
    #   同一命令换 `-g cpu` 再试一次（CPU 解码慢但稳）——SOG 库批量生成不能因为一次 GPU 抖动就失败。
    base = _splat_transform_cmd() + [str(src), str(out_ply)]
    tail = ["--decimate", str(int(decimate))] if decimate else []
    is_ply = src.suffix.lower() == ".ply"

    async def _attempt(extra: list, tag: str) -> bool:
        args = base[:]
        # `-g cpu` 是设备选项，放在 decimate（必须是最后动作）之前
        if extra:
            args += extra
        args += tail
        logger.info(f"[collision] {task_id} 预处理[{tag}]({'降采样至 ' + str(decimate) if decimate else '转 PLY'}): {' '.join(args)}")
        try:
            await _run_cli_capture(args, min(timeout_sec, 1800), cpu_fallback=False,
                                   task_id=task_id, stall_sec=300)
            return True
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[collision] {task_id} 预处理[{tag}]失败: {str(e)[:300]}")
            return False

    # ★★ 2026-11-04（实测）：弱 GPU 上**先走 CPU**。SOG 反量化 + --decimate 本来就是 CPU 活，
    #   走 GPU 通道没有收益，却会在 GPU 不稳时先吃掉 300s 看门狗（冰河期预处理因此卡满 5 分钟）。
    #   CPU 解码慢但稳；失败再退回 GPU 兜底（与原逻辑对称）。
    if gpu_is_weak():
        ok = await _attempt(["-g", "cpu"], "CPU优先")
        if not ok and not is_ply:
            try:
                out_ply.unlink(missing_ok=True)
            except OSError:
                pass
            ok = await _attempt([], "GPU兜底")
    else:
        ok = await _attempt([], "GPU")
        if not ok and not is_ply:
            # 非 PLY 源再给一次 CPU 解码机会（PLY 源解码是纯 CPU，重试无益）
            try:
                out_ply.unlink(missing_ok=True)
            except OSError:
                pass
            ok = await _attempt(["-g", "cpu"], "CPU兜底")
    if not ok:
        return None
    try:
        if out_ply.exists() and out_ply.stat().st_size > 0:
            if cache_file is not None:
                try:
                    shutil.copy2(out_ply, cache_file)   # 留缓存，下次秒开
                except OSError:
                    pass
            return out_ply
    except OSError:
        pass
    logger.warning(f"[collision] {task_id} 归一化未产出 PLY")
    return None


def _decode_cache_ready(src: Optional[Path], decimate: Optional[int]) -> bool:
    """只读判断：该源的预处理结果是否已在缓存里（= 再次 `_normalize_to_ply` 会秒开）。

    只读不写；任何异常都按"未命中"处理（保守，绝不影响主流程）。
    键与 `_normalize_to_ply` 完全一致：源绝对路径 + 大小 + mtime + 目标点数。
    """
    try:
        if src is None:
            return False
        _p = _dec_cache_path(src, decimate)
        return bool(_p and _p.is_file() and _p.stat().st_size > 0)
    except Exception:  # noqa: BLE001
        return False


def _hybrid_source_is_cheap(home: Optional[Path], src: Optional[Path]) -> tuple:
    """混合兜底是否「低成本可跑」——决定 carve 失败后要不要尝试混合，而不是直接落合成房间。

    判据（任一成立即便宜；不成立则**不试**，避免为慢源再付一次整场解码）：
      ① 快源：PLY / 单级 meta.json（非 lod-meta）
      ② 整场同口径源就绪：`_lod_tmp/*_morton.ply`（混合内部走流式抽稀，秒级）
      ③ 预处理缓存命中：carve 刚做过同样的解码/降采样（源+大小+mtime+点数一致才命中）
    返回 (bool, reason)。
    """
    if src is None:
        return False, "no_source"
    try:
        _name = src.name.lower()
        if src.suffix.lower() in (".ply", ".json") and "lod-meta" not in _name:
            return True, "fast_source"
    except Exception:  # noqa: BLE001
        pass
    try:
        if home is not None and (home / "_lod_tmp").is_dir():
            for _mp in (home / "_lod_tmp").glob("*_morton.ply"):
                if _mp.is_file():
                    return True, "morton_source"
    except Exception:  # noqa: BLE001
        pass
    if _decode_cache_ready(src, DECIMATE_TARGET) or _decode_cache_ready(src, 0):
        return True, "decode_cache"
    return False, "slow_source"


def _cluster_stats(pts, cell: float = 1.0, sample: int = 200000) -> tuple:
    """把点投影到 ~1m 体素格上做 26 邻接连通分量，返回 (簇数, 最大簇占比)。

    用途：判断"是否多主体场景"。实测冰河期展厅（43.7×10×43.9m，多展柜+骨架）：
    filter-cluster 只保留 seed 所在簇 ⇒ 产物是 3.9×6.7m 的孤岛（占 9%），
    随后网格被裁到该孤岛，另一次尝试直接报 seed_outside。多簇场景必须关掉 filter-cluster。
    """
    try:
        n_total = len(pts)
        if n_total == 0:
            return 0, 0.0
        step = max(1, n_total // max(1, sample))
        cells = set()
        for i in range(0, n_total, step):
            p = pts[i]
            cells.add((int(p[0] // cell), int(p[1] // cell), int(p[2] // cell)))
        if not cells:
            return 0, 0.0
        seen = set()
        sizes = []
        for c0 in cells:
            if c0 in seen:
                continue
            stack = [c0]
            seen.add(c0)
            n = 0
            while stack:
                c = stack.pop()
                n += 1
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        for dz in (-1, 0, 1):
                            nb = (c[0] + dx, c[1] + dy, c[2] + dz)
                            if nb in cells and nb not in seen:
                                seen.add(nb)
                                stack.append(nb)
            sizes.append(n)
        sizes.sort(reverse=True)
        tot = float(sum(sizes)) or 1.0
        return len(sizes), sizes[0] / tot
    except Exception:  # noqa: BLE001
        return 0, 0.0


async def _collision_task(model_id: str, home: Path, rel: str, model_url: str, probe: dict,
                          timeout_sec: int = 1800, extra_urls: tuple = (),
                          opts: Optional[dict] = None, model_name: str = "") -> bool:
    """后台任务：体素化（可调参数 + fill 策略）→ 校验 → 回写 metadata_json.collision。

    全程持 _global_build_lock（与 LOD 建造互斥/排队），进度**双写** ConvertTask + status.json。
    产物写到「碰撞体目录」（与 model_url 同目录；扁平上传则 supersplat/<id>/）。
    ★ 先备份已有可用产物：全部失败时回滚，绝不因为一次失败重建把已能行走的模型弄坏。
    ★ P1：非 PLY 源在首轮失败后自动走「归一化成临时 PLY → 再来一轮」，即最多两轮。
    ★ 2026-10-30：原实现只写 DB，而「转换记录」页轮询的是 /model-convert/status/<task_id>
      （读 status.json）⇒ 页面永远停在锁写下的 5%。现每个阶段都同时写 status.json，
      并把任务名改成「碰撞体 · <模型名>」（此前显示 src.name=meta.json / 格式 JSON，极易误读）。
    """
    from app.api.v1.model_convert import (
        _global_build_lock,
        _run_cli_capture,
        _splat_transform_cmd,
        _upsert_db_record,
        _write_status,
    )

    # ★★ 2026-11-20（用户诉求「下次碰撞别又弄不好」）：沿用该模型**上次生效**的关键参数
    #   （可走层/裁剪/体素/场景类型/房间模式/地面），避免重建退回默认值。
    #   ★ 不只「完全没传 opts」：TDR 自愈重试只传 {voxel_size}，若不再补齐，会把房间模式丢成 carve。
    #   规则：显式传了 room_mode/wall_mode 就完全信任调用方（不反向注入冲突项）；
    #        其余缺失键从上次落库值补齐（有缺省才补）。
    try:
        from sqlalchemy import select as _sel0
        from app.database import async_session_maker as _asm0
        from app.models.model import Model3D as _M0
        async with _asm0() as _db0:
            _row0 = (await _db0.execute(_sel0(_M0.metadata_json).where(_M0.id == model_id))).first()
        _meta0 = (_row0[0] if _row0 else None) or {}
        _prev0 = ((_meta0.get("collision") or {}).get("opts") or {}) if isinstance(_meta0, dict) else {}
        _keys0 = ("walk_height", "clip_mode", "clip_half", "voxel_size", "max_voxels",
                  "scene_type", "fill_mode", "room_mode", "wall_mode", "room_wall_h", "hybrid_mode")
        _carry = {k: _prev0[k] for k in _keys0 if k in _prev0}
        if _prev0.get("ground_y") is not None:
            _carry["ground_y"] = _prev0["ground_y"]
        if _carry:
            if not opts:
                opts = _carry
                logger.info(f"[collision] 无参重建沿用上次参数: {list(_carry)}")
            else:
                _trust_mode = ("room_mode" in opts) or ("wall_mode" in opts)
                _fill = {k: v for k, v in _carry.items() if k not in opts
                         and not (k in ("room_mode", "wall_mode", "hybrid_mode") and _trust_mode)}
                if _fill:
                    opts = {**_fill, **opts}
                    logger.info(f"[collision] 合并上次参数（仅缺失键）: {list(_fill)}")
    except Exception as _e0:  # noqa: BLE001
        logger.debug(f"[collision] 读取上次碰撞参数失败（用默认）: {_e0}")
    o = sanitize_opts(opts)
    task_id = f"{TASK_PREFIX}{model_id[:8]}"
    # ★ 2026-10-30 第一步就注册「只进 DB」：碰撞体任务不落任何状态/日志文件，
    #   否则 _state/_task_log 会在 models/converted 下重新长出 auto-col-* 目录。
    try:
        from app.api.v1.model_convert import _register_collision_status_dir as _reg
        _reg(task_id, None)
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[collision] 状态注册失败: {e}")

    def _is_cancelled() -> bool:
        """用户在转换页点了「停止」⇒ 立刻收手（含排队/体素化中途）。"""
        try:
            from app.api.v1.model_convert import _CANCELLED_TASKS
            return task_id in _CANCELLED_TASKS
        except Exception:  # noqa: BLE001
            return False
    t0 = time.time()                      # ★ 耗时统计（P1：体积/耗时一并回写到 metadata）
    src = _pick_source(home, model_url, extra_urls, model_id)
    src_ext = src.suffix.lstrip(".") if src else "unknown"
    src_kind = _source_kind(src)
    # 「转换记录」页展示名：明确是碰撞体任务，而不是某个 meta.json 转换
    display_name = f"碰撞体 · {model_name}" if model_name else f"碰撞体 · {model_id[:8]}"

    async def _state(status: str, pct: int, msg: str, output_path: str = "",
                     file_size: str = "") -> None:
        """状态双写：status.json（DB-only 任务跳过）+ ConvertTask（列表/历史持久化）。

        ★ 2026-10-30：任务一开跑就把**真实产物路径**写进 DB 的 output_path
          （「转换记录」页的「路径/消息」列与「打开目录」都用它）。此前只有完成时才写，
          运行中被前端回退成 `converted/auto-col-<id>` 这类**并不存在**的推算路径。
        """
        try:
            _write_status(task_id, status, pct, msg)
        except Exception as _e:  # noqa: BLE001 —— 写盘失败不影响任务
            logger.warning(f"[collision] {task_id} 写 status.json 失败（转换/碰撞记录的进度与状态不会更新）: {type(_e).__name__}: {_e}")
        try:
            await _upsert_db_record(
                task_id, status, pct, msg,
                file_name=display_name,
                source_format=src_ext if src else "",
                target_format=TARGET_FORMAT,
                model_id=model_id,
                output_path=output_path or str(_voxel_paths(home)[0]),
                file_size=file_size or "",
            )
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[collision] {task_id} 任务状态落库失败（继续执行）: {e}")

    if src is None:
        await _state("failed", 0,
                     "找不到可体素化的源文件（需 output.ply/meta.json/lod-meta.json/.ply/.sog/.spz 等）")
        return False

    try:
        # ★ 2026-10-30 定稿：产物直接写在模型文件所在目录（home 本身），**不建任何子目录**
        if not home.is_dir():
            await _state("failed", 0, f"模型目录不存在（{home}），无法写入碰撞体")
            return False
    except OSError as e:
        await _state("failed", 0, f"模型目录不可用（{home}）：{e}")
        return False

    # ★★ 2026-11-04 合成房间分支（碰撞专用稳定兜底）：显式开启 room_mode 时，
    #   不再走 carve 常规通道，直接用「地板+四周墙」空心壳（复用 build_room_collision 的
    #   备份/回滚/验收同一套逻辑）。与常规通道互斥，默认关，避免误伤有真实几何的室内模型。
    # ★ 2026-11-20：轻量方案（wall_mode=simple）**按用户选择执行**，只有显式指定户外/单体时才
    #   不套房间壳。不做自动判定：detect_scene_type 对水平 >60m 的室内（实测 78×111m 车间）
    #   会判成 outdoor ⇒ 默认轻量会被静默退回 carve（重 GPU），与用户选择相反。
    if o.get("room_mode") and o.get("wall_mode") == "simple":
        _st_room = str(o.get("scene_type") or "auto").lower()
        if _st_room in ("outdoor", "object"):
            o["room_mode"] = False
            o["fill_mode"] = "outdoor" if _st_room == "outdoor" else "none"
            logger.info(f"[collision] {task_id} 显式 {_st_room} 场景不套合成房间"
                        f"⇒ 改走真实几何（{'补地板' if _st_room == 'outdoor' else '不补全'}）")
            await _state("running", 5, f"{'户外' if _st_room == 'outdoor' else '单体'}场景：不套房间壳...")
    if o.get("room_mode"):
        from app.services.collision_convert import build_room_collision as _build_room
        await _state("running", 20,
                     "合成房间碰撞：按真实地面层生成「地板+四周墙」空心壳（碰撞专用，不动渲染画面）..."
                     + (f"（手填地面 y={o.get('ground_y')}m）" if o.get("ground_y") is not None else ""))
        async with _global_build_lock(task_id):
            r = await _build_room(
                model_id,
                wall_h=float(o.get("room_wall_h") or 3.0),
                voxel_size=(float(o["voxel_size"]) if o.get("voxel_size") else None),
                ground_y=(float(o["ground_y"]) if o.get("ground_y") is not None else None),
                clip_mode=str(o.get("clip_mode") or "auto"),
                clip_half=float(o.get("clip_half") or 0.0),
            )
        if r.get("ok"):
            await _state(
                "completed", 100,
                f"合成房间完成：可走 {r.get('walk_area_m2')}m²、地面连续性 {r.get('continuity')}、"
                f"墙高 {o.get('room_wall_h') or 3.0}m（{r.get('sec')}s）",
                file_size=f"{round((r.get('size_bytes') or 0) / 1024)} KB",
            )
            return True
        await _state("failed", 0,
                     f"合成房间未达标：{r.get('reason')}"
                     + (f"（{r.get('issues')}）" if r.get("issues") else "")
                     + (f"（{r.get('err')}）" if r.get("err") else ""))
        return False
    # ★★ 混合分支（真实几何粗体素 + 合成地板）：与 carve/room 互斥，显式开启才走。
    if o.get("hybrid_mode"):
        from app.services.collision_convert import build_hybrid_collision as _build_hybrid
        await _state("running", 20,
                     "混合碰撞：真实几何粗体素+合成地板（保留展品/墙碰撞，地面连续）..."
                     + (f"（手填地面 y={o.get('ground_y')}m）" if o.get("ground_y") is not None else ""))
        async with _global_build_lock(task_id):
            r = await _build_hybrid(
                model_id,
                voxel_size=(float(o["voxel_size"]) if o.get("voxel_size") else None),
                ground_y=(float(o["ground_y"]) if o.get("ground_y") is not None else None),
                wall_h=float(o.get("room_wall_h") or 3.0),
            )
        if r.get("ok"):
            await _state(
                "completed", 100,
                f"混合完成：可走 {r.get('walk_area_m2')}m²、连续性 {r.get('continuity')}、"
                f"真实点 {r.get('kept_points')}+地板点 {r.get('floor_points')}（{r.get('sec')}s）",
                file_size=f"{round((r.get('size_bytes') or 0) / 1024)} KB",
            )
            return True
        await _state("failed", 0,
                     f"混合未达标：{r.get('reason')}"
                     + (f"（{r.get('issues')}）" if r.get("issues") else "")
                     + (f"（{r.get('err')}）" if r.get("err") else ""))
        return False
    # ★ 生成前记录目录清单：成功后核对"只多了 2 个产物文件"，保证模型目录不被污染
    try:
        _before_files = {p.name for p in home.iterdir()}
    except OSError:
        _before_files = set()

    # 种子点：探针给的优先；没有（已就绪重建 / 探针只读到 voxel 产物）就从源重新算
    # ★ 同时把「模型包围盒」读出来给 --filter-box 用（裁掉离群点/天空噪点，2026-10-30 P0）
    b_lo = b_hi = None
    try:
        b_lo, b_hi, _bsrc = _bounds_for(model_id, model_url)
    except Exception:  # noqa: BLE001
        b_lo = b_hi = None
    # ★★ 2026-10-31 世界系烘焙（实测依据见 _rot_mat 上方的三条结论）：
    #   CLI 的 --filter-box / --seed-pos 都在**网格系**里解释，而网格系 = 引擎世界系；
    #   过去直接拿文件系坐标当网格系用 ⇒ 被 Rz180 镜像过的 X/Y 全部错位
    #   （刘祠堂背 20/20 次 seed_outside 有一半是这么来的）。
    #   所以「包围盒 / 探针 seed / 采样点」一律先搬到世界系再参与计算。
    tf = await _display_transform(model_id)
    # ★ 几何验收门的基准（海报机位）：在 try 之前取，生成后半段的体检也要用；
    #   取不到就退化成"只按体积/密度判达标"。
    _cam = await _saved_camera(model_id)
    # ★ 文件系原值必须留着：自动正立纠正会换 tf，届时包围盒/seed/裁剪盒要按新 tf 重算。
    _b_raw_lo, _b_raw_hi = b_lo, b_hi
    _probe_seed = probe.get("seed")
    _lay = _world_layout(_b_raw_lo, _b_raw_hi, _probe_seed, o, tf)
    b_lo, b_hi = _lay["b_lo"], _lay["b_hi"]
    seed = _lay["seed"]
    seed_str = _lay["seed_str"]

    # ★★ 2026-10-30 P0（行走不可用的真凶）：实测丽水莲都/丽水世界摄影的**源里有大量离群点**
    #   （天空噪点），CLI 体素化把它们全算进去 ⇒ 产物 213×300×108m、91 亿格、17.7MB、240 万节点，
    #   引擎在稀疏巨型网格里找不到立足点 ⇒「进得去走不了」。
    #   实测对策：`--filter-box <min,max>`（按模型自身包围盒 + 边距裁剪）后
    #   → 0.66s、223KB、2.8 万节点、12M 格（正好落在"欧式客厅级可用"区间）。
    filter_box_arg: list = _lay["filter_box"]
    if filter_box_arg:
        logger.info(f"[collision] {task_id} 离群点裁剪 --filter-box {filter_box_arg[1]}"
                    f"（世界系 bbox {[round(abs(float(b_hi[i]) - float(b_lo[i])), 2) for i in range(3)]}m）")
    elif o.get("filter_box", True):
        logger.warning(f"[collision] {task_id} 读不到模型包围盒 ⇒ 无法裁剪离群点，"
                       f"产物体素范围可能被撑大（行走可能不可控）")

    # ★ 2026-10-30 修复（P0）：体素边长自动放宽必须在**任何引用 auto_voxel_note 之前**完成，
    #   否则排队消息那行会抛 UnboundLocalError（实测：每次生成都 "执行异常" 失败）。
    #   ★ 2026-10-31：尺度必须按**世界系包围盒**算——探针给的 size 是文件系轴向尺寸，
    #     场景旋转 90°（Z-up 未转正）时两者会互换，按文件系算预算就会算错。
    if b_lo is not None and b_hi is not None:
        _auto_size = [round(abs(float(b_hi[i]) - float(b_lo[i])), 2) for i in range(3)]
    else:
        _auto_size = probe.get("size") or probe.get("bounds")
    _o_base = dict(o)                      # 自动正立后按新包围盒重跑 apply_auto_voxel 的基线
    # ★ 体素预算按「可行走层」算，不按整包高度：远景/树冠/塔尖常把 bbox 撑到几十米，
    #   算进去会让大场景被迫放宽到 0.3~0.5m，胶囊随之被抬粗 ⇒ 窄走廊走不通
    #   （2026-10-31 刘祠堂背：138×43×287m 整包 vs 街道层 ~2~7m）。
    _budget_size = list(_auto_size) if _auto_size else None
    if _budget_size and len(_budget_size) >= 3:
        _budget_size[1] = min(float(_budget_size[1]), 10.0)
    o, auto_voxel_note = apply_auto_voxel(o, _budget_size)
    # ★ 体素被预算放宽到"胶囊表达不出来"的程度必须说清楚，否则会产出"生成了但走不动"：
    #   官方配对是 0.05m 体素 ↔ 0.2m 胶囊半径（4 体素/半径），体素边长 vs 一旦超过
    #   0.2/3≈0.067m，半径就得按 ≥3 体素往上抬，走廊窄于 2r 会走不通（依据见 derive_ladder）。
    _ch, _cr = capsule_floor(o)
    if _cr > _CARVE_MIN_R * 1.01:
        _cap_note = (f"体素 {o['voxel_size']}m 下胶囊被抬到 {_ch}×{_cr}m"
                     f"（半径需 ≥{CARVE_VOXEL_MIN:.0f} 个体素才可解析，人体默认仅 {_CARVE_MIN_R}m）"
                     f"⇒ 窄于 {round(_cr * 2, 2)}m 的走廊会走不通；"
                     f"要更细的碰撞体请调大「百万体素上限」或缩小场景")
        auto_voxel_note = f"{auto_voxel_note}；{_cap_note}" if auto_voxel_note else _cap_note
    if auto_voxel_note:
        logger.info(f"[collision] {task_id} {auto_voxel_note}")

    await _state(
        "queued", 0,
        f"碰撞体已提交（源：{src.name}［{src_kind}］，体素 {o['voxel_size']}m"
        + (f"（{auto_voxel_note}）" if auto_voxel_note else "")
        + "，全机串行，前一个完成后自动开始）...",
    )

    last_err = ""
    up_axis_abort = ""      # ★ 竖直轴不平整时的可执行提示；非空 ⇒ 不再换参数重试
    _upright_note = ""      # 自动正立执行的说明（写回朝向时填），带进完成消息
    _core_summary: Optional[dict] = None   # ★ 主区域统计（落库给界面"给你看数"）
    _clip_applied: Optional[dict] = None
    _clip_size: Optional[list] = None      # ★ 实际裁剪盒尺寸：验收覆盖/占比按它算，否则会被误判"孤岛"
    ok = False
    via = ""
    used_plan: dict = {}     # ★ 最终生效的那一档参数（写进 metadata，界面据此显示"实际生效"）
    cancelled_by_user = False
    saved: list = []
    carve = "{},{}".format(*capsule_floor(o))
    # ★ 官方 Studio 的"场景类型"三选（Indoor/Outdoor/Object）：决定先试哪种补全策略，
    #   失败会自动换另一种（_scene_plans），所以粗判不影响成功率。
    scene_type = detect_scene_type(probe, _scene_size_for_detect(_auto_size))
    _forced_type = str(o.get("scene_type") or "auto").lower()
    if _forced_type in ("indoor", "outdoor", "object"):
        scene_type = _forced_type      # 用户显式指定（官方 Studio 同款选择）优先于自动判定
    logger.info(f"[collision] {task_id} 场景类型: {scene_type}"
                f"（{'用户指定' if _forced_type != 'auto' else '自动判定'}；"
                f"size={_auto_size}，suggest_fill={probe.get('suggest_fill')}）")
    # ★★ 2026-10-30【按源格式定策略】见 plan_source 的策略矩阵：
    #   PLY/小点数 → 直连体素化；大点数 / 压缩源 / 分级索引 → 先降采样成 PLY 再体素化。
    #   必须排在下面任何引用 plan/est/dec_target 的诊断日志**之前**：它们曾排在后面，
    #   导致 _diag 一取 est 就 UnboundLocalError，每次任务秒失败（batch-col-b10e8a43 实证）。
    _user_dec = int(o.get("decimate_target") or 0)
    plan = plan_source(src)
    if _user_dec > 0 and plan["mode"] != "none":
        # 用户显式指定降采样目标 ⇒ 一律先降采样（界面参数自由设置，覆盖自动判定）
        plan = {"mode": "preprocess", "decimate": _user_dec, "kind": plan["kind"],
                "est": plan["est"],
                "why": f"{plan['kind']} 按设置先降采样到 {_user_dec:,} 点再体素化"}
    est = plan["est"]
    direct = plan["mode"] == "direct"
    dec_target = plan["decimate"]
    # ★ 诊断日志：把"我打算怎么生成"一次写清（源/通道/参数/包围盒/裁剪盒/场景类型）
    _diag(task_id, f"=== 任务开始 {model_name or model_id} ===")
    _diag(task_id, f"源文件: {src} ｜ 类型: {src_kind} ｜ 点数: {est} ｜ 通道: {plan['mode']}"
                   f"（{plan.get('why')}）")
    _diag(task_id, f"参数: voxel={o['voxel_size']}m opacity={o['voxel_opacity']} "
                   f"carve={carve} fill_mode={o.get('fill_mode')} fill={o.get('fill_size')} "
                   f"decimate={dec_target} auto_voxel={o.get('auto_voxel')} "
                   f"filter_box={o.get('filter_box')} filter_cluster={o.get('filter_cluster')}")
    _diag(task_id, f"场景类型: {scene_type} ｜ 模型 bbox: {b_lo} ~ {b_hi} ｜ 初始 seed: {seed_str}")
    _diag(task_id, f"世界系烘焙: 模型朝向 euler={tf['euler']}°（来源 {tf['source']}）"
                   f" scale={tf['scale']} pos={tf['pos']} ⇒ CLI {' '.join(tf['cli']) or '（无需额外参数）'}"
                   f"（bbox/seed 均已按世界系计算）")
    if auto_voxel_note:
        _diag(task_id, f"体素边长调整: {auto_voxel_note}")
    # ★ 2026-11-04（用户诉求「做好分析日志」）：把上面只进 debug 通道的判定，压成一行写进
    #   「转换记录」的可见消息 —— 不点 debug 面板也能一眼看到"用什么源、怎么降采样、
    #   实际生效参数"，出问题能当场对账（此前这些只在 dbg 日志里，页面看不到）。
    try:
        await _state(
            "running", 3,
            f"分析：源={src.name if src else '-'}（{src_kind}，{est if est else '?'} 点）→ "
            f"{'直连体素化' if direct else f'先降采样到 {dec_target:,} 点'}｜"
            f"体素={o['voxel_size']}m 不透明度={o['voxel_opacity']} 胶囊={carve} "
            f"补全={o.get('fill_mode')}/{o.get('fill_size')}m 场景={scene_type}"
            + (f"｜{auto_voxel_note}" if auto_voxel_note else ""),
        )
    except Exception:  # noqa: BLE001 —— 仅用于展示，绝不影响生成
        pass

    # ★★ 2026-11-04（"按模型大小处理"补齐）：降采样目标原来固定 20 万点，
    #   对大场景会欠采样（20 万点铺 4000m² ⇒ 间距 14cm，比体素还粗，边界会糊/漏）。
    #   改为按「场景面积 ÷ (体素/2)²」估算"每体素边至少 2 点"所需的点数，下限沿用原 20 万。
    try:
        if dec_target and _auto_size and len(_auto_size) >= 3:
            _area = max(1.0, float(_auto_size[0]) * float(_auto_size[2]))
            _need = int(_area / max(1e-6, (float(o["voxel_size"]) / 2.0) ** 2))
            _tgt = max(int(dec_target), min(2_000_000, _need))
            if _tgt != int(dec_target):
                _diag(task_id, f"降采样目标按尺度自适应：{int(dec_target):,} → {_tgt:,} 点"
                               f"（场景 {_area:.0f}m² ÷ (体素{o['voxel_size']}m/2)²）")
                dec_target = _tgt
    except Exception:  # noqa: BLE001
        pass

    if direct:
        rounds = [("原始源", src)]
    else:
        rounds = [("预处理PLY", None), ("原始源", src)]   # 预处理失败 → 退回直连原始源

    # ★★ 2026-11-04（用户点头的"快路径 + 质量兜底"）：LOD 粗档直接体素化
    #   —— 跳过 10 分钟级抽稀；粗档验收不过（5m/密度/镜头列任一不达标）时，
    #   循环会继续走后面的「预处理PLY → 原始源」轮次，等于自动回退全量源。
    try:
        _fast = _pick_coarse_for_collision(src, _auto_size, float(o["voxel_size"]),
                                           int(dec_target or DECIMATE_TARGET))
        if _fast is not None:
            _fn = _estimate_splats(_fast)
            _diag(task_id, f"快路径：用 LOD 粗档 {_fast.name}"
                           f"（{_fn:,} 点，{_fast.stat().st_size / 2**20:.0f}MB）直接体素化，"
                           f"跳过抽稀；验收不达标会自动回退全量源")
            rounds = [("LOD粗档", _fast)] + rounds
    except Exception as _fe:  # noqa: BLE001
        logger.warning(f"[collision] {task_id} 快路径判定失败（忽略，走常规流程）: {_fe}")
    logger.info(f"[collision] {task_id} 策略: {plan['why']}（源={src.name if src else '-'}）")
    # ★ 临时目录改为「需要时才建」：只有走预处理时才创建，模型目录更干净。
    norm_dir = None

    try:
        async with _global_build_lock(task_id):
            # ★★ 审查修复（并发）：备份/恢复必须在机器级锁**内**做。
            #   锁外备份时，同一模型的两个先后任务会互相搬走对方的产物（A 备份→B 又备份
            #   到空→A 失败回滚把 B 的工作区覆盖），实测会让"能行走"的产物丢失。
            _recover_stale_backup(home)
            saved = _backup_voxel(home)

            # ★★ 2026-10-30 心跳：单跳（体素化）常跑 10~30 分钟，期间 DB updated_at 不动，
            #   会被「>50 分钟无更新 = 僵尸」的判定误杀、也会让顶部「转换中」看起来不新鲜。
            #   这里每 60s 复写一次状态（status.json + DB），保证存活信号连续。
            last_state = {"pct": 5, "msg": "已获全机执行权限，准备体素化"}
            gpu_hung = False      # 一旦判定 GPU 卡死 → 跳过后续跳数与归一化重试

            async def _beat():
                _t0b = time.time()
                while True:
                    await asyncio.sleep(max(1.0, HEARTBEAT_SEC))
                    try:
                        _el = int(time.time() - _t0b)
                        # 带上已运行时长：既让用户看到"还活着"，也让 DB 记录真的有变化
                        await _state("running", last_state["pct"],
                                     f"{last_state['msg']}（已运行 {_el // 60} 分 {_el % 60} 秒）")
                    except Exception:  # noqa: BLE001
                        pass

            beat_task = asyncio.create_task(_beat())
            total_attempts = 0        # 全任务累计尝试次数（用于失败汇报）
            # 全任务封顶：≈ 轮数 × 单轮预算，只为极端 pathological 输入兜底，
            # 不能小于单轮预算，否则又会把阶梯最后一档截掉（见上方 _budget）。
            MAX_TOTAL_ATTEMPTS = 45
            try:
                for r_idx, (round_label, round_src) in enumerate(rounds):
                    if round_src is None:
                        if norm_dir is None:
                            norm_dir = _norm_workdir(task_id, home)
                        if norm_dir is None:
                            logger.warning(f"[collision] {task_id} 无可写临时目录 → 跳过预处理，直连原始源")
                            continue
                        _msg = (f"预处理中（{plan['why']}）...")
                        await _state("running", 12, _msg)
                        last_state.update(pct=12, msg=_msg)
                        round_src = await _normalize_to_ply(
                            src, norm_dir, task_id, timeout_sec, decimate=dec_target,
                        )
                        if round_src is None:
                            last_err = last_err or "预处理（转 PLY/降采样）失败"
                            continue
                    # ★★ 官方流程的 seed 候选：必须"人站得住"。真机教训（丽水莲都）：
                    #    点云里 96.5% 的点在模型 bbox 之外（远尾噪声）⇒ 必须**先用 bbox 过滤**再算密度，
                    #    否则会选到 y=-159 的噪声柱，CLI 报 "seed outside grid"、carve 挖不出东西。
                    _pts_raw = await asyncio.to_thread(_read_ply_points, round_src) \
                        if round_src.suffix.lower() == '.ply' else None
                    # ★ 采样点搬到世界系：CLI 的 filter-box/seed 在网格系（=世界系）里解释，
                    #   而 -r/-s/-t 是把源旋进网格系的，所以点、盒、seed 必须在同一个帧里算。
                    _pts = _to_world(_pts_raw, tf)
                    _up_file = detect_up_axis(_pts_raw)   # 源系竖直轴：自动正立的依据
                    # ★★ 2026-10-31 快速失败：世界系里竖直轴不是 Y ⇒ 场景还是躺着的，
                    #   再怎么换 seed / 换 fill 都挖不出可走空间（实测刘祠堂背烧了 20 次×11 分钟）。
                    #   直接停下并把"改哪个角度"说清楚，比盲目重试有用得多。
                    _up = detect_up_axis(_pts)
                    if _up is not None and not _up["tilt_ok"]:
                        _ax_name = "X（左右）" if _up["best"] == 0 else "Z（前后）"
                        # ★★ 2026-10-31 自动正立（数据驱动）：源轴向与「模型朝向」不自洽时，
                        #   不再直接失败——按源系竖直轴算出该转多少度（Z-up ⇒ X=-90°），
                        #   写回 metadata 的 renderConfig 后再校验一次。
                        #   必须回写：碰撞烘焙与渲染共用这份 transform，只烘不改显示会变成
                        #   「碰撞是正的、画面是斜的」。刘祠堂背实测：源 Z-up（IQR Z=3.8），
                        #   人工填的 -60° 让三个轴全不平（IQR 15.6/44.8/86.2）⇒ 必然失败。
                        _sug = upright_euler_for(_up_file["best"] if _up_file else None, tf["euler"])
                        _healed = False
                        if _sug and model_id and any(
                                abs(float(_sug[i]) - float(tf["euler"][i])) > 1.0 for i in range(3)):
                            _diag(task_id, f"🔧 自动正立：源系竖直轴={'XYZ'[_up_file['best']]}，"
                                           f"建议 euler {_sug}°（当前 {tf['euler']}°，来源 {tf['source']}）"
                                           f"——写回模型朝向后再校验")
                            if await _write_render_rotation(model_id, _sug):
                                tf = await _display_transform(model_id)
                                _lay = _world_layout(_b_raw_lo, _b_raw_hi, _probe_seed, _o_base, tf)
                                b_lo, b_hi = _lay["b_lo"], _lay["b_hi"]
                                seed = _lay["seed"]
                                seed_str = _lay["seed_str"]
                                filter_box_arg = _lay["filter_box"]
                                _pts = _to_world(_pts_raw, tf)
                                _up2 = detect_up_axis(_pts)
                                if _up2 is not None and _up2["tilt_ok"]:
                                    _up = _up2
                                    _healed = True
                                    # 尺度随朝向变了（斜放时 AABB 会虚胖）⇒ 体素预算/胶囊重算
                                    if b_lo is not None and b_hi is not None:
                                        _auto_size = [round(abs(float(b_hi[i]) - float(b_lo[i])), 2)
                                                      for i in range(3)]
                                    _budget2 = list(_auto_size)
                                    _budget2[1] = min(float(_budget2[1]), 10.0)
                                    o, auto_voxel_note = apply_auto_voxel(_o_base, _budget2)
                                    carve = "{},{}".format(*capsule_floor(o))
                                    _upright_note = (f"自动正立 {tf['euler']}°（源 "
                                                     f"{'XYZ'[_up_file['best']]}-up）")
                                    _diag(task_id, f"✅ 自动正立完成：euler={tf['euler']}°，"
                                                   f"世界系 bbox {_auto_size}m，体素 {o['voxel_size']}m")
                        if not _healed:
                            _hint = (f"；按源系竖直轴推算应设为 {_sug}°" if _sug else "")
                            last_err = (f"场景在世界系里没正立：按地面平整度判出的竖直轴是 {_ax_name}"
                                        f"（列底 IQR：X {_up['iqr'][0]} / Y {_up['iqr'][1]} / "
                                        f"Z {_up['iqr'][2]} m，越小越平=越像地面）。"
                                        f"当前「模型朝向」= {tf['euler']}°（来源：{tf['source']}）{_hint}。"
                                        f"请在后台把该模型的「模型朝向」调到地面水平后重新生成碰撞体")
                            _diag(task_id, f"⛔ 快速失败：竖直轴={_ax_name} "
                                           f"IQR={_up['iqr']} euler={tf['euler']} ({tf['source']})",
                                  level="error")
                            up_axis_abort = last_err
                            break
                    # ★ 裁剪盒 / seed 用的包围盒：先取索引声明值，但必须用**实测点云覆盖率**验真。
                    #   覆盖率不达标 ⇒ 声明的范围不代表场景（SOG 的 means.mins/maxs 是量化范围），
                    #   改用点云 P1/P99，并按真实尺度重算体素预算（否则大场景会按小包围盒
                    #   跑出上亿体素，或裁掉 95% 场景只剩一个走不通的核心）。
                    _r_lo, _r_hi = (b_lo, b_hi)
                    if _pts:
                        try:
                            _cov = _bbox_coverage(b_lo, b_hi, _pts)
                            if _cov < MIN_BBOX_COVERAGE:
                                _m_lo, _m_hi = robust_bounds_from_points(_pts)
                                _sz = [round(abs(_m_hi[i] - _m_lo[i]), 2) for i in range(3)]
                                _diag(task_id, f"包围盒校正: 索引 bbox {b_lo} ~ {b_hi} 只框住 "
                                               f"{round(_cov * 100, 1)}% 实测点 ⇒ 改用点云 P1/P99 "
                                               f"{_m_lo} ~ {_m_hi}（尺度 {_sz}m）")
                                b_lo, b_hi = _m_lo, _m_hi
                                _r_lo, _r_hi = (b_lo, b_hi)
                                if _sz != _auto_size:
                                    _auto_size = _sz
                                    o, _note2 = apply_auto_voxel(o, _sz)
                                    if _note2:
                                        # 说明要跟着走：界面/完成消息得能回答"为什么这台用 0.13 而不是 0.05"
                                        auto_voxel_note = _note2
                                        _diag(task_id, f"按真实尺度重算体素预算: {_note2}")
                                    # ★★ 场景类型必须跟着真实尺度重判：SOG 索引 bbox 只是量化范围
                                    #   （实测这台 160m 街道的索引框只有 9m 见方、覆盖率 1.8%），
                                    #   按它判会把街道判成"室内房间"⇒ 阶梯首选 ext-fill 把开放街道
                                    #   灌成实心（2026-10-31 刘祠堂背：中心柱全实心、找不到立足点）。
                                    if _forced_type not in ("indoor", "outdoor", "object"):
                                        _st2 = detect_scene_type(probe, _scene_size_for_detect(_auto_size))
                                        if _st2 != scene_type:
                                            _diag(task_id, f"场景类型按真实尺度重判: {scene_type} → {_st2}"
                                                           f"（真实尺度 {_sz}m）")
                                            scene_type = _st2
                        except Exception as _e:  # noqa: BLE001
                            logger.warning(f"[collision] {task_id} 包围盒验真失败（沿用索引 bbox）: {_e}")
                    _seeds = _seed_candidates(_r_lo, _r_hi, _pts)
                    # ★★ 2026-11-20（用户方案 A）：碰撞只覆盖「真正可走的主区域」。
                    #   filter-box / seed 必须在同一个世界系里算；这里用采样点做 1m 连通分量统计，
                    #   主区域明显小于整包时收紧水平范围（含可走层竖直裁剪），再按裁剪后体积重算体素预算
                    #   —— 否则 200×232m 的空地会把核显预算吃光，体素只能放宽到 0.39m。
                    _core = None
                    if o.get("clip_mode") == "auto" and _pts and len(_pts) >= 500:
                        _core = core_region_xz(((p[0], p[2]) for p in _pts))
                    # 安全阀：海报机位不在主区域 ⇒ 不裁（否则验收会判"机位不在碰撞体内"）
                    if _core and _cam is not None:
                        _px = max(1.5, 0.06 * max(_core["extent"][0], _core["extent"][1]))
                        if not (_core["lo"][0] - _px <= float(_cam[0]) <= _core["hi"][0] + _px
                                and _core["lo"][1] - _px <= float(_cam[2]) <= _core["hi"][1] + _px):
                            _diag(task_id, "机位不在主区域内 ⇒ 取消自动水平裁剪（保留整包范围）")
                            _core = None
                    _fb3 = _filter_box_world(_r_lo, _r_hi, seed, o, _core)
                    if _core and _fb3["box"]:
                        _b3 = _fb3["box"]
                        # 安全阀：主区域不含种子点 ⇒ 说明种子落在旁支/噪声里，宁可不裁也不把立足点裁掉
                        if not (_b3[0] <= float(seed[0]) <= _b3[3] and _b3[2] <= float(seed[2]) <= _b3[5]):
                            _diag(task_id, "主区域不包含种子点 ⇒ 取消水平裁剪（保留整包范围）")
                            _fb3 = _filter_box_world(_r_lo, _r_hi, seed, {**o, "clip_mode": "off"}, None)
                    _extra_box = (["--filter-box", ",".join(str(v) for v in _fb3["box"])]
                                  if _fb3["box"] else filter_box_arg)
                    _clip_applied = _fb3["clip"]
                    if _fb3["box"]:
                        # 种子里落在裁剪盒外的（远处噪声柱/机位在室外）不能再用，否则 CLI 报 seed_outside
                        _b3 = _fb3["box"]
                        _seeds_in = [s for s in _seeds
                                     if _b3[0] <= float(s[0]) <= _b3[3] and _b3[2] <= float(s[2]) <= _b3[5]]
                        if _seeds_in:
                            _seeds = _seeds_in
                    if _core:
                        _core_summary = _core
                        _diag(task_id, f"主区域统计: {_core['extent'][0]}×{_core['extent'][1]}m，"
                                       f"面积 {_core['area_m2']}m²（占整包 {round(float(_core['area_ratio']) * 100)}%）"
                                       f"⇒ 水平裁剪 {'生效' if _clip_applied.get('applied') else '不生效（主区域≈整包）'}")
                    if _fb3["box"]:
                        _s3 = [round(abs(_fb3["box"][3 + i] - _fb3["box"][i]), 2) for i in range(3)]
                        _clip_size = _s3
                        try:
                            _clip_applied["size"] = _s3
                            _clip_applied["box"] = _fb3["box"]
                        except Exception:  # noqa: BLE001
                            pass
                        if _s3 != _auto_size:
                            o, _note3 = apply_auto_voxel(_o_base, _s3)
                            if _note3:
                                auto_voxel_note = _note3
                                _diag(task_id, f"按裁剪后范围重算体素预算: {_note3}")
                    attempts = 0
                    # ★★ 阶梯参数按**这台模型的尺度**推导（不再套用某一台标定出来的常数）：
                    #   实测开放跨度 → fill 至少要能盖住一半；胶囊锁在人体/体素可解析下限；
                    #   opacity 只往"削薄墙"的单调方向放宽。第 1 档 = 界面填的值，
                    #   用户参数到这里才真正下发到 CLI。
                    # ★★ 2026-11-04（一次性成功的关键）：多主体场景必须关 filter-cluster。
                    #   实测：冰河期展厅被判 indoor、首选 ext-fill，但 filter-cluster 只留下
                    #   seed 所在簇（3.9×6.7m，占 9%）⇒ 一次几何验收不过、一次报 seed_outside。
                    #   判据：1m 体素连通簇 ≥3 且最大簇 <60% ⇒ 视为多主体，关掉聚类（保留 bbox 裁剪）。
                    if o.get("filter_cluster") and _pts:
                        try:
                            _nc, _frac = _cluster_stats(_pts)
                            if _nc >= 3 and _frac < 0.6:
                                o["filter_cluster"] = False
                                _diag(task_id, f"多簇场景（{_nc} 簇，最大簇仅 {_frac * 100:.0f}%）"
                                               f"⇒ 关闭 filter-cluster，避免只保留一个小孤岛")
                                await _state("running", last_state["pct"],
                                             f"多主体场景（{_nc} 簇）⇒ 已关闭「隔离主体」，保留全场")
                        except Exception:  # noqa: BLE001
                            pass
                    _open_span = measure_open_span(_pts, _r_lo, _r_hi)
                    _ladder = derive_ladder(o, scene_type, _open_span)
                    _diag(task_id, f"尺度推导: 开放跨度={_open_span}m ⇒ 阶梯 "
                                   + " | ".join(f"{p['label']} carve={p['carve']} "
                                                f"op={p['opacity']} dy={p['dy']}"
                                                for p in _ladder))
                    # ★ 官方阶梯：plan（fill/胶囊/opacity/seed 高度）× seed 候选；
                    #   每步都便宜（真机 1~3s），命中"密度优秀"即停，否则保留**最优**产物。
                    _best = {"dens": -1.0, "geo": False, "dist": 999.0, "files": None, "label": ""}
                    _cx = round((float(_r_lo[0]) + float(_r_hi[0])) / 2, 3) if _r_lo else None
                    _cz = round((float(_r_lo[2]) + float(_r_hi[2])) / 2, 3) if _r_lo else None
                    _gy = float(_r_lo[1]) if _r_lo else 0.0
                    _variant_seeds = []
                    if _cam is not None:
                        # ★ 官方铁律：seed 取"视口相机位置"（人站的位置）。海报机位就是那个点。
                        #   不用它而用包围盒中心时，filter-cluster 会按中心选簇：实测刘祠堂背
                        #   机位 z=-4 与中心 z=70 不在同一簇 ⇒ 海报所在的整段街道被当离群点裁掉
                        #   （裸 carve 下镜头列直接没有地面）。
                        _variant_seeds.append([round(float(_cam[0]), 3), 'cam', round(float(_cam[2]), 3)])
                    elif _cx is not None:
                        _variant_seeds.append([_cx, 0.0, _cz])          # (x, dy, z) 占位，按 plan.dy 填 y
                    for _sd in _seeds[:2]:                              # 再补一个"点云密度柱"seed
                        if _cx is None or abs(_sd[0] - _cx) > 0.05:
                            _variant_seeds.append([_sd[0], None, _sd[2]])
                    # ★ 一轮的预算 = 阶梯档数 × seed 候选数（必须能让阶梯走到最后一档）。
                    #   真机教训（2026-10-30 丽水世界摄影）：写死的 12/15 次上限在"兜底-裸carve
                    #   (不聚类)"这一档之前就把循环截断，而那一档恰恰是唯一挖得出可走空间的一档。
                    _budget = max(1, len(_ladder)) * max(1, len(_variant_seeds))
                    for _pi, _pl in enumerate(_ladder):
                        _passed_validation = False
                        if gpu_hung or cancelled_by_user or attempts > _budget:
                            break
                        for _vi, _vs in enumerate(_variant_seeds):
                            if gpu_hung or cancelled_by_user or attempts > _budget or _passed_validation:
                                break
                            attempts += 1
                            total_attempts += 1
                            if total_attempts > MAX_TOTAL_ATTEMPTS:
                                break
                            if _vs[1] == 'cam':
                                # 海报机位柱：相机常贴地（y≈地面），seed 取地面上方 1m，
                                # 并随档位抬高（官方 dy 策略：胶囊放不下就往上试）
                                _seed_use = [_vs[0],
                                             round(float(_cam[1]) + 0.7 + float(_pl["dy"]), 3),
                                             _vs[2]]
                            elif _vs[1] is None:      # 用点云柱自带的高度
                                _sy = _vs[0], None
                                _seed_use = next((s for s in _seeds if abs(s[0] - _vs[0]) < 0.05), _seeds[0])
                            else:
                                _seed_use = [_vs[0], round(_gy + float(_pl["dy"]), 3), _vs[2]]
                            seed_str_use = ",".join(str(v) for v in _seed_use)
                            _cleanup_voxel(home)
                            js, _bn = _voxel_paths(home)
                            _extra = list(_extra_box)
                            _opacity = _pl.get("opacity") or str(o["voxel_opacity"])
                            if _pl.get("cluster", o.get("filter_cluster", True)):
                                # ★★ 2026-11-04（一次性成功的关键修复）：显式给 res,op,min。
                                #   官方默认 `--filter-cluster` = 1.0,0.999,0.1 —— op=0.999 只保留
                                #   "几乎全不透"的点，实地/浅色地面被排除 ⇒ 只剩 seed 所在的小簇
                                #   （冰河期实测：产物 3.9×6.7m，仅占模型占地 9%；另一 seed 直接
                                #   seed_outside）。把聚类阈值与体素化阈值对齐（op=voxel_opacity）
                                #   才能把整层地面留在同一簇里。
                                _extra += ["--filter-cluster", f"1.0,{_opacity},0.1"]
                            if _pl.get("fill"):
                                _extra += list(_pl["fill"])
                            args = _splat_transform_cmd() + [
                                str(round_src), str(js),
                                # ★ 先烘焙「模型朝向」再谈 filter-box / seed：CLI 在**网格系**
                                #   里解释这两个参数，烘焙后网格系 == 引擎世界系（见 _display_transform）。
                                *tf["cli"],
                                "--seed-pos", seed_str_use,
                                "--voxel-size", str(o["voxel_size"]),
                                "--voxel-opacity", str(_opacity),
                                "--voxel-carve", str(_pl.get("carve") or carve),
                                *_extra,
                            ]
                            pct = min(92, 20 + int(60 * attempts / max(1, _budget)))
                            _label = f"{_pl['label']}"
                            msg = (f"体素化中（{round_label} · 第 {attempts} 次：{_label}，"
                                   f"seed={seed_str_use}）...")
                            await _state("running", pct, msg)
                            last_state.update(pct=pct, msg=msg)
                            if _is_cancelled():
                                last_err = "任务已取消（用户手动停止）"
                                cancelled_by_user = True
                                break
                            logger.info(f"[collision] {task_id} 尝试#{attempts}({_label}) "
                                        f"seed={seed_str_use}: {' '.join(args)}")
                            _diag(task_id, f"尝试#{attempts} [{_label}] seed={seed_str_use} :: {' '.join(args)}")
                            try:
                                out = await _run_cli_capture(
                                    args, timeout_sec, cpu_fallback=False, task_id=task_id, stall_sec=300,
                                )
                            except Exception as e:  # noqa: BLE001
                                last_err = str(e)[:300]
                                logger.warning(f"[collision] {task_id} 尝试#{attempts}失败: {last_err}")
                                _diag(task_id, f"尝试#{attempts} 失败: {last_err}")
                                if ("卡死" in last_err or "stall" in last_err.lower()
                                        or "-999" in last_err or "DEVICE_HUNG" in last_err.upper()):
                                    gpu_hung = True
                                    break
                                continue
                            _stats = _parse_voxel_stats(out)
                            _ok2, _why = await asyncio.to_thread(_validate_voxel, home)
                            _wq: dict = {}      # 放这里显式初始化，避免引用上一次迭代的旧值
                            _geo: dict = {}
                            _geo_ok = False
                            # ★ 官方判据：carve 必须真的挖出空间（mixed leaves > 0 且 seed 未越界）
                            if _ok2 and (_stats.get("seed_outside") or _stats.get("carve_skipped")):
                                _ok2 = False
                                _why = "seed 落在实体/网格外，carve 未挖出可走空间（换 seed/方案重试）"
                            elif _ok2 and _stats.get("mixed_leaves") == 0:
                                _ok2 = False
                                _why = "carve 输出为空（mixed leaves=0）"
                            # ★ 密度判据（本轮审查核心）：网格被空域撑爆时密度会掉到 0.03%，
                            #   可用样本是 0.20%~0.55%。不达标就换下一个方案（fill 策略/seed）。
                            if _ok2:
                                _wq = await asyncio.to_thread(check_walk_quality, home)
                                _dens = (_wq.get("metrics") or {}).get("node_density")
                                if _dens is not None and _dens < WALK_LIMITS["min_node_density"]:
                                    _ok2 = False
                                    _why = (f"节点密度 {_dens * 100:.3f}% 过低"
                                            f"（可用区间 0.20%~0.55%）⇒ 网格稀疏、难立足")
                                    logger.info(f"[collision] {task_id} 尝试#{attempts} 因密度不足放弃，"
                                                f"换下一方案")
                            if _ok2:
                                # ★ 几何验收门（2026-10-31）：体积/密度全绿 ≠ 站得起来。
                                #   实测刘祠堂背：密度达标、指标全过，但海报镜头那一列从 -2m 到
                                #   13m 全实心（floor-fill 3.45 只在 XZ 膨胀，把街道填死），切行走
                                #   被引擎搬到 57m 外。这里按海报镜头做几何验收，不达标就换下一档。
                                _geo = await asyncio.to_thread(check_walk_geometry, home, _cam, None,
                                                               _auto_size)
                                _geo_ok = bool(_geo.get("ok"))
                                _gm = _geo.get("metrics") or {}
                                # 偏差距离：镜头列正下方站得住 = 0；就近落点(mm)取落点距离；
                                # 完全站不住取最近可站点距离。阶梯按"偏差最小"择优，故 0 < 就近落点 < 无。
                                _cam_col = _gm.get("camera_column") or {}
                                _reloc = _cam_col.get("relocated_m")
                                _floor_ok = _cam_col.get("floor_y") is not None
                                if _floor_ok and not _reloc:
                                    _geo_dist = 0.0
                                elif _reloc is not None:
                                    _geo_dist = float(_reloc)
                                else:
                                    _geo_dist = float(
                                        (_gm.get("nearest_standable") or {}).get("dist") or 999.0)
                                if not _gm.get("camera_in_grid", True) \
                                        or float(_gm.get("range_ratio") or 1.0) > _GRID_RANGE_MAX:
                                    _geo_dist = 999.0     # 不可信产物不参与"偏差最小"评比
                                if not _geo_ok:
                                    _diag(task_id, f"尝试#{attempts}({_label}) 几何验收不达标："
                                                   + "；".join(_geo.get("issues") or [])
                                                   + f"｜镜头列={(_geo.get('metrics') or {}).get('camera_column')}",
                                          level="warn")
                            if _ok2:
                                # ★ 保留"最优产物"：几何验收通过优先，其次密度。
                                #   达到"优秀线"(0.20%)且几何合格立即收工；否则先暂存，
                                #   继续试下一个方案，最后用最好的那份。
                                _dens_now = float((_wq.get("metrics") or {}).get("node_density") or 0)
                                _via_now = f"{_label}" + ("" if round_label == "原始源" else "(预处理)")
                                _best.setdefault("plan", {})
                                if (int(_geo_ok), -round(_geo_dist, 1), _dens_now) > \
                                        (int(_best.get("geo") or False),
                                         -round(float(_best.get("dist") or 999.0), 1), _best["dens"]):
                                    try:
                                        _stash = (norm_dir or (home / '.stash'))
                                        _stash.mkdir(parents=True, exist_ok=True)
                                        for _f2 in _voxel_paths(home):
                                            if _f2.exists():
                                                shutil.copy2(_f2, _stash / _f2.name)
                                        _best.update(dens=_dens_now, geo=_geo_ok, dist=_geo_dist,
                                                     files=_stash, label=_via_now,
                                                     seed=seed_str_use, plan=dict(_pl))
                                    except Exception:  # noqa: BLE001
                                        _best.update(dens=_dens_now, geo=_geo_ok, dist=_geo_dist,
                                                     files=None, label=_via_now, seed=seed_str_use)
                                # ★★ 2026-11-04（解决"被 9 分钟预算打断仍在第 8 档"）：
                                #   旧逻辑只在密度≥0.20%（"优秀线"）时才即断定稿，否则暂存后继续
                                #   把**剩下所有补全档**都试一遍。但补全档恰恰最容易失败（walk_area
                                #   只有 3~4m²），且弱 GPU（0.14m 体素）根本到不了 0.20%——冰河期
                                #   最好的产物仅 0.13%，于是白白跑满 9 档、~380s 才用暂存产物收尾。
                                #   碰撞体是**看不见的几何**，"可不可用"由几何验收门（覆盖/范围/
                                #   walk_area≥30m²/机位可站或就近落点）决定；密度只影响网格松紧。
                                #   故改为：几何合格 + 密度达**可用下限**(min_node_density 0.05%)
                                #   即定稿，不再为追求 0.20% 而空烧预算。已达 0.20% 的老口径仍更优，
                                #   但不再是"必须"。
                                if _geo_ok and _dens_now >= WALK_LIMITS["min_node_density"]:
                                    via = _via_now
                                    used_plan = dict(_pl)
                                    seed_str = seed_str_use
                                    ok = True
                                    logger.info(f"[collision] {task_id} ✅ 定稿（{via}，seed={seed_str_use}，"
                                                f"密度 {_dens_now * 100:.2f}%，"
                                                f"mixed leaves={_stats.get('mixed_leaves')}）")
                                    _diag(task_id, f"✅ 定稿：{via} seed={seed_str_use} "
                                                   f"密度={_dens_now * 100:.2f}% "
                                                   f"mixed_leaves={_stats.get('mixed_leaves')} "
                                                   f"depth={_stats.get('depth')}")
                                    break
                                logger.info(f"[collision] {task_id} 尝试#{attempts}({_label}) 合格但密度 "
                                            f"{_dens_now * 100:.2f}% 未达优秀线，暂存后换下一档方案")
                                last_err = _why
                                _passed_validation = True     # 合格 ⇒ 本方案不必再换 seed，直接换方案
                                break
                            last_err = _why
                            logger.warning(f"[collision] {task_id} 尝试#{attempts}({_label})不合格: {_why}")
                            _diag(task_id, f"尝试#{attempts} 不合格: {_why}"
                                           f"（CLI: mixed_leaves={_stats.get('mixed_leaves')} "
                                           f"depth={_stats.get('depth')} seed_outside={_stats.get('seed_outside')}）",
                                  level="warn")
                        if ok or cancelled_by_user:
                            break
                    if ok or cancelled_by_user:
                        break
                    # 本轮（预处理/原始源）走完仍无"优秀"方案：若有暂存的最优产物就直接用
                    if _best["files"] is not None and not cancelled_by_user:
                        try:
                            for _f2 in _voxel_paths(home):
                                _src2 = _best["files"] / _f2.name
                                if _src2.exists():
                                    _f2.parent.mkdir(parents=True, exist_ok=True)
                                    shutil.copy2(_src2, _f2)
                            via = _best["label"]
                            used_plan = dict(_best.get("plan") or {})
                            seed_str = _best.get("seed") or seed_str
                            ok = True
                            logger.info(f"[collision] {task_id} ✅ 采用最优暂存产物（{via}，"
                                        f"密度 {_best['dens'] * 100:.2f}%，"
                                        f"几何验收={'通过' if _best.get('geo') else '未通过'}）")
                            _diag(task_id, f"✅ 采用最优暂存产物：{via} 密度={_best['dens'] * 100:.2f}%"
                                           f" 几何验收={'通过' if _best.get('geo') else '未通过（行走会受限）'}",
                                  level="info" if _best.get("geo") else "warn")
                        except Exception as _e2:  # noqa: BLE001
                            logger.warning(f"[collision] {task_id} 暂存产物恢复失败: {_e2}")
                    if ok or gpu_hung:
                        break
            finally:
                beat_task.cancel()      # 心跳任务与主流程同生共死
    except Exception as e:  # noqa: BLE001
        last_err = str(e)[:300]
        logger.warning(f"[collision] {task_id} 执行异常: {last_err}")
    finally:
        # 「最优暂存产物」的落点在 norm_dir 为 None 时是模型目录里的 .stash/（home/.stash）。
        # 此前用完不删 ⇒ 每个跑过多方案重试的模型目录里永久留一份 scene.voxel.* 副本（≤4MB/个，
        # 用户在文件管理器里看到的就是"模型目录里多出个 .stash"）。此处无论成败都清掉。
        try:
            _stash_dir = home / '.stash'
            if _stash_dir.is_dir():
                shutil.rmtree(_stash_dir, ignore_errors=True)
        except OSError:
            pass
        # 临时 PLY 可能几百 MB，成功/失败都清掉；若兜底用了模型内 .norm_<task> 目录，连目录一起删
        try:
            if norm_dir is not None and norm_dir.exists():
                shutil.rmtree(norm_dir, ignore_errors=True)
                if norm_dir.parent.name.startswith("collision_norm"):
                    try:
                        norm_dir.parent.rmdir()
                    except OSError:
                        pass
        except OSError:
            pass

    if not ok:
        # 清理残次产物，并把备份回滚（已有可用碰撞体不能因为一次失败重建而丢失）
        _cleanup_voxel(home)
        _restore_voxel(saved)
        if cancelled_by_user or "已取消" in (last_err or ""):
            try:
                from app.api.v1.model_convert import _CANCELLED_TASKS
                _CANCELLED_TASKS.discard(task_id)     # 取消标记用掉即清
            except Exception as _e:  # noqa: BLE001
                logger.warning(f"[collision] {task_id} 取消标记未清除（下次重试可能被误判为用户停止）: {type(_e).__name__}: {_e}")
            await _state("failed", 0, "碰撞体生成已取消（用户手动停止）；已有产物已回滚")
            logger.info(f"[collision] {task_id} 已按用户取消结束")
            _diag(task_id, "⛔ 用户取消（已回滚产物）", level="warn")
            return False
        _hint = ("（GPU 卡死：体素化 5 分钟无输出已被看门狗终止，剩余跳数与归一化重试已跳过。"
                 "建议先重启显卡驱动/释放显存后重试，或把体素边长调大（如 0.08）降低负载）"
                 if gpu_hung else
                 # 竖直轴判定失败是"模型朝向没调正"，不是算力/显存问题 ⇒ 不给 GPU 提示
                 "" if up_axis_abort else _gpu_hint(last_err))
        # ★ 失败也要留痕：错误 + 尝试次数 + 建议 + 日志路径（用户能自助排查）
        _diag(task_id, f"❌ 失败（尝试 {total_attempts} 次）：{last_err or '未知原因'}{_hint}",
              level="error")
        try:
            _diag(task_id, f"诊断日志: {diag_path(task_id)}")
        except Exception:  # noqa: BLE001
            pass
        # ★ 2026-11-04：last_err 来自共用 CLI 包装，里面带着「LOD 组装禁用 CPU 兜底」的措辞，
        #   放到碰撞体上会误导（体素化是 GPU-only，压根没有 CPU 路径）。这里剥掉并补正确说明。
        _le = (last_err or '未知原因').replace("（LOD 组装禁用 CPU 兜底，WARP 小时级必超时）", "")
        if any(k in _le for k in ("DEVICE_HUNG", "设备丢失", "device lost", "0x887A0006")):
            _le += "（体素化是官方 GPU-only 特性，无 CPU 兜底；已自动放宽体素重试，仍失败请再放宽体素或换 GPU）"
        # ★ 2026-11-04 经验复盘：几何验收失败（尤其"可走地面高度分散/走通面积过小/孤岛"）不是
        #   "参数没调对"能反复重试解决的——根因是当前体素粒度下源点云没有"连续室内地面"
        #   （可站面落在展品顶/台座/噪声碎面上）。给出可执行方向，避免用户反复重建白烧。
        if any(k in _le for k in ("可走地面高度分散", "能走通的面积", "小孤岛", "只覆盖模型占地")):
            _le += ("（诊断：该模型在当前体素粒度下缺『连续室内地面』——可站面多落在展品顶/台座/碎面上，"
                    "不是参数没调对。解决方向：①调大『百万体素上限』用更细体素（如 ≤0.08m，需更强 GPU）；"
                    "②或采集端补拍连续地面。否则只会反复重建成同样的不可用产物）")
        await _state(
            "failed", 0,
            f"碰撞体生成失败【源 {plan['kind']}｜{('约 %s 点' % format(est, ',')) if est else '点数未知'}"
            f"｜通道 {plan['mode']}】：{_le}{_hint}",
        )
        return False

    _retain_backup(saved)

    # 成功：回写探针结果（url/尺寸/生成时间），不改 model_url/format
    from app.utils.model_path import detect_collision_url
    from app.services.auto_convert import _update_model_row

    url = detect_collision_url(rel)
    hz = _voxel_horizontal(_voxel_paths(home)[0])
    js, bn = _voxel_paths(home)
    try:
        size_bytes = js.stat().st_size + bn.stat().st_size
    except OSError:
        size_bytes = 0
    duration_sec = round(time.time() - t0, 1)
    # ★ 行走可用性自检 + 几何验收门（统一走 walk_verdict，与事后复审 /reaudit-collision 同口径）
    #   不达标 → metadata.walk_ok=False，界面提示重建；结论随 metadata 落库，界面能看到具体原因
    # ★ 2026-11-20：主区域裁剪后，验收的「占地覆盖/可走占比」必须按**裁剪盒**算，
    #   否则 78×111m 的主区域相对 200×232m 整包会被误判成"只覆盖 39% ⇒ 孤岛"。
    _wv_size = _clip_size or _auto_size
    walk_check = await asyncio.to_thread(walk_verdict, home, _cam, _wv_size)
    # ★ 地面判定自证（回答"怎么判地面/模型在 y<0 之下能否判"）：网格相对、负Y照常判，写进诊断日志。
    try:
        _diag(task_id, floor_diag_line(home, _cam, _wv_size, check=walk_check))
    except Exception:  # noqa: BLE001
        pass
    # ★ 范围自检：碰撞体 sceneBounds 不该远大于模型自身包围盒（大到 2.5 倍以上说明离群点没裁掉，
    #   引擎会在稀疏巨型网格里找不到立足点 ⇒ 进得去走不了，实测丽水莲都 300m 高即为此）
    try:
        if b_lo is not None and b_hi is not None:
            _vj = _read_json(js) or {}
            # ★ 用 gridBounds（引擎真正吃进去的网格范围），不用 sceneBounds：
            #   sceneBounds 是**裁剪前**源点云的范围，--filter-box 裁掉离群点后它仍然很大，
            #   拿它当分子会把正常产物判成"2.5 倍、离群点未裁"（实测刘祠堂背：网格 46×20×201m
            #   已裁干净，sceneBounds 仍是 55×29×207m）。
            _sb = _vj.get("gridBounds") or {}
            if _sb.get("min") and _sb.get("max"):
                _vsz = [abs(float(_sb["max"][i]) - float(_sb["min"][i])) for i in range(3)]
                _msz = [abs(float(b_hi[i]) - float(b_lo[i])) for i in range(3)]
                _ratio = max(_vsz[i] / max(0.05, _msz[i]) for i in range(3))
                if _ratio > 2.5:
                    walk_check.setdefault("issues", []).append(
                        f"碰撞体范围是模型的 {_ratio:.1f} 倍"
                        f"（{_vsz[0]:.0f}×{_vsz[1]:.0f}×{_vsz[2]:.0f}m vs "
                        f"{_msz[0]:.1f}×{_msz[1]:.1f}×{_msz[2]:.1f}m），疑似离群点未裁掉 ⇒ 行走可能不可控")
                    walk_check["ok"] = False
    except Exception as _e:  # noqa: BLE001
        logger.warning(f"[collision] {task_id} 范围自检未能执行（离群点未裁的残次产物可能因此被放行）: {type(_e).__name__}: {_e}")
    # ★ 目录整洁自检：生成后核对只新增了 2 个产物文件（不删除、只告警 + 记录，防"模型目录被污染"）
    stray_files: list = []
    try:
        _after_files = {p.name for p in home.iterdir()}
        _expected_new = {"scene.voxel.json", "scene.voxel.bin",
                         "scene.voxel.json.colbak", "scene.voxel.bin.colbak"}
        stray_files = sorted(_after_files - _before_files - _expected_new)
        if stray_files:
            logger.warning(f"[collision] {task_id} 生成后模型目录出现意外文件: {stray_files}")
    except OSError:
        pass

    # 源文件相对路径（便于排障：确认走的是「PLY 快路径」还是「索引慢路径」）
    try:
        from app.utils.model_path import get_models_root as _gmr
        src_used = str(src.relative_to(_gmr())).replace("\\", "/")
    except Exception:  # noqa: BLE001
        src_used = str(src)

    def apply(row):
        # ★ 必须拷一份新 dict：Column(JSON) 没有 MutableDict 变更跟踪，
        #   原地改完再赋回同一对象 ⇒ SQLAlchemy 认为属性没变 ⇒ 不发 UPDATE，
        #   碰撞体元数据（has_collision/walk_ok/opts…）永远落不了库。
        meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        prev = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        walk_ok = bool(hz is None or (hz[0] >= MIN_WALK_HORIZONTAL and hz[1] >= MIN_WALK_HORIZONTAL))
        meta["collision"] = {
            **prev,
            "has_collision": True,
            "eligible": walk_ok,
            "reason": "ready" if walk_ok else "ready_but_small",
            "url": url,
            "horizontal": hz or prev.get("horizontal"),
            # ★ 2026-11-01：把本次用的世界系包围盒尺寸落库。几何验收门的「覆盖/范围」判据
            #   需要模型自身尺寸；不记下来，事后复审就没法判"产物是不是孤岛/是不是撑到 4 倍"。
            "size": list(_auto_size) if _auto_size else prev.get("size"),
            "size_bytes": size_bytes,
            "duration_sec": duration_sec,
            "fill_strategy": via,
            "source_used": src_used,        # ★ 实际用的源（+ 快/慢类别见 source_kind）
            "source_kind": src_kind,
            "splats_in": est,               # ★ 源点数估算（None=读不出）
            "decimated_to": (dec_target if not direct else None),   # ★ 为提速降采样到的目标点数
            "path_mode": "direct" if direct else "preprocess",      # ★ 走的哪条通道
            "path_reason": plan.get("why", ""),                     # ★ 为什么选这条通道（可复盘）
            "opts": {k: v for k, v in o.items() if not k.startswith("_")},
            # ★ 本次**实际生效**的参数：界面用它区分「我填的」和「系统按这台模型算的」，
            #   并提供「按实际值锁定」一键把自动结果变成人工基线。
            "used": {
                "voxel_size": o.get("voxel_size"),
                "carve": (used_plan.get("carve") if used_plan else None)
                         or ",".join(str(v) for v in capsule_floor(o)),
                "opacity": used_plan.get("opacity") if used_plan else None,
                "fill": (used_plan.get("fill")[0] + " " + str(used_plan.get("fill")[1]))
                        if used_plan and used_plan.get("fill") else "none",
                "scene_type": scene_type,
                "voxel_budget": o.get("_voxel_budget"),
                "decimate": dec_target,
                "why": auto_voxel_note or "",
            },
            # ★ 本次把源烘进网格系（=引擎世界系）用的变换；改了「模型朝向」后这个值会变，
            #   界面据此判断产物是否还和当前朝向一致
            "bake": {"euler": tf["euler"], "scale": tf["scale"], "pos": tf["pos"],
                     "cli": tf["cli"], "source": tf["source"]},
            "auto_voxel_note": auto_voxel_note,   # ★ 体素边长被自动放宽时的一句话说明（None=未调整）
            # ★ 2026-11-20：主区域统计/裁剪结果（界面"给你看数"：主区域多大、占整包多少、裁没裁）
            "auto_region": _core_summary or prev.get("auto_region"),
            "clip": _clip_applied or prev.get("clip"),
            "auto_retries": 0,              # ★ 生成成功 ⇒ 自动重试计数清零（下次中断还能自动重排）
            # ★ 行走可用性自检（引擎门槛 + 碰撞体质量），不达标时界面提示重建
            "walk_ok": walk_check.get("ok", True),
            "walk_issues": walk_check.get("issues") or [],
            "walk_metrics": walk_check.get("metrics") or {},
            "products": ["scene.voxel.json", "scene.voxel.bin"],   # ★ 产物清单（模型目录只该多这两个）
            "stray_files": stray_files,                            # ★ 意外新增文件（应为空，非空即告警）
            "generated_at": _now_iso(),
        }
        row.metadata_json = meta

    await _update_model_row(model_id, apply)
    _walk_bad = walk_check.get("issues") or []
    # ★ 如实自证：机位列正下方站不住、但在引擎 5m 就近落点半径内时，产物是合格的，
    #   但要让用户知道"切行走会就近落点约 X 米"，而不是误以为零偏差。
    _reloc_m = ((walk_check.get("metrics") or {}).get("camera_column") or {}).get("relocated_m")
    _reloc_note = (f"｜切行走就近落点 {_reloc_m:.1f}m（机位正下方无地面，引擎 5m 内自动落点）"
                   if _reloc_m else "")
    await _state(
        "completed", 100,
        f"碰撞体生成完成（源 {src.name}［{src_kind}］，{via} 策略，体素 {o['voxel_size']}m，"
        f"{'水平 ' + '×'.join(str(v) for v in hz) + 'm，' if hz else ''}"
        f"{size_bytes // 1024}KB，耗时 {duration_sec}s）"
        + (f"｜{_upright_note}" if _upright_note else "")
        + _reloc_note
        + (f"｜⚠ 行走自检不达标：{'；'.join(_walk_bad)}" if _walk_bad else "｜行走自检通过"),
        output_path=str(js),
        file_size=f"{max(1, size_bytes // 1024)}KB",
    )
    if _walk_bad:
        logger.warning(f"[collision] {task_id} 行走自检不达标: {'；'.join(_walk_bad)}"
                       f"（建议体素边长 {suggest_voxel_for(probe.get('size'))}m 或提高体素预算后重建）")
    # ★ 完成也留痕：产物路径/体积/自检指标（便于事后核对"目录里该有的文件"）
    try:
        _m = walk_check.get("metrics") or {}
        _dens_pct = round(float(_m.get("node_density") or 0) * 100, 3)
        _diag(task_id,
              f"完成：产物={js.name}+{bn.name} 体积={size_bytes / 1024:.0f}KB 耗时={duration_sec}s "
              f"体素={o['voxel_size']}m 策略={via} 网格体素={_m.get('voxels')} 节点={_m.get('nodes')} "
              f"密度={_dens_pct}% 自检={'通过' if not _walk_bad else '不达标：' + '；'.join(_walk_bad)}")
    except Exception:  # noqa: BLE001
        pass
    # ★★ 2026-11-04 修正：返回"是否真正达标"，而非"是否产出了文件"。
    #   原实现无论 walk 门是否通过都 return True ⇒ run_collision_batch 误判成功、**跳过混合/房间兜底**，
    #   导致"能站但走不通/选错簇小孤岛"这类产物被留在库里（假达标）。改为门不过返回 False，
    #   让批处理按既定策略自动兜底（混合→房间），兜底仍不过则如实留失败状态。
    return not bool(_walk_bad)


# ==================== C. 批次 ====================
# 队列闸门（2026-10-30 P2）：让管理员随时「暂停/继续」碰撞体批量，进一步保证不影响电脑性能。
#   生效点是「两个模型之间」——已在跑的 splat-transform 不会被腰斩（中途杀掉=白烧 GPU）。
_QUEUE = {"paused": False, "paused_at": "", "reason": ""}


def set_queue_paused(paused: bool, reason: str = "") -> dict:
    _QUEUE["paused"] = bool(paused)
    _QUEUE["paused_at"] = _now_iso() if paused else ""
    _QUEUE["reason"] = reason if paused else ""
    logger.info(f"[collision] 队列{'暂停' if paused else '继续'}（{reason or '手动'}）")
    return queue_state()


def queue_state() -> dict:
    return {
        "paused": _QUEUE["paused"],
        "paused_at": _QUEUE["paused_at"],
        "reason": _QUEUE["reason"],
        "gap_sec": TASK_GAP_SEC,
        "auto_build": _auto_build_enabled(),
        "auto_delay_sec": AUTO_BUILD_DELAY_SEC,
    }


async def _await_queue_resume(batch_id: str, current: str) -> None:
    """队列暂停期间原地等待（不占 CPU、不碰 GPU），每 3s 回写一次 paused 状态。"""
    if not _QUEUE["paused"]:
        return
    _mark(batch_id, status="paused", current=current)
    while _QUEUE["paused"]:
        await asyncio.sleep(3)
    _mark(batch_id, status="running")


_BATCH_PERSIST_WARNED = False


def _batch_state_file() -> Optional[Path]:
    """批次状态落盘：**单个** JSON 文件（不建目录，也不放在 models/converted 里）。

    ★ 2026-10-30 用户口径：模型目录/转换目录都不要多出东西。批次进度只是 UI 状态，
      放到项目根的 logs/ 下（与运行日志同处），跨重启可见、不污染模型库。
    """
    try:
        from app.utils.model_path import get_project_root
        d = get_project_root() / "logs"
        d.mkdir(parents=True, exist_ok=True)
        return d / ".collision-batches.json"
    except Exception:  # noqa: BLE001
        return None


def _read_batches_disk() -> dict:
    p = _batch_state_file()
    if p is None:
        return {}
    data = _read_json(p)
    return data if isinstance(data, dict) else {}


def _mark(batch_id: str, **kw) -> None:
    global _BATCH_PERSIST_WARNED
    st = COLLISION_BATCHES.setdefault(batch_id, {
        "batch_id": batch_id, "status": "running", "total": 0, "done": 0,
        "skipped": 0, "failed": 0, "current": "", "last_error": "", "summary": "",
    })
    st.update(kw)
    st["updated_at"] = _now_iso()
    p = _batch_state_file()
    if p is None:
        return
    try:
        disk = _read_batches_disk()
        disk[batch_id] = st
        # 只保留最近 20 条，防文件无限增长
        if len(disk) > 20:
            keep = sorted(disk.items(), key=lambda kv: kv[1].get("updated_at", ""), reverse=True)[:20]
            disk = dict(keep)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(disk, ensure_ascii=False), encoding="utf-8")
    except OSError as e:
        if not _BATCH_PERSIST_WARNED:
            _BATCH_PERSIST_WARNED = True
            logger.warning(f"[collision] 批次状态落盘失败（将退化为仅内存态）: {e}")


async def _read_task_message(task_id: str) -> str:
    """读 ConvertTask 的 message（用于判断失败是否 GPU 卡死 → 决定要不要自愈重跑）。"""
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker as _asm
        from app.models.convert_task import ConvertTask as _CT
        async with _asm() as db:
            m = (await db.execute(_sel(_CT.message).where(_CT.id == task_id))).scalar_one_or_none()
        return str(m or "")
    except Exception:  # noqa: BLE001
        return ""


async def _read_model_url(model_id: str) -> Optional[str]:
    """读模型当前的 model_url（排队期间可能被 LOD/流式转换改写，开跑前需复核）。"""
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker as _asm
        from app.models.model import Model3D as _M
        async with _asm() as db:
            row = (await db.execute(_sel(_M).where(_M.id == model_id))).scalar_one_or_none()
            return (row.model_url or "") if row is not None else None
    except Exception:  # noqa: BLE001
        return None


def pick_floor_world_y(world_ys, xlo, xhi, zlo, zhi, xs, zs, cam_y=None,
                       pct: float = 2.0, bin_m: float = 0.1):
    """从点云里挑"室内地面"的高度 —— room 专用（hybrid 有自己的行内实现 + 轴向守卫）。

    ★ 入参必须是**世界/网格系**坐标（与 `walk_verdict`、`--filter-box`、机位同一把尺子）：
      旧写法直接吃文件系 y 并按 `世界 y = −文件 y` 取反，那是 2026-10-31 世界系烘焙之前
      的镜像假设。实测《千年处州入画来》：源是 Z-up（文件最平轴=Z，IQR=[24.2, 27.1, 1.2]）
      且设过「模型朝向」(97.3°, -84.3°, 173.3°)，取反假设彻底失效 ⇒ 地面估到 1.905m，
      而画面地面在 0.37m ⇒ 合成地板比真地面高 1.4m，机位反而在地板下方 0.56m（切行走必悬空）。
      主分支早已用 `_to_world` 搬 filter-box/seed，这两条合成地面通道是最后没换尺子的。

    规则（2026-11-06，取代"取不高于机位+0.5 的最高密集层"）：
      ① 候选 = y 计数 ≥ 峰值 50% 的层（先筛"确有东西"的水平面）；
      ② 有相机时只保留 **低于机位 0.2m 以上** 的层（地板不可能齐眼高）；
      ③ 在候选里按 **XZ 覆盖格数** 取最大者 —— 地面是"一整片水平面"，
         而墙/展柜的齐眼高带虽然点更多，却只覆盖一条线。
      ★ 为什么必须换：实测丽水摄影 地面 y=0.34 覆盖 63%，而 1.74~2.44 的墙带覆盖仅 22~23%
        但**点数更多** ⇒ 旧规则选到墙带，站高只剩 0.13m（相机几乎贴地）；千年处州同样
        由覆盖度才能稳定选中 0.3~0.6m 的那块地板。
      ★ 为什么不能用"全局最密层"：最密层可能是地板**板底**、台座带或天花板沉积
        （实测冰河期选到 -0.105m 的板底 / 继承 -0.4m 的旧值 ⇒ 人一站就陷进地里）。
    """
    import numpy as np

    m = (xs >= xlo) & (xs <= xhi) & (zs >= zlo) & (zs <= zhi)
    yv = np.asarray(world_ys)[m]
    if yv.size < 200:
        return None
    xv, zv = np.asarray(xs)[m], np.asarray(zs)[m]
    bins = np.arange(float(yv.min()), float(yv.max()) + bin_m, bin_m)
    cnt, _ = np.histogram(yv, bins=bins)
    mx = int(cnt.max()) if cnt.size else 0
    if not mx:
        return None
    ci = np.clip(np.digitize(yv, bins) - 1, 0, len(cnt) - 1)
    # 覆盖格：按点云实际占地切成 ~60×60 的格（不硬编码米数，场景大小无关）
    _span_x = max(1e-6, float(xhi) - float(xlo))
    _span_z = max(1e-6, float(zhi) - float(zlo))
    _cell = max(0.25, max(_span_x, _span_z) / 60.0)
    gx = np.floor((xv - float(xlo)) / _cell).astype(np.int64)
    gz = np.floor((zv - float(zlo)) / _cell).astype(np.int64)
    _key = gx * 100003 + gz
    cand_idx = [k for k in range(len(cnt)) if cnt[k] >= 0.5 * mx]
    if cam_y is not None:
        under = [k for k in cand_idx if float(bins[k]) <= float(cam_y) - 0.2]
        cand_idx = under or cand_idx          # 没有低于机位的层 ⇒ 保持原候选（由站高闸门兜底）
    best_k, best_cov = None, -1
    for k in cand_idx:
        cov = int(np.unique(_key[ci == k]).size)
        if cov > best_cov or (cov == best_cov and cnt[k] > cnt[best_k]):
            best_k, best_cov = k, cov
    if best_k is None:
        return None
    return round(float(bins[best_k]), 3)


async def _source_world_arrays(model_id: str, home: Path, murl: str,
                               extra_urls: tuple = ()) -> Optional[dict]:
    """解码/抽样**当前源点云**并搬到世界系，返回 {xs, ys, zs, cam}（numpy 数组）。

    room 分支的地面估计与主区域统计共用这一次解码（避免同一份源解两遍）。
    ★ 2026-11-05 逻辑修复⑬：地面高的真源只能是点云，不能用「现网格」反推
      （房间产物内部是空的，最密层就是它自己铺的地板 ⇒ 错值会被"幂等"沿用永远修不回来）。
    """
    import tempfile as _tf

    import numpy as np

    src = _pick_source(home, murl, extra_urls, model_id)
    # ★ 2026-11-05：优先 `_lod_tmp/*_morton.ply`（与前台同口径、可流式抽稀，秒级）；
    #   `_pick_source` 对 >2GB 的 morton 有护栏会退到 lod-meta（整树解码 5~8 分钟），
    #   而这里只需要 y 分布，流式抽样完全够用 ⇒ 不让"估地面"变成慢路径。
    _td = home / "_lod_tmp"
    if _td.is_dir():
        for _mp in sorted(_td.glob("*_morton.ply")):
            if _mp.is_file():
                src = _mp
                break
    if src is None:
        return None
    cam = await _saved_camera(model_id)
    work = Path(_tf.mkdtemp(prefix="floorest_"))
    ply = None
    try:
        if src.suffix.lower() == ".ply" and src.is_file() and src.stat().st_size > 1_500_000_000:
            ply = _stream_decimate_ply(src, work / "f.ply", DECIMATE_TARGET)
        if ply is None:
            ply = await _normalize_to_ply(src, work, f"floorest-{model_id[:8]}", 900, DECIMATE_TARGET)
        if ply is None:
            return None
        raw = ply.read_bytes()
        hi = raw.find(b"end_header") + len(b"end_header")
        while raw[hi:hi + 1] in (b"\r", b"\n"):
            hi += 1
        lines = raw[:hi].decode("ascii", "replace").splitlines()
        nv = int([l for l in lines if l.startswith("element vertex")][0].split()[-1])
        props = [l.split()[2] for l in lines if l.startswith("property float ")]
        if not props or any(p not in props for p in ("x", "y", "z")):
            return None
        recw = len(props)
        a = np.frombuffer(raw[hi:hi + nv * recw * 4], dtype="<f4").reshape(nv, recw)
        _ix, _iy, _iz = (props.index("x"), props.index("y"), props.index("z"))
        # ★ 搬到世界/网格系再估地面（`_to_world` = 引擎实体变换，与主分支 filter-box/seed 同一把尺子）。
        #   直接在文件系估会把「模型朝向」和源轴向（Z-up/X-up）整个丢掉 ⇒ 地面高算成 1.9m 这类
        #   与画面差 1.4m 的错值，机位反落在合成地板下方。采样封顶 20 万点：纯 python 循环，
        #   分布判据只需要样本量足够，不需要全点。
        tf = await _display_transform(model_id)
        _step = max(1, nv // 200_000)
        _samp = [(float(q[_ix]), float(q[_iy]), float(q[_iz])) for q in a[::_step]]
        _w = _to_world(_samp, tf)
        if not _w:
            return None
        _wa = np.asarray(_w, dtype="<f4")
        return {"xs": _wa[:, 0], "ys": _wa[:, 1], "zs": _wa[:, 2], "cam": cam,
                "points": _w}
    except Exception as e:  # noqa: BLE001 —— 估不到就退回原路径，不阻断生成
        logger.warning(f"[collision] {model_id} 源点云采样失败: {str(e)[:120]}")
        return None


async def estimate_source_floor_y(model_id: str, home: Path, murl: str,
                                  extra_urls: tuple = (), pct: float = 2.0) -> Optional[float]:
    """从**当前源点云**估室内地面（世界 y）。"""
    import numpy as np

    s = await _source_world_arrays(model_id, home, murl, extra_urls)
    if not s:
        return None
    xs, ys, zs = s["xs"], s["ys"], s["zs"]
    try:
        xlo, xhi = np.percentile(xs, [pct, 100 - pct])
        zlo, zhi = np.percentile(zs, [pct, 100 - pct])
        cam = s.get("cam")
        return pick_floor_world_y(ys, float(xlo), float(xhi), float(zlo), float(zhi),
                                  xs, zs, (cam[1] if cam else None), pct)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] {model_id} 源地面估计失败: {str(e)[:120]}")
        return None


async def run_collision_batch(batch_id: str, items: list) -> None:
    """串行跑一批（每个内部仍抢 _global_build_lock，与 LOD 建造排队）。

    ★ 2026-10-30 P2「不影响电脑性能」三道闸：
      ① 并发恒为 1（机器级锁）② 队列暂停在「两项之间」生效 ③ 项间强制空档 TASK_GAP_SEC。
    """
    total = len(items)
    done = failed = 0
    _mark(batch_id, status="running", total=total, done=0, failed=0, summary="")
    try:
        for idx, item in enumerate(items, start=1):
            model_id, home, rel, model_url, probe, name, extra_urls, opts = item
            current = f"[{idx}/{total}] {name}"
            _mark(batch_id, current=current)
            _diag(f"{TASK_PREFIX}{model_id[:8]}",
                  f"批次 {batch_id} 开始执行第 {idx}/{total} 项（{name}）")
            await _await_queue_resume(batch_id, current)   # ② 暂停点
            # ★ 2026-10-30：转换页「停止」要能真的跳过该项（原来只在锁里感知，排队的项还会跑）
            try:
                from app.api.v1.model_convert import _CANCELLED_TASKS
                _tid_now = f"{TASK_PREFIX}{model_id[:8]}"
                if _tid_now in _CANCELLED_TASKS:
                    _CANCELLED_TASKS.discard(_tid_now)
                    _INFLIGHT.discard(model_id)
                    failed += 1
                    logger.info(f"[collision] 批次 {batch_id} 跳过已取消任务: {name}")
                    _mark(batch_id, done=done, failed=failed)
                    continue
            except Exception as _e:  # noqa: BLE001
                logger.warning(f"[collision] 取消标记清理失败（残留标记会把下一次重试误杀，实测发生过）: {type(_e).__name__}: {_e}")
            if idx > 1 and TASK_GAP_SEC > 0:
                await asyncio.sleep(TASK_GAP_SEC)          # ③ 让路空档
            try:
                # ★ 2026-10-30 复核：排队期间 model_url 可能被 LOD/流式转换改写
                #   （尤其"共用目录 → 先转流式"的接力场景）。开跑前重新解析目录，
                #   否则产物会写到旧目录、前端 ?collision= 找不到。
                _home, _rel, _url = home, rel, model_url
                try:
                    _new_url = await _read_model_url(model_id)
                    if _new_url and _new_url != model_url:
                        _d2 = home_dir(model_id, _new_url)
                        _r2 = home_rel(model_id, _new_url)
                        if _d2 is not None and _r2 is not None:
                            _home, _rel, _url = _d2, _r2, _new_url
                            logger.info(f"[collision] {model_id} model_url 已变更，改用新目录: {_r2}")
                except Exception:  # noqa: BLE001
                    pass
                _ok = await _collision_task(model_id, _home, _rel, _url, probe,
                                            extra_urls=extra_urls, opts=opts, model_name=name)
                # ★★ 2026-11-04 自愈（用户诉求：碰撞失败不能就这么算了）：
                #   `.voxel.json` 是官方 **GPU-only** 特性（--help 明确 -g cpu 与 GPU-only 不兼容）
                #   ⇒ 体素化没有 CPU 兜底，单次 GPU 负载超 TDR 就必然失败（实测 2344 万体素跑
                #   149s 后 DEVICE_HUNG）。这里按「放宽体素边长 → 重跑」自愈最多 2 次
                #   （典型 0.15→0.22→0.33m），只减小网格规模；**不改模型、不改其他画质参数**。
                _esc = 0
                _opts_try = opts
                while not _ok and _esc < 2:
                    _why = await _read_task_message(f"{TASK_PREFIX}{model_id[:8]}")
                    if not _why or not any(k in _why for k in
                                           ("DEVICE_HUNG", "设备丢失", "device lost", "卡死", "0x887A0006")):
                        break
                    _vs = float((_opts_try or {}).get("voxel_size") or 0.05)
                    if _vs >= 0.45:
                        break
                    _esc += 1
                    _nv = round(min(0.45, max(_vs * 1.5, _vs + 0.05)), 3)
                    _opts_try = dict(_opts_try or {})
                    _opts_try["voxel_size"] = _nv
                    logger.warning(f"[collision] {model_id} 体素化 GPU 卡死 ⇒ 自愈第 {_esc} 次："
                                   f"体素 {_vs}m → {_nv}m 重跑（只降网格规模，不动画质参数）")
                    await asyncio.sleep(20)     # 等驱动自恢复（与 LOD 的 TDR 重试同口径）
                    _ok = await _collision_task(model_id, _home, _rel, _url, probe,
                                                extra_urls=extra_urls, opts=_opts_try, model_name=name)
                # ★★ 2026-11-04 更优兜底：常规 carve 失败时，**优先尝试混合**(真实几何+地板)；
                #   混合失败/不可低成本运行再走下方"合成房间"兜底。
                # ★★ 2026-11-06 放宽触发条件（修「室内展厅被直接降级为空壳房间 ⇒ 穿展墙/展品」）：
                #   旧判据只看「源后缀是否 PLY/单级 meta.json」⇒ LOD/流式模型的整场同口径源
                #   （_lod_tmp/*_morton.ply）与「carve 刚做过的解码缓存」都被误判为慢，直接跳过混合。
                #   现改为三选一「便宜才试」：快源 / 整场 morton 源 / 预处理缓存命中。
                #   只影响失败兜底路径，慢源仍旧不试（避免重复整场解码），故不会增加耗时风险。
                if (not _ok and not (opts or {}).get("room_mode") and not (opts or {}).get("hybrid_mode")
                        and bool((opts or {}).get("auto_room_fallback", True))):
                    try:
                        _try_src = _pick_source(_home, _url, extra_urls, model_id)
                    except Exception:  # noqa: BLE001
                        _try_src = None
                    _cheap, _cheap_why = _hybrid_source_is_cheap(_home, _try_src)
                    if not _cheap:
                        logger.info(f"[collision] {model_id} 跳过混合兜底（{_cheap_why}）："
                                    f"源={(_try_src.name if _try_src else 'none')}，直接评估合成房间")
                    if _cheap:
                        try:
                            logger.info(f"[collision] {model_id} 尝试混合兜底（{_cheap_why}）"
                                        f"：源={(_try_src.name if _try_src else 'none')}")
                            _mark(batch_id, current=f"{current} · 混合兜底")
                            from app.services.collision_convert import build_hybrid_collision as _hb
                            _rh = await _hb(model_id)
                            if _rh.get("ok"):
                                _ok = True
                                logger.info(f"[collision] {model_id} 常规失败 ⇒ 混合兜底成功：{_rh}")
                                try:
                                    from app.api.v1.model_convert import _upsert_db_record as _ups4
                                    await _ups4(
                                        f"{TASK_PREFIX}{model_id[:8]}", "completed", 100,
                                        f"常规失败→已用混合兜底（真实几何+地板，可走 {_rh.get('walk_area_m2')}m²）",
                                        file_name=f"碰撞体 · {name}" if name else f"碰撞体 · {model_id[:8]}",
                                        target_format=TARGET_FORMAT, model_id=model_id,
                                        output_path=str(_voxel_paths(_home)[0]) if _home else "",
                                    )
                                except Exception as _e:  # noqa: BLE001
                                    logger.warning(f"[collision] {model_id} 混合兜底已成功，但转换记录回写失败（界面可能仍停在失败/进行中）: {type(_e).__name__}: {_e}")
                            else:
                                logger.info(f"[collision] {model_id} 混合兜底未达标，转合成房间：{_rh.get('reason')}")
                        except Exception as _e:  # noqa: BLE001
                            logger.warning(f"[collision] {model_id} 混合兜底异常：{_e}")
                # ★★ 2026-11-04 自动兜底（默认开）：常规 carve 全部失败（含 TDR 自愈）时，
                #   自动改用「合成房间」保证产出可走进的碰撞体，避免"点了没产物"的死胡同。
                #   安全护栏：仅当模型**已有网格产物**（home 有 scene.voxel.json）时才自动兜底——
                #   此时房间占地取自真实既有网格(footprint 可信)；无网格的首生成失败不自动兜底，
                #   否则会按原始 bbox 造出可能失控的巨型房间（交由用户显式勾选 room_mode）。
                if (not _ok and not (opts or {}).get("room_mode")
                        and bool((opts or {}).get("auto_room_fallback", True))):
                    _has_grid = False
                    try:
                        _has_grid = _VoxelGrid.load(_home) is not None
                    except Exception:  # noqa: BLE001
                        _has_grid = False
                    if not _has_grid:
                        logger.info(f"[collision] {model_id} 常规失败但无既有网格(footprint 不可信) "
                                    f"⇒ 跳过自动合成房间兜底（可手动勾选 room_mode 并填 ground_y）")
                    else:
                        try:
                            _mark(batch_id, current=f"{current} · 合成房间兜底")
                            from app.services.collision_convert import build_room_collision as _rb
                            _r = await _rb(model_id)
                            if _r.get("ok"):
                                _ok = True
                                logger.info(f"[collision] {model_id} 常规 carve 失败 ⇒ 合成房间兜底成功：{_r}")
                                try:
                                    from app.api.v1.model_convert import _upsert_db_record as _ups3
                                    await _ups3(
                                        f"{TASK_PREFIX}{model_id[:8]}", "completed", 100,
                                        f"常规失败→已用合成房间兜底（可走 {_r.get('walk_area_m2')}m²，"
                                        f"连续性 {_r.get('continuity')}）；可手动重建成精确版",
                                        file_name=f"碰撞体 · {name}" if name else f"碰撞体 · {model_id[:8]}",
                                        target_format=TARGET_FORMAT, model_id=model_id,
                                        output_path=str(_voxel_paths(_home)[0]) if _home else "",
                                    )
                                except Exception as _e:  # noqa: BLE001
                                    logger.warning(f"[collision] {model_id} 合成房间兜底已成功，但转换记录回写失败（界面可能仍停在失败/进行中）: {type(_e).__name__}: {_e}")
                            else:
                                logger.warning(f"[collision] {model_id} 合成房间兜底未达标：{_r.get('reason')}")
                        except Exception as _e:  # noqa: BLE001
                            logger.warning(f"[collision] {model_id} 合成房间兜底异常：{_e}")
                if _ok:
                    done += 1
                else:
                    failed += 1
            except Exception as e:  # noqa: BLE001 —— 单个失败不影响批次
                failed += 1
                _mark(batch_id, last_error=str(e)[:200])
                logger.warning(f"[collision] 批次 {batch_id} 单项失败 {name}: {e}")
                # ★ 2026-10-30 闭环修复：异常退出也必须落 DB 状态，
                #   否则该行永远停在 queued（转换记录页显示"排队中"但实际没在跑）。
                try:
                    from app.api.v1.model_convert import _upsert_db_record as _upsert2
                    await _upsert2(
                        f"{TASK_PREFIX}{model_id[:8]}", "failed", 0,
                        f"执行异常：{str(e)[:150]}",
                        file_name=f"碰撞体 · {name}" if name else f"碰撞体 · {model_id[:8]}",
                        target_format=TARGET_FORMAT, model_id=model_id,
                        output_path=str(_voxel_paths(_home)[0]) if _home else "",
                    )
                except Exception as _e:  # noqa: BLE001
                    logger.warning(f"[collision] {model_id} 失败状态落库失败（该任务可能长期显示进行中）: {type(_e).__name__}: {_e}")
            finally:
                _INFLIGHT.discard(model_id)      # 解除在途标记（无论成败）
            _mark(batch_id, done=done, failed=failed)
    except asyncio.CancelledError:  # 服务关闭等
        for _it in items:
            try:
                _INFLIGHT.discard(_it[0])      # 清空在途标记，避免重启后无法再提交
            except Exception as _e:  # noqa: BLE001
                logger.warning(f"[collision] 在途标记清理失败（{_it[0][:8]} 可能被永久判为「刚已提交过」而无法再次提交）: {type(_e).__name__}: {_e}")
        _mark(batch_id, status="paused", summary=f"已中断：完成={done} 失败={failed} 总计={total}")
        raise
    _mark(
        batch_id, status="done", current="", done=done, failed=failed,
        summary=f"完成={done} 失败={failed} 总计={total}",
    )
    # ★ 2026-10-30 兜底：批量结束仍有人在 DB 里停 queued（极端异常）⇒ 标失败，避免"永远排队中"
    try:
        from app.api.v1.model_convert import _upsert_db_record as _upsert3
        for _it in items:
            _mid = _it[0]
            _tid = f"{TASK_PREFIX}{_mid[:8]}"
            if _mid in _INFLIGHT:      # 该项没被处理过（异常/取消）
                _INFLIGHT.discard(_mid)
                await _upsert3(
                    _tid, "failed", 0, "批次已结束但该项未执行（可重新提交）",
                    file_name=f"碰撞体 · {_it[5]}" if _it[5] else f"碰撞体 · {_mid[:8]}",
                    target_format=TARGET_FORMAT, model_id=_mid,
                )
    except Exception as _e:  # noqa: BLE001
        logger.warning(f"[collision] 批次收尾状态落库失败（{_mid[:8]} 可能停在 queued/进行中）: {type(_e).__name__}: {_e}")
    logger.info(f"[collision] 批次 {batch_id} 结束: 完成={done} 失败={failed} 总计={total}")


async def _mark_collision_pending(model_id: str, pending: bool) -> None:
    """给模型打「待生成碰撞体」标记（metadata.collision.pending）。

    用途：共用目录的模型无法直接写碰撞体，先转流式/LOD 生成独立目录；
    该标记让 auto_convert._lod_task 在转换完成后自动接力提交碰撞体生成。
    """
    from app.services.auto_convert import _update_model_row

    def apply(row) -> None:
        # ★ 必须**深拷贝**：Column(JSON) 没有 MutableDict 变更跟踪。
        #   此前只拷了顶层（dict(...)），`collision` 这一层仍是同一对象，
        #   就地写 col["pending"] 会把"旧值"一起改掉 ⇒ SQLAlchemy 比对新旧认为没变
        #   ⇒ 不发 UPDATE、也不报错（2026-11-06《千年处州入画来》实测复现：
        #   调用前后 DB 里 collision 完全一致，接力标记永远打不上，
        #   共用目录的模型因此"转完 LOD 也不会生成碰撞体"）。
        import copy
        meta = copy.deepcopy(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        col = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        col["pending"] = bool(pending)
        meta["collision"] = col
        row.metadata_json = meta

    await _update_model_row(model_id, apply)


_LOD_CHUNK_TEX = (
    "means_l.webp", "means_u.webp", "quats.webp", "scales.webp",
    "sh0.webp", "shN_centroids.webp", "shN_labels.webp",
)


def _lod_product_complete(rel_dir: str) -> bool:
    """LOD 产物是否「真实完整」：lod-meta + 每个分块 meta + 7 张纹理都在盘上。

    用于两处闭环：
      1) 碰撞提交：model_url 还指向共享源、但本模型已建好 LOD ⇒ 直接用独占目录，不再调度流式；
      2) 转换收尾：只有通过本校验才允许删除 `_lod_tmp`（用户口径：不是源文件，完整后必须清）。
    """
    try:
        from app.utils.model_path import get_models_root
        base = get_models_root() / str(rel_dir).strip("/")
        meta = base / "lod-meta.json"
        if not meta.is_file():
            return False
        doc = json.loads(meta.read_text(encoding="utf-8"))
        names = doc.get("filenames") or []
        if not names:
            return False
        for n in names:
            chunk_meta = base / n
            if not chunk_meta.is_file():
                return False
            chunk_dir = chunk_meta.parent
            for tex in _LOD_CHUNK_TEX:
                if not (chunk_dir / tex).is_file():
                    return False
        return True
    except Exception:  # noqa: BLE001
        return False


async def _converted_meta_owners() -> dict:
    """已占用 `converted/<主名>/lod-meta.json` 的模型：{相对路径: model_id}。

    接力前做同名占用预检用：converted/<源文件主名>/ 是「上传自动 LOD」的既有目录约定，
    两个不同共享目录里的同名源（实测本库 6 对：penguin / dessert / cat-new …）会撞进
    同一个 converted/<主名>/ ⇒ 第二个直接复用第一个的产物 = 张冠李戴（碰撞体错位比没有更危险）。
    ★ 必须同时看 stream_url：「转 LOD」按钮（batch-lod）成功只回写 stream_url、不改 model_url，
      只查 model_url 会把「本模型自己建的产物」误判成别人的 ⇒ 永远解不开。
    """
    from sqlalchemy import select
    from app.database import async_session_maker
    from app.models.model import Model3D
    owners: dict = {}
    try:
        async with async_session_maker() as db:
            rows = (await db.execute(select(Model3D.id, Model3D.model_url, Model3D.stream_url))).all()
        for _rid, _model_url, _stream_url in rows:
            for _url in (_model_url, _stream_url):
                rel = url_rel(_url or "")
                if rel and rel.startswith("converted/") and rel.endswith("/lod-meta.json"):
                    owners.setdefault(rel, str(_rid))
    except Exception as e:  # noqa: BLE001 —— 预检不可用则视为无占用（不阻断主流程）
        logger.warning(f"[collision] converted 产物占用预检失败（忽略）: {e}")
    return owners


async def _stream_then_collision(relay: list) -> None:
    """共用目录模型的接力：逐个转流式/LOD 生成独立目录 ⇒ 完成后自动生成碰撞体。

    ★★ 2026-10-31 审查修复（P0，闭环断裂点）：此前这里调 `model_convert._batch_lod_runner`，
      而它 ① 把 LOD 发布进「源文件所在目录」= 所有兄弟模型共享的库目录（覆盖别人的
      lod-meta.json、rmtree 同名分块目录）；② 成功只回写 stream_url、**不改 model_url**，
      而碰撞体落点 `resolve_collision_dir` 读的正是 model_url ⇒ 目录依旧判「共用、无落点」；
      ③ `collision.pending` 接力只存在于 `auto_convert._lod_task` 里 ⇒ 用户点过一次「生成碰撞体」
      后永远等不到碰撞体（实测本库 91/281 个模型落在这条断链上）。
      现统一走 `_lod_task`——与「上传自动 LOD」同一条已验证链路：独立目录 + 回写 model_url
      + 完成后自动接力碰撞体，转换记录页也能看到每个模型的实时进度。
    """
    from app.services.auto_convert import _lod_task
    for _mid, _abs, _expect, _name in relay:
        try:
            # ★ 2026-11-23：用户提交碰撞体 = 明确要这条链路跑完。若该模型之前被标过
            #   「暂不转换 LOD」（上传向导的暂不转换），这里清掉标记，否则服务重启后
            #   接力任务会被永久跳过 ⇒ 碰撞体再也生不出来（海报/碰撞必须自动生成，不受 LOD 开关影响）。
            try:
                from app.api.v1.model_convert import _set_lod_deferred
                await _set_lod_deferred(_mid, False)
            except Exception as _de:  # noqa: BLE001
                logger.debug(f"[collision] 清「暂不转换」标记跳过（{_name}）: {_de}")
            await _lod_task(_mid, _abs, _expect)
        except Exception as e:  # noqa: BLE001 —— 单个模型失败不影响后续模型
            logger.warning(f"[collision] 接力转流式异常（{_name}）: {e}")


async def build_room_collision(model_id: str, *, wall_h: float = 3.0,
                               voxel_size: Optional[float] = None,
                               ground_y: Optional[float] = None,
                               clip_mode: str = "auto", clip_half: float = 0.0,
                               core: Optional[dict] = None) -> dict:
    """为「地面碎片/拥挤/超大」的模型生成【合成房间碰撞】（碰撞专用、不动渲染画面）。

    流程：先备份现有产物(.colbak) → 用现有网格(世界系)的占地+地面层生成"地板+四周墙"空心房间
    → 调 splat-transform 体素化 → 用产品**同一套** walk_verdict 验收 → 不达标自动回滚。
    ground_y：用户手填的真实地面高度（米，世界系），给了就**不再自动猜地面**（优先于网格最平层）。
    安全：只写 scene.voxel.*，绝不改渲染/model_url/删源文件；失败回滚，可一键恢复旧产物。
    返回 {ok, walk_area_m2, floor_y, voxel_size, sec, ...}。
    """
    from app.utils.model_path import detect_collision_url
    from app.services import auto_convert as _ac
    from app.services import synthetic_room as _sr
    from app.api.v1.model_convert import _splat_transform_cmd

    home = home_dir(model_id, _read_model_url_sync(model_id) or "")
    rel = None
    _prev_kind = None
    _prev_floor = None
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker as _asm
        from app.models.model import Model3D as _M
        async with _asm() as db:
            row = (await db.execute(_sel(_M).where(_M.id == model_id))).scalar_one_or_none()
            if row is None:
                return {"ok": False, "reason": "no_model"}
            _murl = row.model_url or ""
            try:
                _meta = row.metadata_json if isinstance(row.metadata_json, dict) else {}
                _col = _meta.get("collision") or {}
                _prev_kind = _col.get("source_kind")
                _pf = _col.get("room_floor_y")
                _prev_floor = float(_pf) if _pf is not None else None
            except Exception:  # noqa: BLE001
                _prev_kind, _prev_floor = None, None
        home = home_dir(model_id, _murl)
        rel = home_rel(model_id, _murl)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "reason": f"db_error:{e}"}
    if home is None or rel is None:
        return {"ok": False, "reason": "shared_dir（需先转流式/LOD 获得独立目录）"}
    home.mkdir(parents=True, exist_ok=True)
    # 世界系占地 + 地面：优先现有网格(world)拿**水平 footprint**；地面高度按下述优先序，
    # ★ 绝不用网格 min/最密层反推地面 —— 实测合成地板的体素厚度使网格底比传入 floor_y 低约
    #   0.29m，从网格反推会让每次重建漂移（先上漂后下漂都发生过）。
    g = _VoxelGrid.load(home)
    res = voxel_size
    if g is not None:
        nx, ny, nz = g.num
        b_xz_lo = [g.min[0], g.min[2]]
        b_xz_hi = [g.min[0] + nx * g.res, g.min[2] + nz * g.res]
        if res is None:
            res = g.res
    else:
        b_xz_lo = b_xz_hi = None
    # 地面高度优先序：① 用户手填 ground_y（真值）② 与**当前网格估计对账通过**的落库值（幂等）
    #   ③ 估计值本身。
    # ★ 2026-11-05 逻辑修复⑫：②不再是"无条件复用落库值"。实测冰河期：上一轮把错估计
    #   (-0.4m=上一代地板的板底) 写进了 room_floor_y，之后每次"幂等重建"都在继承这个错值，
    #   眼睛高度比画面地面低 0.7m ⇒ 与前面几处"用上一次产物自己的数当参照"是同一类自我认证。
    def _grid_floor_est(cam0) -> Optional[float]:
        """当前网格 + 机位约束的地面估计：候选=计数≥峰值50% 的层，取不高于机位+0.5m 的最高层。"""
        if g is None:
            return None
        cnts = [sum(1 for ix in range(g.num[0]) for iz in range(g.num[2])
                    if g.solid_ix(ix, iy, iz)) for iy in range(g.num[1])]
        mx = max(cnts) if cnts else 0
        if not mx:
            return None
        cands = [iy for iy, c in enumerate(cnts) if c >= 0.5 * mx]
        lim = (float(cam0[1]) + 0.5) if cam0 else None
        for iy in sorted(cands, key=lambda k: -(g.min[1] + (k + 1) * g.res)):
            top = g.min[1] + (iy + 1) * g.res
            if lim is None or top <= lim:
                return round(top, 3)
        return round(g.min[1] + (max(range(len(cnts)), key=lambda k: cnts[k]) + 1) * g.res, 3)

    _est = None
    _est_src = ""
    _wa = None
    # ★ 2026-11-20：一次解码同时拿「地面」与「主区域」——自动裁剪需要点云，不能只看整包 bbox。
    #   已有网格时 footprint 本身就是上次产物的主区域，不必再为"自动"解码一遍源（大 .sog 要分钟级）。
    _need_core = (str(clip_mode).lower() == "auto" and core is None and b_xz_lo is None)
    if ground_y is None or _need_core:
        _wa = await _source_world_arrays(model_id, home, _murl, ())
    if ground_y is None:
        # 真源优先：地面高从**当前源点云**估。只有源解不动时才退回"读现网格"——
        # 现网格往往正是本次要覆盖的产物，从它反推等于用自己的旧结果当依据（-0.4m 就是这么锁死的）。
        if _wa:
            try:
                import numpy as _np
                xs, ys, zs = _wa["xs"], _wa["ys"], _wa["zs"]
                _xlo, _xhi = _np.percentile(xs, [2, 98])
                _zlo, _zhi = _np.percentile(zs, [2, 98])
                _cam_now = _wa.get("cam")
                _est = pick_floor_world_y(ys, float(_xlo), float(_xhi), float(_zlo), float(_zhi),
                                          xs, zs, (_cam_now[1] if _cam_now else None), 2.0)
            except Exception as _e:  # noqa: BLE001
                logger.warning(f"[collision] {model_id} 源地面估计失败: {str(_e)[:120]}")
        _est_src = "源点云"
        if _est is None:
            _cam_now = await _saved_camera(model_id)
            _est = _grid_floor_est(_cam_now)
            _est_src = "现网格回退"
    # 主区域统计（仅 auto，且没有现网格 footprint）：与地面估计共用同一次解码；给不出点云时退回"不裁"。
    if core is None and _need_core and _wa:
        try:
            _pts_xz = [(p[0], p[2]) for p in _wa.get("points") or ()]
            core = core_region_xz(_pts_xz)
        except Exception:  # noqa: BLE001
            core = None
    if ground_y is not None:
        floor_y = float(ground_y)
        _floor_src = "ground_y(用户手填)"
    elif _prev_floor is not None and _est is not None and abs(float(_prev_floor) - _est) <= 0.2:
        floor_y = float(_prev_floor)
        _floor_src = f"复用上次落库({_prev_floor}m·与当前网格估计 {_est}m 对账通过⇒幂等)"
    elif _est is not None:
        floor_y = _est
        # ★ 2026-11-06（《千年处州入画来》实跑崩点）：**首次**建房间时落库的 room_floor_y 还不存在
        #   （_prev_floor=None），而这条分支无条件 float(_prev_floor) 去算偏差 ⇒ TypeError 直接崩，
        #   于是 suggest_fill="room" 的兜底路线第一次用必然失败（只有建过一次房间才走得到下面）。
        if _prev_floor is None:
            _floor_src = (f"{_est_src}估计({_est}m)；无历史落库地面值（首次建房间）"
                          f"⇒ 直接采用当前网格估计")
        else:
            _floor_src = (f"{_est_src}估计({_est}m)；落库值 {_prev_floor}m 偏差 "
                          f"{round(abs(float(_prev_floor) - _est), 2)}m>0.2 ⇒ 不继承错值")
    else:
        bF_lo, bF_hi, _s = _bounds_for(model_id, _murl)
        tf = await _display_transform(model_id)
        b_lo, b_hi = _aabb_to_world(bF_lo, bF_hi, tf)
        floor_y = float(b_lo[1])
        _floor_src = "首次·模型bbox底"
    # ★ 2026-11-06（《千年处州入画来》体验级闸门）：合成地面必须**在机位下方一个合理站高**。
    #   `walk_verdict` 只看"这块合成地板连不连续、能不能走"，对"地板铺在画面什么高度"完全无感：
    #   地面估到 1.905m 时它照样报 ok（实测 camera_column.drop=-0.56，即机位在地板**下方** 0.56m，
    #   而画面地面在 0.37m ⇒ 切行走人浮在展品上方 1.4m）。判据没跑成 ≠ 判据通过，这里补上
    #   "地板相对机位"这一把尺子：站高（机位y − 地面y）必须落在 [STAND_EYE_MIN, STAND_EYE_MAX]m。
    _cam_chk = await _saved_camera(model_id)
    if _cam_chk is not None:
        _eye = round(float(_cam_chk[1]) - float(floor_y), 3)
        if not (STAND_EYE_MIN <= _eye <= STAND_EYE_MAX):
            return {"ok": False, "reason": "floor_implausible",
                    "err": (f"合成地面 y={round(float(floor_y), 2)}m 与机位 y={round(float(_cam_chk[1]), 2)}m "
                            f"的站高={_eye}m 不在 [{STAND_EYE_MIN}, {STAND_EYE_MAX}]m（{_floor_src}）"
                            f"⇒ 按此铺地板会让人悬空/陷地或与画面严重不符，已拒绝执行；"
                            f"请核对「模型朝向」或在后台手填地面高度")}
    # 水平占地：优先网格 footprint（已裁离群点）；无网格用世界 bbox
    if b_xz_lo is not None:
        b_lo = [b_xz_lo[0], floor_y, b_xz_lo[1]]
        b_hi = [b_xz_hi[0], floor_y + wall_h, b_xz_hi[1]]
    else:
        b_lo = [b_lo[0], floor_y, b_lo[2]]
        b_hi = [b_hi[0], floor_y + wall_h, b_hi[2]]
    # ★ 2026-11-20（方案 A）：房间只覆盖「真正可走的主区域」——只保留地面以上空间，
    #   水平按 clip_mode 收紧。200×232m 的空地会把核显预算吃光（体素被迫放大到 0.39m）。
    #   ★ 现网格也可能来自上一版 carve（被离群点撑大）⇒ 先用网格本身统计一次主区域。
    if core is None and str(clip_mode).lower() == "auto" and g is not None:
        core = _grid_core_region(g, float(floor_y))
    _pre_xz = (float(b_lo[0]), float(b_lo[2]), float(b_hi[0]), float(b_hi[2]))
    _clip_info = {"mode": str(clip_mode).lower(), "applied": False,
                  "core": ({k: core.get(k) for k in ("lo", "hi", "extent", "all_extent",
                                                     "area_m2", "area_ratio", "cell") if k in core}
                           if isinstance(core, dict) else None)}
    try:
        _cm = str(clip_mode).lower()
        if _cm == "manual" and float(clip_half) > 0:
            _cx = (float(b_lo[0]) + float(b_hi[0])) / 2.0
            _cz = (float(b_lo[2]) + float(b_hi[2])) / 2.0
            b_lo[0], b_hi[0] = max(float(b_lo[0]), _cx - float(clip_half)), min(float(b_hi[0]), _cx + float(clip_half))
            b_lo[2], b_hi[2] = max(float(b_lo[2]), _cz - float(clip_half)), min(float(b_hi[2]), _cz + float(clip_half))
            _clip_info["applied"] = True
        elif _cm == "auto" and isinstance(core, dict):
            _ex, _ez = (core.get("extent") or [0, 0])[:2]
            _ax, _az = (core.get("all_extent") or [0, 0])[:2]
            _ratio = float(core.get("area_ratio") or 1.0)
            _small = (_ex <= 0.85 * max(1e-3, _ax)) or (_ez <= 0.85 * max(1e-3, _az))
            _cam_clip = await _saved_camera(model_id)
            _cam_in = True
            if _cam_clip is not None:
                _px = max(1.5, 0.06 * max(_ex, _ez))
                _cam_in = (float(core["lo"][0]) - _px <= float(_cam_clip[0]) <= float(core["hi"][0]) + _px
                           and float(core["lo"][1]) - _px <= float(_cam_clip[2]) <= float(core["hi"][1]) + _px)
            if (_ratio >= 0.08 and float(core.get("area_m2") or 0) >= 1000 and _small and _cam_in):
                _px = max(1.5, 0.06 * max(_ex, _ez))
                b_lo[0], b_hi[0] = max(float(b_lo[0]), float(core["lo"][0]) - _px), \
                    min(float(b_hi[0]), float(core["hi"][0]) + _px)
                b_lo[2], b_hi[2] = max(float(b_lo[2]), float(core["lo"][1]) - _px), \
                    min(float(b_hi[2]), float(core["hi"][1]) + _px)
                _clip_info["applied"] = True
        if _clip_info["applied"]:
            logger.info(f"[collision] {model_id} 房间水平收紧({_cm})："
                        f"{round(float(b_hi[0]) - float(b_lo[0]), 1)}×{round(float(b_hi[2]) - float(b_lo[2]), 1)}m"
                        + (f"（主区域 {core['extent'][0]}×{core['extent'][1]}m，占整包 "
                           f"{round(float(core['area_ratio']) * 100)}%）" if isinstance(core, dict) else ""))
    except Exception as _e:  # noqa: BLE001 —— 收紧失败就按原占地，不影响生成
        logger.warning(f"[collision] {model_id} 房间水平收紧失败（用原占地）: {str(_e)[:120]}")
    # 安全阀：收紧后范围为空（主区域与机位/占地不相交）⇒ 回退原占地，绝不拿负尺寸去建
    if b_hi[0] <= b_lo[0] or b_hi[2] <= b_lo[2]:
        b_lo[0], b_lo[2], b_hi[0], b_hi[2] = _pre_xz
        _clip_info["applied"] = False
        logger.warning(f"[collision] {model_id} 房间收紧后水平范围为空 ⇒ 回退原占地")
    if res is None:
        res = 0.14
    # ★ 体素预算夹紧（防 TDR）：薄壳房间虽空，但体素总数 = 各轴格数之积；25×38m 展厅在
    #   0.05m 下约 2200 万格 > 弱 GPU 8M 上限 ⇒ 必然 DEVICE_HUNG。这里按体积/预算反解最小体素边长，
    #   只"放大体素"保证能跑完（房间是平面+薄墙，粗体素不影响可走性）。用户显式设的边长只在
    #   会超预算时才被放大，且返回/日志会记录实际生效值。
    try:
        _budget = 8_000_000 if gpu_is_weak() else 24_000_000
        _dim = [max(1e-3, float(b_hi[i]) - float(b_lo[i])) for i in range(3)]
        _tot = (_dim[0] / res) * (_dim[1] / res) * (_dim[2] / res)
        if _tot > _budget:
            import math as _math
            _new = round((_dim[0] * _dim[1] * _dim[2] / _budget) ** (1.0 / 3.0), 3)
            logger.info(f"[collision] {model_id} 合成房间体素 {res}m 预估 {_tot/1e6:.1f}M 格超预算 "
                        f"{_budget/1e6:.0f}M ⇒ 放大到 {_new}m（防止体素化 TDR）")
            res = _new
    except Exception:  # noqa: BLE001 —— 预算计算失败不阻断（极端情况下仍按原值尝试）
        pass
    size = [round(b_hi[0] - b_lo[0], 2), round(wall_h, 2), round(b_hi[2] - b_lo[2], 2)]
    cli = _splat_transform_cmd()
    saved = _backup_voxel(home)
    _t0 = time.time()
    br = _sr.build_room_voxel(cli, home, b_lo=b_lo, b_hi=b_hi, floor_y_world=float(floor_y),
                              voxel_size=float(res), wall_h=wall_h)
    if not br.get("ok"):
        _restore_voxel(saved)
        return {"ok": False, "reason": "build_failed", "err": br.get("err")}
    cam = await _saved_camera(model_id)
    verdict = walk_verdict(home, cam, size)
    if not verdict.get("ok"):
        _restore_voxel(saved)           # 验收不过 → 回滚旧产物，绝不留残次品
        return {"ok": False, "reason": "walk_gate_failed", "issues": verdict.get("issues")}
    _retain_backup(saved)
    js, bn = _voxel_paths(home)
    try:
        size_bytes = js.stat().st_size + bn.stat().st_size
    except OSError:
        size_bytes = 0
    url = detect_collision_url(rel)
    hz = _voxel_horizontal(js)
    m = verdict.get("metrics") or {}

    def apply(row):
        meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        prev = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        walk_ok = bool(hz is None or (hz[0] >= MIN_WALK_HORIZONTAL and hz[1] >= MIN_WALK_HORIZONTAL))
        meta["collision"] = {
            **prev, "has_collision": True,
            "eligible": walk_ok, "reason": "ready" if walk_ok else "ready_but_small",
            "url": url, "horizontal": hz or prev.get("horizontal"),
            "size": size, "size_bytes": size_bytes,
            "duration_sec": round(time.time() - _t0, 1),
            "fill_strategy": "合成房间(room·碰撞专用·室内近似地面)",
            "source_kind": "synthetic_room",
            # ★ 2026-11-20：把 room 的生效参数一起落库 —— 单模型「重建」会沿用这些值，
            #   否则每次重建都退回默认 carve（实测会把 0.30m/连续地板的达标产物覆盖成 0.39m）。
            "opts": {
                **(prev.get("opts") if isinstance(prev.get("opts"), dict) else {}),
                "room_mode": True,
                "wall_mode": "simple",
                "wall_h": round(float(wall_h), 3),
                "room_wall_h": round(float(wall_h), 3),
                "voxel_size": round(float(res), 3),
                "ground_y": round(float(floor_y), 3),
                "scene_type": "indoor",
                "fill_mode": "room",
                "clip_mode": str(clip_mode).lower(),
                "clip_half": round(float(clip_half), 2),
            },
            # ★ 2026-11-20：主区域统计/裁剪结果（界面"给你看数"）
            "auto_region": _clip_info.get("core") or prev.get("auto_region"),
            "clip": _clip_info,
            "room_floor_y": round(float(floor_y), 3),
            "room_floor_source": _floor_src,
            "walk_ok": verdict.get("ok", True), "walk_issues": verdict.get("issues") or [],
            "walk_metrics": m,
            "products": ["scene.voxel.json", "scene.voxel.bin"],
            "auto_voxel_note": f"合成房间：地板+四周墙(空心壳)，地面 y≈{round(float(floor_y),2)}m；"
                               f"内部为空(展品不参与碰撞)、地面为近似平面",
            "generated_at": _now_iso(),
        }
        row.metadata_json = meta
    await _ac._update_model_row(model_id, apply)
    try:
        _ior = (m.get("interior_obstacle_ratio") or {}).get("ratio")
        if _ior is not None and float(_ior) < 0.02:
            logger.warning(f"[collision] {model_id} 合成房间室内为空（室内阻挡率 {_ior}）"
                           f"⇒ 行走会穿展墙/展品；要挡墙请改用混合碰撞")
    except Exception:  # noqa: BLE001 —— 只读度量，日志失败不影响产出
        pass
    return {"ok": True, "walk_area_m2": m.get("walk_area_m2"), "floor_y": round(float(floor_y), 2),
            "floor_src": _floor_src,
            "voxel_size": float(res), "sec": round(time.time() - _t0, 1),
            "continuity": m.get("floor_continuity"), "size_bytes": size_bytes,
            "auto_region": _clip_info.get("core"), "clip": _clip_info,
            # ★ 2026-11-07 只读度量：室内阻挡率（合成房间应≈0，真实几何应>0）
            "interior_obstacle_ratio": m.get("interior_obstacle_ratio")}


def _read_model_url_sync(model_id: str) -> Optional[str]:
    """同步读 model_url（仅用于在 async DB 查询前估算 home，失败返回 None）。"""
    try:
        # ★ 2026-11-20 审查：本模块没有模块级 `_db` ⇒ 原实现每次都 NameError 被 except 吞掉，
        #   恒返回 None（静默失效）。改从统一存储层取只读连接。
        from app.services.models_storage import _db
        c = _db(True)
        c.row_factory = __import__("sqlite3").Row
        try:
            r = c.execute("select model_url from models_3d where id=?", (model_id,)).fetchone()
            return r["model_url"] if r else None
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return None


async def build_hybrid_collision(model_id: str, *, voxel_size: Optional[float] = None,
                                 ground_y: Optional[float] = None, wall_h: float = 3.0,
                                 pct: float = 2.0,
                                 source_ply: Optional[Path] = None) -> dict:
    """【混合碰撞】真实几何(粗体素) + 合成连续地板 —— 保留墙/展品碰撞，同时保证地面连续。

    与"合成房间(空心壳)"的区别：房间内部为空(展品不参与碰撞)；混合保留真实点云几何作为障碍，
    只额外补一层连续地板来解决"地面碎片/被遮挡 ⇒ 走不通"。**是"更贴近真实"的稳定解**。

    做法（实测可行，见实验：冰河期 200k 降采样 PLY，裁离群后 27×8×38m、地板连续~88%、内部实心~22%、1.4s）：
      ① 源 → 降采样 PLY（复用 `_normalize_to_ply` 缓存）；② numpy 按 2~98 百分位裁掉离群点得到稳健占地；
      ③ 地面高度优先序 ground_y > 复用上次落库 floor_y > 最密层估计；④ 在占地内按 floor 铺连续地板点
         （file_y = -world_floor，因网格系=Rz180·文件系）；⑤ 真实点+地板点拼成一个 PLY，**一次粗体素化**
         （粗到 0.2m 保证弱 GPU 不 TDR）；⑥ 用产品同一套 walk_verdict 验收，不达标回滚。

    安全：先备份(.colbak)；仅写 scene.voxel.*；不改渲染/model_url/删源文件；可回滚。
    """
    import math as _m
    import tempfile as _tf
    import subprocess as _sp
    import numpy as _np
    from app.utils.model_path import detect_collision_url
    from app.services import auto_convert as _ac
    from app.api.v1.model_convert import _splat_transform_cmd

    home = home_dir(model_id, _read_model_url_sync(model_id) or "")
    _col = {}
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker as _asm
        from app.models.model import Model3D as _M
        async with _asm() as db:
            row = (await db.execute(_sel(_M).where(_M.id == model_id))).scalar_one_or_none()
            if row is None:
                return {"ok": False, "reason": "no_model"}
            _murl = row.model_url or ""
            _meta = row.metadata_json if isinstance(row.metadata_json, dict) else {}
            _col = _meta.get("collision") if isinstance(_meta.get("collision"), dict) else {}
            _extra = (row.model_url_fallback or "", _meta.get("original_url") or "")
        home = home_dir(model_id, _murl)
        rel = home_rel(model_id, _murl)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "reason": f"db_error:{e}"}
    if home is None or rel is None:
        return {"ok": False, "reason": "shared_dir（需先转流式/LOD 获得独立目录）"}
    home.mkdir(parents=True, exist_ok=True)
    src = _pick_source(home, _murl, _extra, model_id)
    if src is None:
        return {"ok": False, "reason": "no_source"}

    prev_floor = None
    for _k in ("hybrid_floor_y", "room_floor_y"):
        v = _col.get(_k)
        if v is not None:
            try:
                prev_floor = float(v)
                break
            except (TypeError, ValueError):
                pass

    work = Path(_tf.mkdtemp(prefix="hybrid_"))
    ply = None
    if source_ply is not None and Path(source_ply).is_file():
        ply = Path(source_ply)          # 显式给定已解码 PLY：跳过慢解码（用于复用缓存/离线验证）
        logger.info(f"[collision] {model_id} 混合使用指定 PLY: {ply}")
    else:
        # ★★ 2026-11-05 逻辑修复①（缓存自我认证的环，已拆）：
        #   旧写法用**上一次产物自己的占地** `collision.horizontal` 去 ±20% 模糊匹配临时区里
        #   任意一份 PLY。错源 → 错产物 → 错 horizontal → 下一轮仍然匹配同一份错缓存，
        #   于是"LOD 分块当整场源"这类错误会被永久粘住、且每次都能过验收门。
        #   缓存只认精确键（_normalize_to_ply 内部：源绝对路径 + 大小 + mtime + 目标点数）。
        # ★★ 2026-11-05 逻辑修复②（源口径）：优先 `_lod_tmp/*_morton.ply` —— 它与前台渲染的
        #   lod-meta **同一空间口径**（只重排点序、未抽稀、同点数），流式抽稀秒级完成；
        #   超大体积不再因此退化为分块 `_coarse_*.ply`（那会把碰撞域撑到内容的 4 倍）。
        _mort: Optional[Path] = None
        if src is not None and src.suffix.lower() == ".ply" and src.is_file() \
                and src.stat().st_size > 1_500_000_000:
            _mort = src                       # 已是整场 PLY，只是太大 ⇒ 流式抽稀而非整读
        else:
            _td = home / "_lod_tmp"
            if _td.is_dir():
                for _mp in sorted(_td.glob("*_morton.ply")):
                    if _mp.is_file():
                        _mort = _mp
                        break
        if _mort is not None:
            ply = _stream_decimate_ply(_mort, work / "hybrid_stream.ply", DECIMATE_TARGET)
            if ply is not None:
                logger.info(f"[collision] {model_id} 混合改用整场同口径源流式抽稀 "
                            f"{_mort.name}({round(_mort.stat().st_size / 1e9, 2)}GB)")
        if ply is None:
            ply = await _normalize_to_ply(src, work, f"hybrid-{model_id[:8]}", 1800, DECIMATE_TARGET)
    if ply is None:
        return {"ok": False, "reason": "normalize_failed"}
    try:
        raw = ply.read_bytes()
        hi = raw.find(b"end_header") + len(b"end_header")
        while raw[hi:hi + 1] in (b"\r", b"\n"):
            hi += 1
        hdr = raw[:hi].decode("ascii", "replace")
        nv = int([l for l in hdr.splitlines() if l.startswith("element vertex")][0].split()[-1])
        # ★ 2026-11-05 逻辑修复③：记录宽度按表头属性数**动态**求。
        #   旧写法硬编码 59 列 —— 属性数一变（不同管线产出的 PLY）就整体错位，
        #   读出来的 x/y/z 实际是旋转/SH 分量，占地与地板高度全错却不报错。
        _props = [l.split()[2] for l in hdr.splitlines() if l.startswith("property float ")]
        recw = len(_props)
        _need = ["x", "y", "z", "opacity", "scale_0", "scale_1", "scale_2",
                 "rot_0", "rot_1", "rot_2", "rot_3"]
        if recw < 3 or any(p not in _props for p in _need):
            return {"ok": False, "reason": "ply_props_unsupported",
                    "err": f"props={recw} 缺 {[p for p in _need if p not in _props]}"}
        _ix, _iy, _iz = (_props.index("x"), _props.index("y"), _props.index("z"))
        _irot = [_props.index(f"rot_{i}") for i in range(4)]
        _isca = [_props.index(f"scale_{i}") for i in range(3)]
        _iop = _props.index("opacity")
        _end = hi + nv * recw * 4
        if _end > len(raw):
            # ★★ 2026-11-20（实测 某厂车间：头声明 200000×59×4=47,200,000，文件数据区 47,200,001）
            #   尾部多/少字节会让 numpy 报 "buffer size must be a multiple of element size"，
            #   整条混合碰撞直接判 source 不可用。按实际可读整行数截断，丢掉末尾残缺行即可。
            _nv2 = (len(raw) - hi) // (recw * 4)
            if _nv2 <= 0:
                return {"ok": False, "reason": "ply_truncated",
                        "err": f"header nv={nv}, recw={recw}, 数据区仅 {len(raw)-hi} 字节"}
            logger.warning(
                f"[collision] PLY 行数修正 {nv} → {_nv2}"
                f"（数据区 {len(raw)-hi}，差 {len(raw)-_end} 字节）")
            nv = _nv2
        arr = _np.frombuffer(raw[hi:hi + nv * recw * 4], dtype="<f4").reshape(nv, recw).copy()
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "reason": "ply_parse_failed", "err": str(e)[:160]}
    if arr.shape[0] == 0:
        return {"ok": False, "reason": "empty_ply"}
    # ★ 2026-11-06（《千年处州入画来》实测拒绝，不再产出方向就错的地板）：
    #   hybrid 的整套推导（裁带 `y ∈ [ff-(wall_h+1), ff+1]`、地板铺在 `iy`、`ff = -F`）
    #   都建立在「文件 y 就是竖直方向、网格系=Rz180·文件系」这条历史假设上。
    #   本例源是 **Z-up**（文件最平轴=Z，柱底 IQR=[24.2, 27.1, 1.2]）且设过「模型朝向」
    #   (97.3°, -84.3°, 173.3°) ⇒ 裁带落到一根**水平轴**上：实测只留下 9.6×40.8m 的竖切薄片，
    #   海报机位落在域外、地面带被切成墙面，验收门因此报的"源口径可疑"也是同一处误报
    #   （它拿世界系网格跨度去比文件系投影跨度）。
    #   与其花 900s 体素化一个注定错的东西，不如在这里明确失败并让"合成房间"兜底
    #   （房间按世界系直接落格，不受源轴向影响）。
    _tf_g = await _display_transform(model_id)
    _up_g = None
    try:
        _step_g = max(1, arr.shape[0] // 60_000)
        _up_g = detect_up_axis([tuple(float(v) for v in q)
                                for q in arr[::_step_g][:, [_ix, _iy, _iz]]])
    except Exception as _e:  # noqa: BLE001 —— 判据算不出就按旧行为继续（不因守卫而丢功能）
        logger.warning(f"[collision] {model_id} hybrid 轴向守卫取样失败: {str(_e)[:100]}")
    if _up_g is not None and _up_g.get("best") != 1:
        return {"ok": False, "reason": "frame_assumption_invalid",
                "err": (f"源竖直轴按地面平整度判为 {'XYZ'[_up_g['best']]}（不是 Y）"
                        f"⇒ 混合碰撞的裁带/铺地板推导不成立，已拒绝执行；请走合成房间兜底"
                        f"（iqr={_up_g.get('iqr')}）")}
    if _tf_g.get("source") == "modelTransform":
        return {"ok": False, "reason": "frame_assumption_invalid",
                "err": (f"该模型设过「模型朝向」euler={_tf_g.get('euler')}°，"
                        f"文件系与网格系不再是同一条竖直轴 ⇒ 混合碰撞的 `ff=-F` 假设不成立，"
                        f"已拒绝执行；请走合成房间兜底")}
    x, y, z = arr[:, _ix], arr[:, _iy], arr[:, _iz]
    xlo, xhi = _np.percentile(x, [pct, 100 - pct])
    zlo, zhi = _np.percentile(z, [pct, 100 - pct])
    # ★ 2026-11-05 逻辑修复⑦：世界地面高度 F 不再无条件复用上次落库值。
    #   旧值可能来自**另一个空间口径的产物**（本次就是：0.42m 是"LOD 分块源"产物量出来的），
    #   与前面拆掉的模糊缓存属同一类自我认证：错产物 → 错地面高 → 下一轮继续采信。
    #   做法：先用**当前源**估最密层，再与旧值对账；偏差 >0.5m 就以当前源为准
    #   （用户手填 ground_y 仍是最高优先）。
    _band = (x >= xlo) & (x <= xhi) & (z >= zlo) & (z <= zhi)
    if int(_band.sum()) == 0:
        return {"ok": False, "reason": "empty_footprint"}
    # ★ 2026-11-06（与 room 通道统一判据）：地面不再用"文件系里最高/最密的层"，
    #   改用**世界系**的 XZ 覆盖度选层（`pick_floor_world_y`，与合成房间同一把尺子）。
    #   实测丽水摄影：旧的"最高密集层"把混合地板铺到 2.26m（墙面带 —— 网格里该层覆盖 85%），
    #   而源点云世界系真地面在 0.34m（覆盖 68%）⇒ 切行走等于站在墙裙上，而 walk_verdict
    #   只看连续性照样报绿。判据必须看"是不是一整片水平面"，点数只用来产生候选。
    _cam0 = await _saved_camera(model_id)
    F_est = None
    try:
        # 注意：此刻 arr2/keep 还没算（y 带依赖 F 本身）⇒ 用 footprint 内的原始点取样
        _sel = arr[_band]
        _sub = _sel[::max(1, _sel.shape[0] // 120_000)]
        _wpts = _to_world([(float(q[_ix]), float(q[_iy]), float(q[_iz])) for q in _sub], _tf_g)
        _wa = _np.asarray(_wpts, dtype="<f4")
        _wx, _wy, _wz = _wa[:, 0], _wa[:, 1], _wa[:, 2]
        _wxlo, _wxhi = _np.percentile(_wx, [pct, 100 - pct])
        _wzlo, _wzhi = _np.percentile(_wz, [pct, 100 - pct])
        _Fw = pick_floor_world_y(_wy, float(_wxlo), float(_wxhi), float(_wzlo), float(_wzhi),
                                 _wx, _wz, (float(_cam0[1]) if _cam0 else None), pct)
        if _Fw is not None:
            F_est = float(_Fw)
            logger.info(f"[collision] {model_id} hybrid 地面(世界系覆盖度)={round(F_est, 3)}m")
    except Exception as _e:  # noqa: BLE001 —— 世界系取样失败退回旧的密集层估计（不阻断生成）
        logger.warning(f"[collision] {model_id} hybrid 世界系地面估计失败（退回密集层）: {_e}")
    if F_est is None:
        # 兜底：旧口径「不高于机位 +0.5m 的最高密集层」（仅在取样失败时使用）
        _yf = y[_band]
        _bins = _np.arange(float(_yf.min()), float(_yf.max()) + 0.1, 0.1)
        _cnt, _ = _np.histogram(_yf, bins=_bins)
        _thr = 0.5 * float(_cnt.max())
        _cand = [float(_bins[k]) for k in range(len(_cnt)) if _cnt[k] >= _thr]
        _y_limit = (float(_cam0[1]) + 0.5) if _cam0 else None   # 世界系上限（机位上方 0.5m 以内）
        _ok = [c for c in _cand if _y_limit is None or -c <= _y_limit] or _cand
        F_est = -max(_ok, key=lambda c: -c)
    if ground_y is not None:
        F, fsrc = float(ground_y), "ground_y(用户手填)"
    elif prev_floor is not None and abs(prev_floor - F_est) <= 0.2:
        F, fsrc = prev_floor, f"复用上次落库({prev_floor}m，与当前源差 {round(prev_floor - F_est, 2)}m)"
    else:
        F, fsrc = F_est, (
            f"当前源·世界系覆盖度估计（旧落库 {prev_floor}m 偏差 {round(prev_floor - F_est, 2)}m"
            f">0.2m ⇒ 不采信，防跨口径继承）" if prev_floor is not None
            else "首建·世界系覆盖度估计（与合成房间同一把尺子）")
        logger.info(f"[collision] {model_id} 地面高改判：旧 {prev_floor} → {round(F, 3)}m（{fsrc}）")
    ff = -F                                    # file_y = -world_floor（网格系=Rz180·文件系）
    # ★ 2026-11-05 逻辑修复⑧（Y 向筛选带的取反方向用反了，实测坐实）：
    #   网格系 y = −文件 y，所以"世界地面以上 wall_h+1、以下 1"换算到文件系是
    #     文件 y ∈ [ff − (wall_h+1), ff + 1]。
    #   旧写法 `[ff-1.0, ff+wall_h+1.0]` 正好上下颠倒 ⇒ 只保留地面上 1m、地面下 4m，
    #   实测产物网格 y[-2.4..1.6] 而内容顶到 3.2m：厅顶被切掉 ⇒ 1.7m 净空带超出网格上界
    #   ⇒ `body_free` 对**每一列**都判 False ⇒ 全厅不可站（旧版靠"错源撑大的网格"意外掩盖了它）。
    keep = ((x >= xlo) & (x <= xhi) & (z >= zlo) & (z <= zhi)
            & (y >= ff - (wall_h + 1.0)) & (y <= ff + 1.0))
    arr2 = arr[keep]
    if arr2.shape[0] < 100:
        return {"ok": False, "reason": "too_few_points_in_footprint"}
    fx, fz, hgt = float(xhi - xlo), float(zhi - zlo), float(wall_h + 2.0)
    vs = float(voxel_size) if voxel_size else 0.2
    _budget = 8_000_000 if gpu_is_weak() else 24_000_000
    if (fx / vs) * (hgt / vs) * (fz / vs) > _budget:
        vs = round((fx * fz * hgt / _budget) ** (1.0 / 3.0), 3)
        logger.info(f"[collision] {model_id} 混合体素 {voxel_size or 0.2}m 超预算 ⇒ 放大到 {vs}m")
    xs = _np.arange(xlo, xhi + 1e-6, vs)
    zs = _np.arange(zlo, zhi + 1e-6, vs)
    xx, zz = _np.meshgrid(xs, zs)
    # ★ 2026-11-05 逻辑修复④：地板由"单片点阵"改为**多层厚板**。
    #   实测旧产物地板只有 0.4m 厚（两层体素，世界 y 0.2..0.6），板下全空；
    #   引擎 `_checkCollision` 用 `queryCapsule` 取**最小穿透轴**推出，当横向脱离比竖向更远时
    #   会把人**向下顶穿板**；一旦落到板下，`_probeGround` 只向脚下探 1.0m，永远够不到头顶
    #   地面 ⇒ 无限下坠、屏幕全黑（产品路径实测 4.2s 时 y=−9.06）。加厚到 1.2m，
    #   "向下脱出"就不再是最近轴，同时板下有了可探到的实体。
    _nlayers = max(1, int(round(1.2 / vs)))
    N = xx.size
    fl = _np.zeros((N * _nlayers, recw), dtype="<f4")
    for k in range(_nlayers):
        seg = fl[k * N:(k + 1) * N]
        seg[:, _ix], seg[:, _iz] = xx.ravel(), zz.ravel()
        seg[:, _iy] = ff + k * vs                    # file y 越大 = 世界 y 越小 = 板越深
        seg[:, _irot[0]] = 1.0
        seg[:, _isca] = _m.log(0.06)
        seg[:, _iop] = 12.0
    comb = _np.vstack([arr2, fl])
    lines = hdr.rstrip("\n").split("\n")
    lines = [f"element vertex {len(comb)}" if l.startswith("element vertex") else l for l in lines]
    cply = work / "hybrid.ply"
    with open(cply, "wb") as f:
        f.write(("\n".join(lines) + "\n").encode("ascii"))
        f.write(comb.tobytes())
    cli = _splat_transform_cmd()
    js, bn = _voxel_paths(home)
    saved = _backup_voxel(home)
    _t0 = time.time()
    # ★ 2026-11-05 逻辑修复⑤：与主分支同口径烘焙「模型姿态」。
    #   `_collision_task` 一直把 modelTransform 经 -r/-t/-s 烘进网格（网格系==引擎世界系），
    #   hybrid 这条分支漏了 ⇒ 凡做过姿态校正的模型，混合碰撞都会与画面差一个姿态旋转。
    #   （冰河期 modelTransform 为空所以此前未暴露；属"同类通道不同尺子"的缺陷。）
    tf = await _display_transform(model_id)
    # ★ 2026-11-05 逻辑修复⑩（抽稀过狠 ⇒ splat 变胖，把 0.2..1.9m 净空带糊成实心）：
    #   30M→20 万后每个 splat 线性放大约 5 倍，0.1 阈值下它们被判"占据"，可走连通面积塌到 10~20㎡。
    #   实测扫档（冰河期，同一 comb.ply，只改 --voxel-opacity）：
    #       op     可站/采样   主平面   从机位连通
    #       0.10   53/182 29%   96%      20㎡
    #       0.25   68/182 37%   96%       1㎡
    #       0.35   73/182 40%   95%       2㎡
    #       0.50   71/182 39%   93%      10㎡
    #       0.65  101/182 56%   96%      35㎡
    #   不做全局改参（会动别的模型），改用**点密度自适应**这条可复核规则：
    #   点/㎡ 越低说明抽稀相对场地越狠、splat 越胖 ⇒ 阈值越高（腐蚀胖而稀的覆盖）。
    #   丽水(14.5M 点/大场地)等高密度场景仍落在 0.1 档，不受影响。
    _dens = arr2.shape[0] / max(1.0, float(xhi - xlo) * float(zhi - zlo))
    _op_try = "0.1" if _dens >= 4000 else ("0.35" if _dens >= 2000 else "0.65")
    logger.info(f"[collision] {model_id} 混合点密度={round(_dens)} 点/㎡ ⇒ --voxel-opacity={_op_try}")
    # ★ 2026-11-05（#97 诊断，证据驱动）：hybrid 分支一直**没传 --filter-box**（主分支有）。
    #   `git show 0f6f5c3` 证明改动前后都没有它 —— 不是本轮引入，是历史缺口。
    #   后果：CLI 按"输入点全部范围"建域，离群/远端点直接决定网格大小。实测刘祠：
    #   主分支算出的世界盒本应是 [-5.36,-2.35,-5.86, 5.82,4.74,6.82]（含机位），
    #   但 hybrid 未传 ⇒ 实际产出网格 x[-5.6..21.6] z[-2.4..4.0]（27×6.4m，**没包住机位 z=−4.13**）
    #   ⇒ 验收门拒绝。这里用本函数**自己已裁好的文件系带**（xlo..xhi × y带 × zlo..zhi）
    #   经 tf 转到世界系并外扩 0.5m 作为 filter-box，与主分支同一把尺子。
    try:
        _w_lo, _w_hi = _aabb_to_world(
            [float(xlo), float(ff - (wall_h + 1.0)), float(zlo)],
            [float(xhi), float(ff + 1.0), float(zhi)], tf)
        _pad = 0.5
        _fbox = ["--filter-box", ",".join(f"{v:.3f}" for v in (
            _w_lo[0] - _pad, _w_lo[1] - _pad, _w_lo[2] - _pad,
            _w_hi[0] + _pad, _w_hi[1] + _pad, _w_hi[2] + _pad))]
    except Exception as _e:  # noqa: BLE001 —— 算不出来就不传（维持旧行为，不阻断）
        logger.warning(f"[collision] {model_id} hybrid filter-box 计算失败（不传）: {_e}")
        _fbox = []
    _args = [*cli, str(cply), str(js), *tf["cli"], *_fbox,
             "--voxel-size", str(vs), "--voxel-opacity", _op_try]
    # ★ 可观测性：#97 排查时 hybrid 没有任何 argv 日志，只能靠猜 —— 与主分支同口径留痕。
    logger.info(f"[collision] {model_id} hybrid 体素 CLI: {' '.join(_args)}")
    try:
        r = _sp.run(_args, capture_output=True, timeout=900)
        ok = (r.returncode == 0 and js.is_file())
    except Exception as e:  # noqa: BLE001
        _restore_voxel(saved)
        return {"ok": False, "reason": "voxel_exc", "err": str(e)[:160]}
    if not ok:
        _restore_voxel(saved)
        return {"ok": False, "reason": "voxel_failed", "err": (r.stderr or b"")[-200:].decode("utf-8", "replace")}
    # ★ expected_size 用**实际产出网格跨度**（footprint 已按百分位裁离群 ⇒ 网格≈真实占地），
    #   与合成房间同口径；覆盖率/范围门在此≈1（不作为否决项），真正的把关是
    #   机位列可站 + 地面连续性 + 出生点连通可走面积。不用 _bounds_for（对 LOD 常返回单块小盒）。
    try:
        _gg = _VoxelGrid.load(home)
        if _gg is not None:
            exp_size = [round(_gg.num[0] * _gg.res, 2), round(_gg.num[1] * _gg.res, 2),
                        round(_gg.num[2] * _gg.res, 2)]
        else:
            exp_size = [round(fx, 2), round(wall_h, 2), round(fz, 2)]
    except Exception:  # noqa: BLE001
        exp_size = [round(fx, 2), round(wall_h, 2), round(fz, 2)]
    cam = await _saved_camera(model_id)
    # ★★ 2026-11-05 逻辑修复⑥（产物必须与"当前源的内容盒"对齐 —— 严格自证）：
    #   旧验收只问"能不能站/能不能走"，于是下面这些**源口径选错**的特征全都蒙过了门并标绿：
    #     · 网格 26.4×6.4×38.4m vs 真实内容 5.8×3.6×25.1m（4.6 倍 ⇒ 用 LOD 分块当整场源）
    #     · 可见厅延伸到 z≈+11.9 而网格只到 z=3.2 ⇒ 厅远端 8m 是隐形墙 + 走进去掉出世界
    #     · 合成地板 883㎡ 中 76.9% 落在内容范围外 ⇒ 厅外空气地板
    #   判据：X/Z 看"网格跨度 / 内容(p2..p98)跨度"倍数（>3 ⇒ 源口径可疑）；
    #         Y 看**竖直包络**（网格顶盖住内容顶、网格底低于地面 0.5m）；
    #         海报机位必须落在网格 XZ 内（否则进行走必被重定位）。
    _gg2 = _VoxelGrid.load(home)

    def _cspan(ci: int) -> float:
        return float(_np.percentile(arr2[:, ci], 100 - pct) - _np.percentile(arr2[:, ci], pct))

    content_span = [round(_cspan(_ix), 2), round(_cspan(_iy), 2), round(_cspan(_iz), 2)]
    align_issues: list = []
    # X/Z：碰撞域不该远大于内容（远大于 ⇒ 源口径错，如把 LOD 分块当整场源）
    ratio_xz = [round(exp_size[i] / max(0.5, content_span[i]), 2) for i in (0, 2)]
    if max(ratio_xz) > 3.0:
        align_issues.append(
            f"碰撞域/内容占地 XZ={ratio_xz}（{exp_size[0]}×{exp_size[2]}m vs "
            f"{content_span[0]}×{content_span[2]}m）⇒ 源口径可疑（疑似 LOD 分块或跨空间缓存）")
    # Y：不能用倍数！内容 p2..p98 的 Y 跨度只是"地面带厚度"，不是层高；
    #   竖直方向要判的是**包络**：网格顶要盖住内容顶，网格底要低于地面（否则头顶/脚下无数据）。
    _yhi_world = round(-float(_np.percentile(arr2[:, _iy], pct)), 2)        # 内容顶(世界)
    _ylo_world = round(-float(_np.percentile(arr2[:, _iy], 100 - pct)), 2)  # 内容底(世界)
    if _gg2 is not None:
        _g_top = round(_gg2.min[1] + _gg2.num[1] * _gg2.res, 2)
        _g_bot = round(_gg2.min[1], 2)
        # 底界按**地面 F** 判，不按内容 p2：内容底部那截是地板下的尘埃，
        # 要求网格去盖尘埃等于把"错源撑大的域"当成正确目标。
        if _g_top < _yhi_world or _g_bot > round(float(F) - 0.5, 2):
            align_issues.append(
                f"竖直包络不足：网格 y[{_g_bot}..{_g_top}] 未盖住内容顶 {_yhi_world} 或地面 "
                f"F={round(float(F),2)}−0.5（头顶/脚下无数据 ⇒ 引擎按『网格外=不可用』处理，"
                f"表现为隐形天花板或掉出世界）")
    if cam is not None and _gg2 is not None:
        _gmin = _gg2.min
        _gmax = [_gg2.min[i] + _gg2.num[i] * _gg2.res for i in range(3)]
        if not (_gmin[0] - 0.5 <= cam[0] <= _gmax[0] + 0.5 and _gmin[2] - 0.5 <= cam[2] <= _gmax[2] + 0.5):
            align_issues.append(
                f"海报机位 ({round(cam[0], 2)}, {round(cam[2], 2)}) 落在碰撞网格 XZ "
                f"[{round(_gmin[0], 1)}..{round(_gmax[0], 1)}]×[{round(_gmin[2], 1)}..{round(_gmax[2], 1)}] 之外"
                f"⇒ 进入行走必被重定位（实测跳位 14~43m）")
    verdict = walk_verdict(home, cam, exp_size)
    if align_issues:
        verdict = {**verdict, "ok": False, "issues": (verdict.get("issues") or []) + align_issues}
    if not verdict.get("ok"):
        _restore_voxel(saved)
        return {"ok": False, "reason": "walk_gate_failed", "issues": verdict.get("issues"),
                "content_span": content_span, "grid_over_content_xz": ratio_xz}
    _retain_backup(saved)
    try:
        size_bytes = js.stat().st_size + (bn.stat().st_size if bn.is_file() else 0)
    except OSError:
        size_bytes = 0
    url = detect_collision_url(rel)
    hz = _voxel_horizontal(js)
    mm = verdict.get("metrics") or {}

    def apply(row):
        meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        prevc = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        walk_ok = bool(hz is None or (hz[0] >= MIN_WALK_HORIZONTAL and hz[1] >= MIN_WALK_HORIZONTAL))
        meta["collision"] = {
            **prevc, "has_collision": True,
            "eligible": walk_ok, "reason": "ready" if walk_ok else "ready_but_small",
            "url": url, "horizontal": hz or prevc.get("horizontal"),
            "size": exp_size, "size_bytes": size_bytes,
            "duration_sec": round(time.time() - _t0, 1),
            "fill_strategy": "混合(真实几何+合成地板·碰撞用)",
            "source_kind": "hybrid",
            "hybrid_floor_y": round(float(F), 3),
            "hybrid_floor_source": fsrc,
            # ★ 2026-11-05：把"产物 vs 内容"的对账数字落库，界面与巡检可自证（不靠猜）
            "floor_layers": _nlayers,
            "content_span": content_span,
            "grid_over_content_xz": ratio_xz,
            "walk_ok": verdict.get("ok", True), "walk_issues": verdict.get("issues") or [],
            "walk_metrics": mm,
            "products": ["scene.voxel.json", "scene.voxel.bin"],
            "auto_voxel_note": f"混合：真实几何粗体素({vs}m, opacity={_op_try})+合成地板"
                               f"({_nlayers}层/{round(1.2, 1)}m厚, 世界 y≈{round(F, 2)}m)；"
                               f"展品/墙参与碰撞、地面连续",
            "generated_at": _now_iso(),
        }
        row.metadata_json = meta
    await _ac._update_model_row(model_id, apply)
    try:
        _ior = (mm.get("interior_obstacle_ratio") or {}).get("ratio")
        if _ior is not None and float(_ior) < 0.05:
            logger.warning(f"[collision] {model_id} 混合产物室内几乎无实体（室内阻挡率 {_ior}）"
                           f"⇒ 展墙/展品仍可能被穿过，可减小体素或提高采样精度")
    except Exception:  # noqa: BLE001 —— 只读度量，日志失败不影响产出
        pass
    return {"ok": True, "walk_area_m2": mm.get("walk_area_m2"), "floor_y": round(float(F), 2),
            "floor_src": fsrc, "voxel_size": vs, "footprint_m2": round(fx * fz),
            "kept_points": int(arr2.shape[0]), "floor_points": int(N),
            "sec": round(time.time() - _t0, 1), "continuity": mm.get("floor_continuity"),
            "size_bytes": size_bytes, "issues": verdict.get("issues"),
            # ★ 2026-11-07 只读度量：室内阻挡率（重建实验的核心验收数）
            "interior_obstacle_ratio": mm.get("interior_obstacle_ratio")}


async def submit_collision_batch(model_ids: list, force: bool = False,
                                 timeout_sec: int = 1800,
                                 opts: Optional[dict] = None) -> dict:
    """批量/单个提交入口（给 API 用）。

    - 已就绪且 force=False → 跳过（幂等，避免白跑分钟级重计算）
    - 水平 < 5m / 无源文件 → 跳过并回报原因（不浪费 GPU）
    - opts：P1 生成参数（voxel_size / carve_h / carve_r / fill_size / fill_mode），
      会经 sanitize_opts 夹紧到安全区间后整批生效
    - 返回 {batch_id, total, skipped:[{id,name,reason}], message}
    """
    from sqlalchemy import select
    from app.database import async_session_maker
    from app.models.model import Model3D
    from app.services.auto_convert import _spawn

    if not model_ids:
        return {"batch_id": "", "total": 0, "skipped": [], "message": "未指定模型"}
    # ★ 审查修复：允许传单个字符串（旧调用/手写 curl 常见），并去重防同一模型入队两次
    if isinstance(model_ids, str):
        model_ids = [model_ids]
    seen_ids, uniq = set(), []
    for mid in model_ids:
        if mid and mid not in seen_ids:
            seen_ids.add(mid)
            uniq.append(mid)
    model_ids = uniq

    o = sanitize_opts(opts)
    # ★ 提交请求即写诊断日志：出问题第一时间能对上"点了什么 / 系统收到什么参数"
    _diag("_submit", f"收到提交：ids={len(model_ids)} force={force} "
                     f"opts={json.dumps(o, ensure_ascii=False)}")

    async with async_session_maker() as db:
        rows = (await db.execute(
            select(Model3D).where(Model3D.id.in_(list(model_ids)))
        )).scalars().all()
        # ★ 2026-11-06：把库里**已存**的探针结论先取出来（回写前比对用）。
        _stored_cm = {
            str(r.id): (r.metadata_json.get("collision")
                        if isinstance(r.metadata_json, dict)
                        and isinstance(r.metadata_json.get("collision"), dict) else {})
            for r in rows
        }
        # ★ 2026-10-30 闭环控制（防重复入队）：已在跑/排队的模型直接跳过，
        #   否则连点两次会白烧一遍 GPU。
        #   ★ 关键细节：只认「新鲜」的任务（≤15 分钟有更新）——否则一次崩溃/暂停留下的
        #     陈旧 queued 行会让该模型永远被判"已有任务"而无法重新提交。
        try:
            from app.models.convert_task import ConvertTask as _CTq
            from datetime import datetime as _dtq, timezone as _tzq, timedelta as _tdq
            _busy_cut = _dtq.now(_tzq.utc) - _tdq(minutes=15)
            _busy = {
                str(mid) for (mid,) in (await db.execute(
                    select(_CTq.model_id).where(
                        _CTq.target_format == TARGET_FORMAT,
                        _CTq.status.in_(("running", "queued", "partial", "paused")),
                        _CTq.model_id.in_(list(model_ids)),
                        _CTq.updated_at >= _busy_cut.replace(tzinfo=None),   # SQLite 存 naive UTC
                    )
                )).all() if mid
            }
        except Exception:  # noqa: BLE001
            _busy = set()

    items, skipped = [], []
    streaming_ids: list = []      # 共用目录模型：先转流式/LOD，完成后再接力生成碰撞体
    # ★ 审查修复（性能）：PLY 头采样是同步 IO，逐个 await 会让 50 个模型串行 ~秒级。
    #   有界并发（6）既提速又不把磁盘打满；探针只读、互不依赖，顺序无关。
    sem = asyncio.Semaphore(6)

    async def _probe_one(r):
        async with sem:
            return await asyncio.to_thread(probe_collision, r.id, r.model_url or "")

    probes = list(await asyncio.gather(*[_probe_one(r) for r in rows])) if rows else []
    # ★ 2026-11-06（界面如实自证）：探针是活体的，但**跳过分支从不回写** ⇒ 旧结论（如 shared_dir、
    #   或早年的 horizontal_too_small）会一直挂在列表上，点「生成」时给出的却是另一套判定。
    #   这里对「结论有变」的模型异步回写（口径同复审：只写探针真值；**不允许把已有的
    #   has_collision=True 覆盖成 False**，防探针瞬时失败误伤已生成产物）。
    for row, probe in zip(rows, probes):
        try:
            prev = _stored_cm.get(str(row.id)) or {}
            changed = any(prev.get(k) != probe.get(k)
                          for k in ("reason", "eligible", "has_collision"))
            downgrade = prev.get("has_collision") is True and not probe.get("has_collision")
            if changed and not downgrade and probe.get("reason") != "probe_error":
                # 逐个 await（毫秒级单行 UPDATE）：既不依赖后台任务存活，也保证
                # 「提交返回时列表里的结论已经与刚才那次探针一致」——可被测试复现。
                await _store_probe(row.id, probe)
        except Exception as _e:  # noqa: BLE001
            logger.warning(f"[collision] {row.id[:8]} 探针结论回写失败（列表会继续显示过期结论）: {type(_e).__name__}: {_e}")
    _lod_owners = await _converted_meta_owners()
    for row, probe in zip(rows, probes):
        model_url = row.model_url or ""
        d = home_dir(row.id, model_url)
        rel = home_rel(row.id, model_url)
        if d is None or rel is None:
            # ★★ 2026-11-20（用户实锤「已转 LOD 仍被判定 shared_dir、又调度一次 2h 流式」）：
            #   「转 LOD」成功只回写 stream_url / 或回写存在几十秒窗口；只拿 model_url 判独占
            #   会把已建好的模型误判 shared_dir ⇒ 重复调度流式。这里先看本模型的 LOD 产物：
            #   stream_url 指向 converted/<stem>/lod-meta.json、归属本模型、且分块真实完整
            #   ⇒ 直接用该独占目录建碰撞，绝不重复转流式。
            _srel = url_rel(getattr(row, "stream_url", "") or "")
            if not (_srel.startswith("converted/") and _srel.endswith("/lod-meta.json")):
                # ★ stream_url 列可能只存 'streaming' 标记（本项目历史写法）⇒ 两级反查：
                #   ① 归属表里声明为本模型的；② 按源文件名推断 converted/<stem>/lod-meta.json
                #   （与 relay 的目录约定同源，且要求「无人认领或认领者就是本模型」防张冠李戴）。
                for _k, _v in _lod_owners.items():
                    if _v == str(row.id) and _k.endswith("/lod-meta.json"):
                        _srel = _k
                        break
                if not (_srel.startswith("converted/") and _srel.endswith("/lod-meta.json")):
                    try:
                        from app.services.auto_convert import model_url_to_abs
                        _abs0 = model_url_to_abs(model_url)
                        if _abs0:
                            _stem0 = os.path.splitext(os.path.basename(_abs0))[0]
                            _key0 = f"converted/{_stem0}/lod-meta.json"
                            if _lod_owners.get(_key0) in (None, str(row.id)) and _lod_product_complete(f"converted/{_stem0}"):
                                _srel = _key0
                    except Exception:  # noqa: BLE001
                        pass
            if (_srel.startswith("converted/") and _srel.endswith("/lod-meta.json")
                    and _lod_owners.get(_srel) in (None, str(row.id))   # 无人认领=改名窗口期；他人认领=拒绝
                    and _lod_product_complete(_srel[:-len("/lod-meta.json")])):
                model_url = f"/static-models/{_srel}"
                d = home_dir(row.id, model_url)
                rel = home_rel(row.id, model_url)
                if d is not None and rel is not None:
                    # ★ 探针是循环前用「共享源 model_url」算的（shared_dir）⇒ 必须按修正后的
                    #   LOD 目录重算，否则下面仍按旧 probe 判 shared_dir 跳过。
                    try:
                        probe = await asyncio.to_thread(probe_collision, row.id, model_url)
                    except Exception:  # noqa: BLE001
                        pass
        if d is None or rel is None:
            # ★ 2026-10-30 用户口径：这类模型「上传后应先转流式/LOD 形成独立目录，再生成碰撞体」。
            #   这里自动先排队做流式/LOD，并在 metadata 打 collision.pending 标记 ⇒ 转换完成后
            #   由 auto_convert._lod_task 自动接力提交碰撞体生成（用户只需点一次）。
            streaming_ids.append(row.id)
            _diag(f"{TASK_PREFIX}{row.id[:8]}", "跳过：模型与其它模型共用目录 → 待判定能否自动转流式")
            # ★ 2026-10-31：这里不再预先写「已自动转流式」的承诺。真正的结论在下面 relay
            #   判定完成后按逐个模型给出（网格源 / 产物目录被占用 都会是不同原因），
            #   否则列表会同时出现"已自动先转流式"和"网格模型无法生成"两条互相矛盾的提示。
            continue
        if probe.get("has_collision") and not force:
            skipped.append({"id": row.id, "name": row.name,
                            "reason": "碰撞体已就绪（需重建请勾选强制重建）"})
            continue
        if row.id in _busy:
            _diag(f"{TASK_PREFIX}{row.id[:8]}", "跳过：已有进行中的碰撞体任务（排队/生成中）")
            skipped.append({"id": row.id, "name": row.name,
                            "reason": "已有进行中的碰撞体任务（排队/生成中），不重复入队"})
            continue
        if row.id in _INFLIGHT:
            _diag(f"{TASK_PREFIX}{row.id[:8]}", "跳过：刚刚已提交过，正在排队")
            skipped.append({"id": row.id, "name": row.name,
                            "reason": "刚刚已提交过该模型，正在排队（不重复入队）"})
            continue
        if not probe.get("eligible") and not probe.get("has_collision"):
            reason = probe.get("reason") or "unknown"
            hint = {
                "horizontal_too_small": f"水平占地 {probe.get('horizontal')} m < {MIN_WALK_HORIZONTAL}m（引擎行走门槛）",
                "no_source": "无源文件（需 output.ply / meta.json / lod-meta.json / .ply / .sog / .spz）",
                "no_bounds": "读不到包围盒",
                "shared_dir": "该模型与其它模型共用文件目录，无法写入碰撞体（先转 LOD/流式获得独立目录再生成）",
            }.get(reason, COLLISION_REASON_CN.get(reason, reason))
            _diag(f"{TASK_PREFIX}{row.id[:8]}", f"跳过：{reason}（{hint}）探针={json.dumps(probe, ensure_ascii=False)[:400]}")
            skipped.append({"id": row.id, "name": row.name, "reason": hint})
            continue
        _INFLIGHT.add(row.id)          # 标记在途（run_collision_batch 每项结束后移除）
        # ★ 2026-11-20：请求没带 opts 时，**在提交阶段**就把该模型上次落库参数放进 item。
        #   这样批处理里的「房间/Hybrid 兜底判定」也能看到 room_mode（此前 opts=None ⇒ 房间失败后
        #   会被误判成 carve 失败而再跑一遍混合/房间，白烧 GPU）。
        _item_opts = opts if isinstance(opts, dict) and opts else None
        if _item_opts is None:
            _prev_opts = (_stored_cm.get(str(row.id)) or {}).get("opts")
            if isinstance(_prev_opts, dict) and _prev_opts:
                _item_opts = dict(_prev_opts)
        items.append((
            row.id, d, rel, model_url, probe, row.name,
            (row.model_url_fallback or "",
             (row.metadata_json or {}).get("original_url") if isinstance(row.metadata_json, dict) else ""),
            _item_opts,
        ))
        # ★ 2026-10-30：提交即落库探针结果 —— 让列表/弹窗在「生成中」就能看到
        #   水平占地等关键指标（此前要等生成完成写 metadata 才有值，用户只能看到"待分析"）。
        try:
            _spawn(_store_probe(row.id, probe))
        except Exception as _e:  # noqa: BLE001
            logger.warning(f"[collision] {row.id[:8]} 提交时探针落库调度失败（生成中看不到水平占地等指标）: {type(_e).__name__}: {_e}")

    # ★ 共用目录模型：打 pending 标记 + 立刻排队做流式/LOD（完成后 _lod_task 自动接力碰撞体）
    if streaming_ids:
        try:
            from app.services.auto_convert import model_url_to_abs, LOD_EXTS
            from app.utils.model_path import get_models_root
            _rows_by_id = {str(r.id): r for r in rows}
            _conv_root = get_models_root() / "converted"
            _owners = await _converted_meta_owners()
            taken: set = set()   # 本批次内已占用的 converted/<主名>/（同批同名源）
            relay: list = []
            for _mid in list(streaming_ids):
                _r = _rows_by_id.get(_mid)
                _name = _r.name if _r is not None else _mid[:8]
                _url = (_r.model_url if _r is not None else "") or ""
                _abs = model_url_to_abs(_url)
                if not _abs or not os.path.isfile(_abs):
                    skipped.append({"id": _mid, "name": _name,
                                    "reason": "源文件不在磁盘上，无法转流式（请重新上传模型文件）"})
                    streaming_ids.remove(_mid)
                    continue
                # ★ 2026-10-31 审查修复（实测本库 91 个"共用目录"模型里 42 个是 .glb/.gltf/.stl）：
                #   网格模型既不能喂 splat-transform 建 LOD，也就永远拿不到独立目录。此前一律
                #   进「自动转流式」队列 ⇒ 白跑一遍分钟级重活、留一条失败记录，用户看不到原因。
                _ext = os.path.splitext(_abs)[1].lower()
                if _ext not in LOD_EXTS:
                    skipped.append({"id": _mid, "name": _name,
                                    "reason": f"{_ext} 是网格模型，不是高斯泼溅点云源 ⇒ 无法生成体素碰撞体"
                                              f"（行走模式需要 .ply/.sog/.spz/.splat/.ksplat/.lcc）"})
                    streaming_ids.remove(_mid)
                    continue
                # 同名占用预检：converted/<源主名>/ 是「上传自动 LOD」的既有目录约定。
                # 磁盘上已有 lod-meta.json 且它不属于本模型 ⇒ 是另一个同名源（或已删模型的孤儿）
                # 的产物；直接复用 = 张冠李戴，碰撞体错位比没有碰撞体更危险 ⇒ 跳过并给出可执行方案。
                # 属于本模型（此前点过「转 LOD」只回写了 stream_url）⇒ 放行接力：_lod_task 见产物
                # 已在会跳过重算、只把 model_url 指过去，碰撞体立刻有落点（分钟级重活零开销）。
                _stem = os.path.splitext(os.path.basename(_abs))[0]
                _key = f"converted/{_stem}/lod-meta.json"
                if _stem in taken or ((_conv_root / _stem / "lod-meta.json").exists()
                                      and _owners.get(_key) != _mid):
                    skipped.append({"id": _mid, "name": _name,
                                    "reason": f"流式产物目录 {_key} 已存在且属于另一个模型 ⇒ 不复用别人的产物。"
                                              f"请把源文件改成唯一文件名后重新上传再提交"})
                    streaming_ids.remove(_mid)
                    continue
                taken.add(_stem)
                relay.append((_mid, _abs, _url, _name))
                skipped.append({"id": _mid, "name": _name,
                                "reason": "该模型与其它模型共用文件目录 → 已自动先转流式（生成独立目录），"
                                          "完成后自动生成碰撞体"})
            for _mid, _abs, _expect, _name in relay:
                try:
                    await _mark_collision_pending(_mid, True)
                except Exception as _e:  # noqa: BLE001
                    logger.warning(f"[collision] {_mid[:8]} 打 collision.pending 失败（转完流式后不会自动接力生成碰撞体）: {type(_e).__name__}: {_e}")
            if relay:
                _spawn(_stream_then_collision(relay))
                logger.info(f"[collision] {len(relay)} 个共用目录模型已自动排队转流式，完成后自动生成碰撞体")
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[collision] 自动转流式排队失败（忽略）: {e}")

    if not items:
        resp = {
            "batch_id": "", "total": 0, "skipped": skipped,
            "queue_paused": False,
            # ★ 2026-10-31 审查修复：全批都是「共用目录」时这里曾漏掉 streaming_scheduled，
            #   前端「N 个模型已自动先转流式」的提示线永远不出现（用户点了没反应，以为坏了）。
            "streaming_scheduled": len(streaming_ids),
            "message": f"没有可生成的模型（跳过 {len(skipped)} 个）",
        }
        if skipped:
            resp["message"] += "：" + "；".join(sorted({s["reason"] for s in skipped}))[:200]
        if streaming_ids:
            resp["message"] += (f"；另有 {len(streaming_ids)} 个共用目录的模型已自动先转流式，"
                                f"完成后再生成碰撞体")
        return resp

    # ★★ 2026-10-30 用户反馈修复：提交后「转换记录」页看不到任务。
    #   原因：原来只有等后台真正开跑（拿到机器级锁）才写 DB 行，排队/暂停期间页面是空的。
    #   现在提交即写一条「排队中」行，页面/列表立刻可见。
    try:
        from app.api.v1.model_convert import _upsert_db_record as _upsert
        # ★ 2026-10-30 闭环修复：重新提交时清掉历史遗留的「取消/强制启动」标记，
        #   否则一次「停止」会让该模型之后每次提交都立刻被中止（DB 行永远停在排队中）。
        try:
            from app.api.v1.model_convert import _CANCELLED_TASKS as _CAN, _FORCE_START_TASKS as _FRC
            for (mid0, *_rest) in items:
                _tid0 = f"{TASK_PREFIX}{mid0[:8]}"
                _CAN.discard(_tid0)
                _FRC.discard(_tid0)
        except Exception:  # noqa: BLE001
            pass
        for (mid, home_i, rel_i, url_i, probe_i, name_i, _extra, _o) in items:
            tid = f"{TASK_PREFIX}{mid[:8]}"
            try:
                await _upsert(
                    tid, "queued", 0,
                    "碰撞体已排队（全机串行，前一个完成后自动开始）",
                    file_name=f"碰撞体 · {name_i}" if name_i else f"碰撞体 · {mid[:8]}",
                    target_format=TARGET_FORMAT,
                    model_id=mid,
                    output_path=str(_voxel_paths(home_i)[0]),
                )
            except Exception:  # noqa: BLE001 —— 落库失败不影响任务
                pass
    except Exception:  # noqa: BLE001
        pass

    import uuid as _uuid
    batch_id = f"{BATCH_PREFIX}{str(_uuid.uuid4())[:8]}"
    _mark(batch_id, status="running", total=len(items))
    _spawn(run_collision_batch(batch_id, items))
    _paused = False
    try:
        _paused = bool(queue_state().get("paused"))
    except Exception:  # noqa: BLE001
        pass
    return {
        "batch_id": batch_id,
        "total": len(items),
        "skipped": skipped,
        "queue_paused": _paused,
        # ★ 共用目录的模型：自动先转流式/LOD（生成独立目录），完成后自动接力生成碰撞体
        "streaming_scheduled": len(streaming_ids),
        "message": (
            f"已提交 {len(items)} 个模型的碰撞体生成（服务端全机串行，与 LOD 建造排队互斥）"
            + (f"；跳过 {len(skipped)} 个" if skipped else "")
            + (f"；另有 {len(streaming_ids)} 个共用目录的模型已自动先转流式，完成后再生成碰撞体"
               if streaming_ids else "")
            + ("；⚠ 队列当前处于暂停状态，点「继续队列」才会开始跑" if _paused else "")
        ),
    }


async def submit_auto_batch(limit: int = 50, opts: Optional[dict] = None,
                           examine: int = 800) -> dict:
    """【B】自动挑选全库候选并排队生成（服务端串行，绝不影响前台性能）。

    挑选口径（与列表「碰撞体」列完全同源，避免第三套判定）：
      ① 已 approved；② 尚无碰撞体产物；③ 探针缓存未被判死（尺寸不足/无源的不再重复分析）；
      ④ 其余交给 submit_collision_batch 逐个探针+二次筛选（它是唯一真源）。
    排序：file_size 升序 —— 小模型先出结果，长批次也能尽快看到「已就绪」，失败早发现。
    返回里带 candidates/truncated/skipped_reasons 便于前端解释「为什么只有 N 个」。
    """
    from sqlalchemy import select
    from app.database import async_session_maker
    from app.models.model import Model3D
    from app.utils.model_path import detect_collision_url

    async with async_session_maker() as db:
        rows = (await db.execute(
            select(Model3D).where(Model3D.status == "approved").limit(examine)
        )).scalars().all()

    cands, reasons = [], {}
    # ★★ 2026-11-04（用户诉求「触发前是否做好了分析条件」）：**不再拿缓存 reason 判死**。
    #   模型转完 LOD 后目录/源文件都变了，上传时的旧探针（如 shared_dir）会把已合格的模型
    #   在一键生成里静默跳过（冰河期实测：LOD 已完成、探针早已 ready_to_generate，却因缓存
    #   仍显示"共用目录"被排除）。这里就地重新探针并顺手刷新缓存（列表标签也随之变新鲜）。
    #   成本控制：便宜的目录/已有产物判定先做；剩下的按体积升序探测，最多 200 个/批 20 并发。
    _todo = []
    for row in rows:
        model_url = row.model_url or ""
        rel = home_rel(row.id, model_url)
        if rel is None:
            # ★ 这类模型不能直接写碰撞体（会与同目录其它模型互相覆盖）；
            #   自动批量里不纳入（避免一次点出几十个流式重活），但提示用户单独点即可自动先转流式。
            reasons["共用目录（需先转流式，单独点生成即可自动转）"] = \
                reasons.get("共用目录（需先转流式，单独点生成即可自动转）", 0) + 1
            continue
        if detect_collision_url(rel):
            reasons["已就绪"] = reasons.get("已就绪", 0) + 1
            continue
        _todo.append(row)

    _LBL = {
        "horizontal_too_small": "尺寸 <5m（引擎行走门槛）",
        "no_source": "无可体素化源文件",
        "no_bounds": "读不到包围盒",
        "ready_but_small": "已有产物但 <5m",
        "shared_dir": "与其它模型共用目录（无法落碰撞体）",
    }
    _todo.sort(key=lambda r: (r.file_size or 0))
    _want = max(1, int(limit))
    _probe_budget = 200
    for _i in range(0, min(len(_todo), _probe_budget), 20):
        _chunk = _todo[_i:_i + 20]
        _pres = await asyncio.gather(*[
            probe_and_store(r.id, r.model_url or "", auto_build=False) for r in _chunk
        ])
        for row, p in zip(_chunk, _pres):
            if not p.get("eligible"):
                _why = str(p.get("reason") or "不合格")
                _lbl = _LBL.get(_why, _why)
                reasons[_lbl] = reasons.get(_lbl, 0) + 1
                continue
            cands.append(row)
            if len(cands) >= _want:
                break
        if len(cands) >= _want:
            break

    cands.sort(key=lambda r: (r.file_size or 0))
    picked = cands[:max(1, limit)]
    truncated = max(0, len(cands) - len(picked))
    if not picked:
        return {
            "batch_id": "", "total": 0, "candidates": 0, "truncated": 0,
            "skipped": [], "skipped_reasons": reasons,
            "message": f"没有可生成的模型（已就绪/不合格 {sum(reasons.values())} 个）",
        }

    res = await submit_collision_batch([r.id for r in picked], force=False, opts=opts)
    res["candidates"] = len(cands)
    res["truncated"] = truncated
    res["skipped_reasons"] = reasons
    if truncated:
        res["message"] = (res.get("message") or "") + f"；另有 {truncated} 个候选未纳入本批（可再点一次）"
    return res


def cleanup_legacy_collision_dirs() -> int:
    """清理历史遗留的独立任务目录（converted/auto-col-* 与 converted/batch-col-*）。

    ★ 2026-10-30 布局统一后不再产生这类目录（状态改写到「模型目录/collision/」，
      批次状态写单个 .collision-batches.json）。这里把旧版本留下的删掉，恢复整洁。
      只删任务状态目录（status.json / run.log / batch.json），**不碰任何产物**。
    """
    removed = 0
    try:
        from app.api.v1.model_convert import OUTPUT_DIR
        if not OUTPUT_DIR.is_dir():
            return 0
        for pattern in (f"{TASK_PREFIX}*", f"{BATCH_PREFIX}*"):
            for d in OUTPUT_DIR.glob(pattern):
                try:
                    if not d.is_dir():
                        continue
                    # 只删"看起来是任务状态目录"的（不含任何产物文件），保守起见
                    names = {p.name for p in d.iterdir()}
                    if names & {"scene.voxel.json", "scene.voxel.bin", "meta.json", "lod-meta.json"}:
                        continue
                    if names <= {"status.json", "run.log", "batch.json", "norm"} or "status.json" in names or "batch.json" in names:
                        shutil.rmtree(d, ignore_errors=True)
                        removed += 1
                except OSError:
                    continue
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[collision] 旧任务目录清理跳过: {e}")
    if removed:
        logger.info(f"[collision] 已清理 {removed} 个历史遗留的碰撞体任务目录（converted/auto-col-* 等）")
    return removed


def migrate_legacy_collision_layout() -> int:
    """整理历史布局 → 统一定稿布局（产物直接放模型目录，不建任何子目录）。

    处理三类历史痕迹（幂等，只动碰撞体自己的文件）：
      ① <模型目录>/collision/scene.voxel.*  → 上移到 <模型目录>/，并删除空的 collision/；
      ② <模型目录>/collision/status.json|run.log|.norm → 直接删除（状态现在只进 DB）；
      ③ <模型目录>/.norm_* 残留 → 删除。
    """
    moved = 0
    try:
        from app.utils.model_path import get_models_root, COLLISION_SUBDIR
        root = get_models_root()
        if not root.is_dir():
            return 0
        for cdir in root.glob(f"**/{COLLISION_SUBDIR}"):
            try:
                if not cdir.is_dir():
                    continue
                model_dir = cdir.parent
                for name in ("scene.voxel.json", "scene.voxel.bin",
                             "scene.voxel.json.colbak", "scene.voxel.bin.colbak",
                             "scene.collision.glb", "scene.collision.gltf"):
                    src = cdir / name
                    if not src.exists():
                        continue
                    dst = model_dir / name
                    if dst.exists():
                        continue
                    shutil.move(str(src), str(dst))
                    moved += 1
                # 状态/日志/临时：直接清掉
                for junk in ("status.json", "run.log"):
                    try:
                        (cdir / junk).unlink(missing_ok=True)
                    except OSError:
                        pass
                try:
                    shutil.rmtree(cdir / ".norm", ignore_errors=True)
                    cdir.rmdir()      # 仅当为空
                except OSError:
                    pass
            except OSError as e:
                logger.debug(f"[collision] 旧 collision/ 目录整理跳过 {cdir}: {e}")
        # 模型目录里可能残留 .norm_*（归一化兜底用）
        for junk in root.glob("**/.norm_*"):
            try:
                if junk.is_dir():
                    shutil.rmtree(junk, ignore_errors=True)
            except OSError:
                pass
        # 批次状态文件旧位置（models/converted/.collision-batches.json）→ 新位置 logs/
        try:
            from app.api.v1.model_convert import OUTPUT_DIR as _OD
            _old = _OD / ".collision-batches.json"
            if _old.exists():
                _new = _batch_state_file()
                if _new is not None and not _new.exists():
                    _new.parent.mkdir(parents=True, exist_ok=True)
                    shutil.move(str(_old), str(_new))
                    logger.info("[collision] 批次状态文件已迁移到 logs/.collision-batches.json")
                else:
                    _old.unlink(missing_ok=True)
        except Exception as _e:  # noqa: BLE001
            logger.warning(f"[collision] 旧批次状态文件迁移后未能删除（可能残留两处状态源）: {type(_e).__name__}: {_e}")
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] 旧布局迁移失败（忽略）: {e}")
    if moved:
        logger.info(f"[collision] 已把 {moved} 个碰撞体文件上移到模型目录（取消 collision/ 子目录）")
    return moved


async def overview() -> dict:
    """【全局入口】生成任务总览：碰撞体候选/已就绪/进行中 + LOD 待建数（一次遍历算出）。

    给「执行生成」抽屉用：让管理员在任何页面都能看到"还能生成多少 / 正在跑多少"，
    不必先点开某个模型。全部口径与列表列一致（detect_collision_url + metadata 缓存）。
    """
    from sqlalchemy import select, func
    from app.database import async_session_maker
    from app.models.model import Model3D
    from app.models.convert_task import ConvertTask
    from app.utils.model_path import detect_collision_url, resolve_collision_dir, get_models_root

    async with async_session_maker() as db:
        rows = (await db.execute(
            select(Model3D).where(Model3D.status == "approved")
        )).scalars().all()
        # 进行中的转换任务（碰撞体 / LOD）计数
        active = (await db.execute(
            select(ConvertTask.target_format, func.count(ConvertTask.id))
            .where(ConvertTask.status.in_(("running", "queued", "partial", "paused")))
            .group_by(ConvertTask.target_format)
        )).all()

    stat = {
        "total": len(rows), "ready": 0, "eligible": 0, "ineligible": 0,
        "unanalyzed": 0, "lod_pending": 0, "no_source": 0,
    }
    root = get_models_root()
    for row in rows:
        mu = row.model_url or ""
        rel = resolve_collision_dir(row.id, mu) or ""
        ready = bool(detect_collision_url(rel))
        # ★ 必须拷一份新 dict：Column(JSON) 没有 MutableDict 变更跟踪，
        #   原地改完再赋回同一对象 ⇒ SQLAlchemy 认为属性没变 ⇒ 不发 UPDATE，
        #   碰撞体元数据（has_collision/walk_ok/opts…）永远落不了库。
        meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        cm = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        if ready:
            stat["ready"] += 1
        elif cm.get("eligible"):
            stat["eligible"] += 1
        elif cm.get("reason") in ("horizontal_too_small", "no_source", "no_bounds", "ready_but_small"):
            stat["ineligible"] += 1
            if cm.get("reason") == "no_source":
                stat["no_source"] += 1
        else:
            stat["unanalyzed"] += 1
        # LOD 待建：高斯格式 + ≥30MB + 目录里没有 lod-meta.json（与 should_build_lod 同口径）
        try:
            fmt = (row.format or "").lower()
            if fmt in ("ply", "splat", "spz", "sog", "ksplat", "lcc", "streaming") and (row.file_size or 0) >= 30 * 1024 * 1024:
                if rel and not (root / rel / "lod-meta.json").exists():
                    stat["lod_pending"] += 1
        except OSError:
            pass

    busy = {str(t): int(n) for t, n in active}
    stat["collision_running"] = busy.get(TARGET_FORMAT, 0)
    stat["lod_running"] = sum(v for k, v in busy.items() if k in ("lod-sog", "sog-lod"))
    stat["queue"] = queue_state()
    return stat


async def reap_stale_collision_tasks(
    max_age_ms: int = 15 * 60 * 1000,
    max_auto_retries: Optional[int] = None,
) -> int:
    """回收「僵尸」碰撞体任务，并**自动重新排队**（不用人工点重试）。

    ★ 2026-10-30 实测：苏州第一丝厂 / 丽水莲都 两台都因为"服务重启"被打断，DB 停在 running，
      重启后变成 failed，用户得一个个手点「重试生成」——这与"避免出现生成失败"的诉求相悖。
      现在的闭环：
        ① >15 分钟无心跳且不在存活进程表 ⇒ 判为中断（碰撞体任务每 60s 心跳写 DB，不会误杀）；
        ② 若该模型还没有产物，且自动重试次数 < 2（记录在 metadata.collision.auto_retries，
           成功后清零）⇒ **自动重新入队**，服务重启后任务自己接着跑；
        ③ 已有产物 / 已重试 2 次 / 命中崩溃循环 ⇒ 只标失败，避免反复烧机器。
    只在启动时（或显式调用）执行，不会误杀活着的任务。
    返回被回收的任务数。
    """
    from datetime import datetime as _dt, timezone as _tz, timedelta as _td
    from sqlalchemy import select as _sel
    from app.database import async_session_maker
    from app.models.convert_task import ConvertTask
    from app.models.model import Model3D

    if max_auto_retries is None:
        try:
            max_auto_retries = max(0, int(os.environ.get("COLLISION_MAX_AUTO_RETRIES", "2")))
        except Exception:  # noqa: BLE001
            max_auto_retries = 2
    reaped = 0
    retry_ids: list[str] = []
    try:
        # 存活进程表（CLI 正在跑就不动它）
        try:
            from app.api.v1.model_convert import _RUNNING_PROCS
            alive = set(_RUNNING_PROCS.keys())
        except Exception:  # noqa: BLE001
            alive = set()

        cutoff = _dt.now(_tz.utc) - _td(milliseconds=max_age_ms)
        async with async_session_maker() as db:
            rows = (await db.execute(
                _sel(ConvertTask).where(
                    ConvertTask.target_format == TARGET_FORMAT,
                    ConvertTask.status.in_(("running", "queued", "partial", "paused")),
                )
            )).scalars().all()
            for r in rows:
                # 防御：只处理碰撞体任务（避免误伤 LOD/流式任务）
                if (getattr(r, "target_format", None) or "") != TARGET_FORMAT:
                    continue
                if r.task_id in alive:
                    continue
                ua = getattr(r, "updated_at", None)
                if ua is not None and ua.tzinfo is None:
                    ua = ua.replace(tzinfo=_tz.utc)
                if ua is not None and ua >= cutoff:
                    continue
                r.status = "failed"
                r.progress = 0
                _base = "任务已中断（服务重启/进程退出，状态未收尾）"
                # —— 判断能否自动重试（没产物 + 次数没用完）——
                will_retry = False
                tries = 0
                if r.model_id:
                    try:
                        mrow = (await db.execute(
                            _sel(Model3D).where(Model3D.id == r.model_id)
                        )).scalar_one_or_none()
                        if mrow is not None:
                            meta = dict(mrow.metadata_json or {}) if isinstance(mrow.metadata_json, dict) else {}
                            col = dict(meta.get("collision") or {}) if isinstance(meta.get("collision"), dict) else {}
                            tries = int(col.get("auto_retries") or 0)
                            # 已有产物就不用重跑
                            try:
                                from app.utils.model_path import detect_collision_url, resolve_collision_dir
                                _has = bool(detect_collision_url(
                                    resolve_collision_dir(mrow.id, mrow.model_url or "")))
                            except Exception:  # noqa: BLE001
                                _has = False
                            if not _has and tries < max_auto_retries:
                                col["auto_retries"] = tries + 1
                                meta["collision"] = col
                                mrow.metadata_json = meta
                                will_retry = True
                                retry_ids.append(mrow.id)
                    except Exception as e:  # noqa: BLE001 —— 重试判定失败就只标失败
                        logger.debug(f"[collision] 自动重试判定失败 {r.task_id}: {e}")
                r.message = (_base + f"，已自动重新排队（第 {tries + 1} 次自动重试）" if will_retry
                             else _base + "，已标记失败（可手动点「重试生成」）")
                reaped += 1
            if reaped:
                await db.commit()
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[collision] 僵尸任务回收失败（忽略）: {e}")
        return reaped
    if reaped:
        logger.warning(f"[collision] 回收 {reaped} 个中断的碰撞体任务"
                       f"（其中自动重排 {len(retry_ids)} 个）")
    # —— 重排必须在 session 关闭后做（submit 会自己开事务）——
    for mid in retry_ids:
        try:
            await submit_collision_batch([mid], force=False)
            logger.info(f"[collision] 已自动重新排队: {mid}")
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[collision] 自动重排失败 {mid}: {e}")
    return reaped


def collision_batch_status(limit: int = 20) -> dict:
    """返回最近批次状态（最新在前）：磁盘持久态（单个 JSON）+ 内存实时态合并（内存优先）。"""
    merged: dict = {}
    # ① 磁盘：跨重启 / 跨进程可见（单个 .collision-batches.json，不建目录）
    try:
        for bid, st in _read_batches_disk().items():
            if isinstance(st, dict) and st.get("batch_id"):
                merged[st["batch_id"]] = st
    except Exception as e:  # noqa: BLE001 —— 读不到就只用内存态
        logger.debug(f"[collision] 读批次归档失败: {e}")
    # ② 内存：最新（含刚创建还没落盘的）
    merged.update(COLLISION_BATCHES)

    items = sorted(merged.items(), key=lambda kv: kv[1].get("updated_at", ""), reverse=True)
    for stale_id, _ in items[limit:]:
        COLLISION_BATCHES.pop(stale_id, None)      # 内存只保留最近 N，磁盘归档自然留存
    return {"batches": [{"batch_id": bid, **st} for bid, st in items[:limit]]}


async def probe_models(model_ids: Optional[list] = None, only_missing: bool = True,
                       max_models: int = 300) -> dict:
    """批量探针（补历史模型标记）。缺省扫全部 approved 模型（上限 max_models，防接口超时）。

    ★ 审查修复：原来是「逐个 await + 全表扫」，263 个模型时会把 HTTP 请求拖到数十秒
      （前端 axios 30s 就断）。现改为有界并发（4：probe 内有 DB 写，SQLite 并发写要克制），
      并加上限与 truncated 标记 —— 超限分批再点一次即可（默认只补未分析的，天然续跑）。
    """
    from sqlalchemy import select
    from app.database import async_session_maker
    from app.models.model import Model3D

    async with async_session_maker() as db:
        q = select(Model3D)
        if model_ids:
            q = q.where(Model3D.id.in_(list(model_ids)))
        else:
            q = q.where(Model3D.status == "approved")
        rows = list((await db.execute(q)).scalars().all())

    skipped_probed = 0
    todo = []
    for row in rows:
        # ★ 必须拷一份新 dict：Column(JSON) 没有 MutableDict 变更跟踪，
        #   原地改完再赋回同一对象 ⇒ SQLAlchemy 认为属性没变 ⇒ 不发 UPDATE，
        #   碰撞体元数据（has_collision/walk_ok/opts…）永远落不了库。
        meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        prev = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        if only_missing and not model_ids and prev.get("probed_at"):
            skipped_probed += 1
            continue
        todo.append(row)
    truncated = max(0, len(todo) - max_models)
    todo = todo[:max_models]

    probed = eligible = ready = 0
    results = []
    sem = asyncio.Semaphore(4)
    lock = asyncio.Lock()

    async def _one(row):
        nonlocal probed, eligible, ready
        async with sem:
            p = await probe_and_store(row.id, row.model_url or "")
        async with lock:
            probed += 1
            if p.get("has_collision"):
                ready += 1
            elif p.get("eligible"):
                eligible += 1
            results.append({
                "id": row.id, "name": row.name,
                "has_collision": p.get("has_collision", False),
                "eligible": p.get("eligible", False),
                "reason": p.get("reason"),
                "reason_text": COLLISION_REASON_CN.get(p.get("reason"), p.get("reason")),
                "horizontal": p.get("horizontal"),
            })

    if todo:
        await asyncio.gather(*[_one(r) for r in todo], return_exceptions=True)

    msg = f"已分析 {probed} 个模型：已就绪 {ready} 个，可生成 {eligible} 个"
    # ★ 2026-10-30：单模型「仅分析」要给出**结论式**反馈（用户点了按钮必须立刻知道满不满足）
    if model_ids and len(results) == 1:
        r = results[0]
        hz = r.get("horizontal")
        hz_text = f"{hz[0]}×{hz[1]}m" if isinstance(hz, list) and len(hz) == 2 else "尺寸待定"
        if r["has_collision"]:
            msg = f"分析完成：已就绪（水平 {hz_text}），前台会显示「行走 Walk」"
        elif r["eligible"]:
            msg = f"分析完成：满足行走条件（水平 {hz_text} ≥ 5m），可生成碰撞体"
        else:
            msg = f"分析完成：不满足行走 —— {COLLISION_REASON_CN.get(r.get('reason'), r.get('reason') or '未知')}"
    if skipped_probed:
        msg += f"（{skipped_probed} 个此前已分析过，已跳过）"
    if truncated:
        msg += f"；本次上限 {max_models} 个，还有 {truncated} 个未分析，请再点一次"
    return {
        "probed": probed, "ready": ready, "eligible": eligible,
        "skipped": skipped_probed, "truncated": truncated,
        "message": msg,
        "results": results[:200],
    }


async def reaudit(model_ids: Optional[list] = None, apply: bool = False,
                  max_models: int = 200) -> dict:
    """按现行标准重判已有碰撞体产物（只读判定；apply=True 且判据齐全才回写三键）。

    为什么需要它：判据会升级（体素数改成估计值、新增几何验收门、floor-fill 封顶），
    旧产物因此存在两种失真——「标着达标其实走不动」和「标着不达标其实能用」。
    没有可重放的复审，闭环就只在「生成那一刻」成立：产物还在，结论已经过期。

    ★ 口径纪律（本函数最容易改错的地方）：几何门的「覆盖率/范围」判据要拿**模型自身
      尺寸**当分母，而这个尺寸必须是生成当时用同一套取法（世界系 + 离群点验真）算出的
      metadata.collision.size。缺 size 的旧产物**不做回填**：lod-meta.json 的 tree.bound、
      SOG 索引的量化范围、sceneBounds 的裁剪前范围都是**另一种口径**，拿来判会把正常
      产物误判成孤岛/超范围，还会覆盖掉生成期的真实结论。⇒ 这类产物只出 partial 结论、
      不回写，并在结果里指向「重建补齐」（走正常生成流程，size 会随新产物一起落库）。
    """
    from sqlalchemy import select
    from app.database import async_session_maker
    from app.models.model import Model3D

    async with async_session_maker() as db:
        q = select(Model3D)
        if model_ids:
            q = q.where(Model3D.id.in_(list(model_ids)))
        else:
            q = q.where(Model3D.status == "approved")
        rows = list((await db.execute(q)).scalars().all())

    todo = []
    skipped_no_product = 0
    for row in rows:
        meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        cm = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        if not cm.get("has_collision"):
            # ★ 2026-11-06（复审盲区修复）：盘上有 scene.voxel.json、但库里没有 has_collision 的
            #   老批次产物（探测早于产物 / 元数据丢失），原实现直接 skipped ⇒ 复审与巡检永远
            #   看不见它们，而 viewer 仍会把它当碰撞体启用行走。这里按同一真源补探：
            #   能定位到产物就照常送判（缺 size ⇒ 只能出 partial 结论，**不回写**，只如实列出）。
            from app.utils.model_path import get_models_root, resolve_collision_dir
            _rel = resolve_collision_dir(row.id, row.model_url or "")
            if not _rel or not (get_models_root() / _rel / "scene.voxel.json").exists():
                skipped_no_product += 1
                continue
        todo.append((row, meta, cm))
    truncated = max(0, len(todo) - max_models)
    todo = todo[:max_models]

    sem = asyncio.Semaphore(4)

    async def _judge(row, cm):
        async with sem:
            home = home_dir(row.id, row.model_url or "")
            if home is None or not home.is_dir():
                return {"verdict": "error", "ok": False, "issues": ["产物目录不可解析"],
                        "metrics": {}, "cam": None, "size": None, "brief": {}}
            size = cm.get("size") if isinstance(cm.get("size"), list) else None
            cam = await _saved_camera(row.id)
            chk = await asyncio.to_thread(walk_verdict, home, cam, size)
            m = chk.get("metrics") or {}
            return {
                "verdict": "full" if size else "partial",
                "ok": bool(chk.get("ok", True)),
                "issues": chk.get("issues") or [],
                "metrics": m,
                "cam": cam, "size": size,
                "brief": {
                    "grid_span": m.get("grid_span"), "coverage": m.get("coverage"),
                    "range_ratio": m.get("range_ratio"),
                    "camera_in_grid": m.get("camera_in_grid"),
                    "camera_column": m.get("camera_column"),
                    "walk_area_m2": m.get("walk_area_m2"),
                },
            }

    judged = await asyncio.gather(
        *[_judge(r, cm) for r, _met, cm in todo], return_exceptions=True)

    audited = full = partial = changed = written = 0
    results = []
    for (row, meta, cm), j in zip(todo, judged):
        if isinstance(j, Exception):
            results.append({"id": row.id, "name": row.name, "verdict": "error",
                            "issues": [f"复审异常: {str(j)[:120]}"]})
            continue
        audited += 1
        if j["verdict"] == "full":
            full += 1
        else:
            partial += 1
        old_ok = cm.get("walk_ok")
        new_ok = j["ok"]
        old_issues = list(cm.get("walk_issues") or [])
        is_changed = (old_ok != new_ok) or (old_issues != list(j["issues"]))
        changed += 1 if is_changed else 0
        # ★ 2026-11-05（严格审查后修）：原实现只在「结论变化」时回写 ⇒ 判据升级后
        #   "结论不变但指标缺项"的产物永远补不上。实测丽水摄影/哈美术馆/宁夏三个产物
        #   都缺 walk_area_engine_m2（该口径是 2026-11-05 才加的）⇒ 界面这一列永久空白。
        #   改为「结论或指标有变化就回写」；且**合并而非替换**：只覆盖本次真正重算出的
        #   非 None 键，旧键（voxels/plane/node_density/...）全部保留 —— 否则复审会把
        #   更丰富的旧指标削掉，属反向退步。
        old_metrics = dict(cm.get("walk_metrics") or {})
        new_metrics = {k: v for k, v in (j.get("metrics") or {}).items() if v is not None}
        merged_metrics = {**old_metrics, **new_metrics}
        metrics_changed = merged_metrics != old_metrics
        entry = {
            "id": row.id, "name": row.name, "verdict": j["verdict"],
            "walk_ok_before": old_ok, "walk_ok_after": new_ok, "changed": is_changed,
            "metrics_changed": metrics_changed,
            "size": j["size"], "camera": j["cam"],
            "issues": j["issues"], "metrics": j["brief"],
        }
        if apply and (is_changed or metrics_changed) and j["verdict"] == "full":
            # ★ 必须拷一份新 dict：Column(JSON) 没有 MutableDict 变更跟踪，
            #   原地改完再赋回同一对象 ⇒ SQLAlchemy 认为属性没变 ⇒ 不发 UPDATE。
            new_meta = dict(meta)
            new_cm = dict(cm)
            new_cm["walk_ok"] = new_ok
            new_cm["walk_issues"] = list(j["issues"])
            new_cm["walk_metrics"] = merged_metrics
            new_cm["reaudited_at"] = _now_iso()
            new_meta["collision"] = new_cm
            async with async_session_maker() as db:
                r2 = await db.get(Model3D, row.id)
                if r2 is not None:
                    r2.metadata_json = new_meta
                    await db.commit()
                    written += 1
        elif apply and (is_changed or metrics_changed) and j["verdict"] == "partial":
            entry["not_written"] = "缺生成期 size（覆盖/范围未判定）⇒ 不回写，重建后自动补齐"
        results.append(entry)

    _metrics_changed_n = sum(1 for e in results if e.get("metrics_changed"))
    msg = (f"复审 {audited} 个产物：完整判定 {full} 个，"
           f"部分判定（缺 size）{partial} 个，结论有变化 {changed} 个，"
           f"指标补齐/更新 {_metrics_changed_n} 个")
    if apply:
        msg += f"；已回写 {written} 个"
        if partial:
            msg += f"（{partial} 个缺 size 未回写，需重建）"
    else:
        msg += "；本次为试运行（apply=false 不落库）"
    if truncated:
        msg += f"；本次上限 {max_models} 个，还有 {truncated} 个未复审，请再点一次"
    return {
        "audited": audited, "full": full, "partial": partial,
        "changed": changed, "written": written,
        "skipped_no_product": skipped_no_product, "truncated": truncated,
        "applied": bool(apply), "message": msg,
        "results": results[:200],
    }


# ==================== D. 与其它流水线的协同 ====================
def migrate_collision(old_url: str, new_url: str, model_id: str) -> bool:
    """model_url 被改写（LOD 升级 / 换目录）时，把碰撞体跟着搬家。

    ★ 闭环缺口（2026-10-29 审计修复）：上传时生成的碰撞体在上传目录，若随后自动升级为
      分级 LOD（model_url → converted/<stem>/lod-meta.json），前端 ?collision= 会指向旧目录，
      列表探测也找不到 ⇒ 行走按钮消失。这里用同卷 rename（O(1)）跟着搬，失败仅告警。
    """
    try:
        if not old_url or not new_url or old_url == new_url:
            return False
        old_rel, new_rel = home_rel(model_id, old_url), home_rel(model_id, new_url)
        if not old_rel or not new_rel or old_rel == new_rel:
            return False
        from app.utils.model_path import get_models_root, COLLISION_SUBDIR
        root = get_models_root()
        old_d, new_d = root / old_rel, root / new_rel
        moved = False
        # ★ 2026-10-30 定稿布局：产物直接在模型目录根部；同时兼容旧的 collision/ 子目录
        for old_sub in (COLLISION_SUBDIR, ""):
            src_dir = old_d / old_sub if old_sub else old_d
            for name in ("scene.voxel.json", "scene.voxel.bin",
                         "scene.voxel.json.colbak", "scene.voxel.bin.colbak"):
                src = src_dir / name
                try:
                    if not src.exists():
                        continue
                    dst = new_d / name          # 一律搬到新模型目录根部
                    if dst.exists():
                        continue
                    new_d.mkdir(parents=True, exist_ok=True)
                    shutil.move(str(src), str(dst))
                    moved = True
                except OSError as e:
                    logger.warning(f"[collision] 迁移失败 {src} → {new_d / name}: {e}")
        # 旧目录内的状态/日志不再需要（状态只进 DB），清掉避免残留
        for junk in ("status.json", "run.log"):
            for old_sub in (COLLISION_SUBDIR, ""):
                try:
                    (old_d / old_sub / junk if old_sub else old_d / junk).unlink(missing_ok=True)
                except OSError:
                    pass
        if moved:
            logger.info(f"[collision] 碰撞体已随 model_url 迁移: {old_rel} → {new_rel}")
        return moved
    except Exception as e:  # noqa: BLE001 —— 绝不影响 LOD 主流程
        logger.warning(f"[collision] 迁移异常（忽略）: {e}")
        return False

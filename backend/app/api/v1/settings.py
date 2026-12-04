"""
Web3D Backend - 系统设置API路由
System Settings API endpoints - global render defaults, API keys, etc.
"""
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Dict, List, Optional
import re
from datetime import datetime

from app.database import get_db
from app.models.settings import HomepageSettings, ApiKeyConfig, API_KEY_DEFINITIONS, GalleryLayoutSettings
from app.models.user import User
from app.dependencies import require_role
from loguru import logger

router = APIRouter()

# 当前有效的 API 密钥配置集合（用于过滤和清理废弃配置）
VALID_API_KEY_SET = {(d["category"], d["config_key"]) for d in API_KEY_DEFINITIONS}
VALID_API_CATEGORIES = {d["category"] for d in API_KEY_DEFINITIONS}

RENDER_DEFAULTS_KEY = "render_defaults"
CAROUSEL_CONFIG_KEY = "carousel_config"
GALLERY_LAYOUT_KEY = "layout_presets"
MODEL_PROTECTION_KEY = "model_protection"
# 模型防护默认配置：
# - allow_download: 是否允许下载/导出官网模型（控制前端下载按钮 + 后端 /download 接口）
# - allow_hotlink:  是否允许跨站引用模型静态资源（防盗链）。False=仅同源可引用。
#   注：nginx 防盗链为运维层硬防护（见 backend/nginx/nginx.conf），此字段作为应用层开关与前端展示依据。
BUILTIN_MODEL_PROTECTION = {
    "allow_download": True,
    "allow_hotlink": False,
}

# LOD / Streamed SOG 转换参数（后台动态可调，与 render_defaults 并列、互不干扰）
# 设计原则：默认值 == 现有脚本行为，不开开关时产物与今天完全一致（零影响）。
# - scale_split_enabled: 规模分流开关。官方建议 <100万 Gaussian 用单文件 .sog（靠体积快开），
#                        ≥100万 才生成分级 Streamed SOG。默认 False = 保持现状（一律 3 级 LOD）。
# - min_lod_splats:      分流阈值（源 PLY 顶点数）。仅在 scale_split_enabled=True 时生效。
# - chunk_count:         每块约 N*1024 个 Gaussian。官方 CLI 默认 512；现有脚本 256（默认保持）。
# - chunk_extent:        每块世界尺寸（米）。官方 CLI 默认 16，与现有脚本一致。
# - lod_ratios:          LOD 各级点数比例（默认 0.05 / 0.25 / 0.6 / 1.0：最粗 5% 作 L1 剪影，
#                        达标≤1.5s；0.25/0.6 为渐进中档，1.0 为全量。大模型靠 5% 兜底首帧）。
# - iterations:          SH 迭代次数（官方 CLI 默认 10；实测 1 快一个数量级且观感无损，故默认 1，
#                          UI 抽屉可在 1-10 动态调整）。
# - timeout_sec:         单次 CLI 步骤超时秒数（默认 7200。★ 2026-10-11 实录标定：GPU(auto) 组装
#                          264MB/117万点 = 795s，967MB 线性推算 ≈50min，7200 留足余量；上限 86400
#                          供极端场景过夜）。
# - lod_chunk_min:       官方 --lod-chunk-min，单个分块低于该高斯数(K)即不再按尺寸切分，默认 8。
# - gpu_mode:            设备选择：'auto'(默认，自适应探测硬件 GPU，无则干净回退 CPU) / 'cpu'
#                          (强制 WARP 软渲染，仅排障用) / 或数字适配器索引(如 '0')。注意：官方 -g
#                          只接受「索引|cpu」，'auto' 由本配置语义翻译为自适应探测，绝不直接传给
#                          CLI（否则 CLI 报错）。★ 2026-10-11 实录：Iris Xe 核显 GPU(auto) 组装
#                          13m13s 一次通过（TdrDelay=20 修正后），GPU 通道为本机稳定快车道。
# ★ 2026-11-19：配置代际。v2 = keep_intermediates 默认关闭（成功即清理 _lod_tmp）
# ★ 2026-11-20：v3 = 再次强制 keep_intermediates=False。
#   v2 之后仍有库存在 true（面板开过/迁移前写入）⇒ 某厂车间转换后 _lod_tmp 残留 5.9GB。
#   用户口径：中间件不是源文件，LOD 完整后必须自动清理；面板仍可显式再开。
LOD_CFG_VERSION = 3

BUILTIN_LOD_CONVERT_DEFAULTS = {
    "version": 1,
    "scale_split_enabled": False,
    "min_lod_splats": 1_000_000,
    # ★ 2026-11-03（#62）定版默认：chunk_count=512K 为**每块点数上限**（≥1200 万点的超大模型
    #   会在构建时自适应收紧到约 20 万点/块，见"尺寸特殊通道"）；extent=8m 切得更细；
    #   keep_intermediates=True 让重试只重跑组装。仅影响切块粒度/复用，画质不变。
    "chunk_count": 512,
    "chunk_extent": 8,
    "lod_ratios": [0.05, 0.25, 0.6, 1.0],
    "iterations": 1,
    "timeout_sec": 7200,
    "lod_chunk_min": 8,
    # ★ 2026-10-11 实锤修正：驱动版本与 DEVICE_HUNG 无关（更新驱动后仍 2 连挂）。
    #   真根因 = Windows TDR 默认 2s 掐死 k-means GPU 长计算；根治 = 注册表
    #   TdrDelay/TdrDdiDelay=20 + 重启整机（已固化，见 docs/03-技术文档/
    #   LOD转换GPU通道稳定化-闭环复盘-v1.0.md）。'auto' 经 --list-gpus 探测到
    #   Iris Xe 返回索引 0，走 GPU 快转。旧默认 'cpu'(WARP) 大模型小时级，仅排障用。
    "gpu_mode": "auto",
    # - webp_effort: 官方 --webp-effort <0-9>：无损 WebP 压缩强度（仅影响体积，不影响画质）。
    #                LOD 逐块 webp 栅格化为官方 GPU-only 特性；CPU/WARP 模式下调低可显著加速（代价略大体积）。
    "webp_effort": 4,
    # - keep_intermediates: 成功后是否保留 _lod_tmp 里的中间 PLY（归一化 + Morton 预排序 + 各粗档）。
    #   ★ 2026-11-19（用户诉求：源文件已在、中间产物没必要占空间）：默认 **False** —— 成功即整目录删除。
    #     置 True 仅用于排障/反复重建（代价：每模型数 GB~13GB；实测 8 个模型残留 60GB）。
    "keep_intermediates": False,
    "cfg_version": LOD_CFG_VERSION,
    # ★ 2026-11-04（用户诉求）：分块档位模板（面板页签二选一）
    #   safe   = 本机稳定/自动降档：64K/块、extent 2m、min 8K（本机 Intel 核显实测跑通；默认）
    #   official = 质量优先/官方：512K/块、extent 16m、min 8K（官方 --help 默认；块少、体积小，需好 GPU）
    #   自定义（面板直接改 chunk_count/extent/min）时置为 custom，后端不再套模板。
    "chunk_profile": "safe",
    # ★ 2026-11-23（用户诉求「避免每个模型提交后都去自动转换，电脑扛不住几小时的 LOD 建造」）：
    #   入库自动/手动 LOD 总开关。
    #   True  = 自动：上传/替换/导入入库后，≥30MB 源照旧自动排分级 LOD 建造（历史行为）。
    #   False = 手动（**新默认**）：入库只做廉价单级流式（SOG 转换/解包），
    #           分钟~小时级的 LOD 建造一律等人工点「建造 LOD」（模型列表 / 上传向导第 3、4 步）。
    #   客户端上传时传的 auto_lod 只表达「这一次要不要 LOD」，与本开关**都为真**才派发重通道。
    "auto_lod_on_upload": False,
}
LOD_CONVERT_KEY = "lod_convert_defaults"

# 关键数值的合法区间（防止脏配置把转换任务打挂）
_LOD_INT_RANGES = {
    "min_lod_splats": (1, 100_000_000),
    "chunk_count": (16, 4096),
    "iterations": (1, 10),
    # ★ 上限 86400（2026-10-11 修正注释）：此前注释断言「WARP 是本机唯一稳定组装通道、
    #   D3D12 从未成功」——已被当日实录推翻：TdrDelay=20 修正后 GPU(auto) 组装
    #   13m13s 一次通过。上限保留 24h 仅作极端场景兜底，默认 7200 覆盖 967MB 级。
    "timeout_sec": (60, 86400),
    "lod_chunk_min": (1, 1024),
}
# gpu_mode 白名单：'auto' / 'cpu' / 数字索引（0,1,2...）
_LOD_GPU_MODE_RE = re.compile(r"^(auto|cpu|\d+)$")


# 后端维护的全局渲染默认值（唯一数据源）
# 前端硬编码 DEFAULT_RENDER_CONFIG 仅作为API不可用时的最终兜底
BUILTIN_RENDER_DEFAULTS = {
    "version": 1,
    "camera": {
        "fov": 50,
        "autoRotate": True,
        "autoRotateSpeed": 1.0,
        "margin": 4.0,        # 相机距离倍率，值越大模型在视野中越小
        "autoCenter": True,
    },
    "orbit": {
        "enabled": False,
        "presetId": "full-showcase",
        "duration": 12000,
        "speed": 1.0,
        "centerYOffset": 0,
        "modeParams": {},
    },
    "decorations": {
        "showParticles": True,
        "particleSize": 0.08,  # 默认粒子大小（小颗粒不遮挡模型）
        "showPlatform": True,
        "showLabels": False,
        "labelCount": 3,
        "language": "zh-CN",
    },
    "visual": {
        "backgroundColor": "#0a0a0f",
        "showTitle": True,
        "showStats": True,
    },
    "modelTransform": {
        "rotation": [0, 0, 0],
        "position": [0, 0, 0],
        "scale": 1,
    },
    # ★ 引擎选项配置：UI 上"iframe/Spark/PlayCanvas/MKelloGG/Threepipe"按钮的动态数据源
    #   - 前端 ShowcasePage 不再硬编码 ENGINE_OPTIONS，改读此处
    #   - 后台管理员可改 enabled/priority，UI 实时生效
    #   - formats 决定该引擎支持哪些模型格式（与 engineSelector.ts 协同）
    "engines": [
        {
            "id": "iframe",
            "label": "Frame",
            "icon": "🖼️",
            "desc": "流式播放 / 兼容性最好",
            "formats": ["PLY", "SPZ", "Splat", "GLB"],
            "enabled": True,
            "priority": 10,
            "streamingOnly": False,
            "engineType": "iframe",
        },
        {
            "id": "spark",
            "label": "Spark",
            "icon": "⚡",
            "desc": "流式 LOD + 后处理（推荐）",
            "formats": ["PLY", "GLB", "OBJ", "STL"],
            "enabled": True,
            "priority": 20,
            "streamingOnly": False,
            "engineType": "spark",
        },
        {
            "id": "playcanvas",
            "label": "PlayCanvas",
            "icon": "🎮",
            "desc": "SuperSplat 高画质",
            "formats": ["PLY", "SPZ", "Splat"],
            "enabled": True,
            "priority": 30,
            "streamingOnly": False,
            "engineType": "playcanvas",
        },
        {
            "id": "mkkellogg",
            "label": "MKelloGG",
            "icon": "🧊",
            "desc": "KSPLAT/RAD 压缩格式",
            "formats": ["KSPLAT", "RAD"],
            "enabled": True,
            "priority": 40,
            "streamingOnly": False,
            "engineType": "mkkellogg",
        },
        {
            "id": "threepipe",
            "label": "Threepipe",
            "icon": "🔧",
            "desc": "多格式通用引擎",
            "formats": ["GLB", "OBJ", "STL", "PLY"],
            "enabled": True,
            "priority": 50,
            "streamingOnly": False,
            "engineType": "threepipe",
        },
    ],
}


# ★ engines 字段合并函数：当数据库中已存在旧版 render_defaults 但缺 engines 字段时
#   自动追加，避免前端拿到老配置时引擎按钮空白
def _ensure_engines_field(value: dict) -> dict:
    """保证返回的配置中包含 engines 数组（缺则补默认）"""
    if not isinstance(value, dict):
        value = {}
    if "engines" not in value or not isinstance(value.get("engines"), list) or not value["engines"]:
        value["engines"] = list(BUILTIN_RENDER_DEFAULTS["engines"])
    else:
        # 确保默认引擎在列表中（兼容后台移除某引擎后再次重启）
        existing_ids = {e.get("id") for e in value["engines"] if isinstance(e, dict)}
        for default_engine in BUILTIN_RENDER_DEFAULTS["engines"]:
            if default_engine["id"] not in existing_ids:
                value["engines"].append(default_engine)
        # 按 priority 升序
        value["engines"].sort(key=lambda e: e.get("priority", 999))
    return value


async def _load_render_defaults(db: AsyncSession) -> dict:
    """读取 render_defaults（自动迁移老配置 / 缺字段）"""
    result = await db.execute(
        select(HomepageSettings).where(HomepageSettings.key == RENDER_DEFAULTS_KEY)
    )
    setting = result.scalar_one_or_none()
    if setting is None:
        # 首次读取：自动创建默认配置记录
        setting = HomepageSettings(
            key=RENDER_DEFAULTS_KEY,
            value=BUILTIN_RENDER_DEFAULTS,
        )
        db.add(setting)
        await db.commit()
        await db.refresh(setting)
    # 保证 engines 字段完整
    value = _ensure_engines_field(setting.value or {})
    if setting and (setting.value or {}).get("engines") != value.get("engines"):
        # 自动回写迁移（避免下次再迁移）
        setting.value = value
        setting.updated_at = datetime.utcnow()
        db.add(setting)
        await db.commit()


# ══════════════════════════════════════════════════════════════════════
# 手机端 4 层显形偏好（2026-10-05）
#   存「上次选了哪个图案 + 每个图案用了多少次 + 旋钮/混合值」。
#   为什么要落库而不是只放 localStorage：清缓存/换设备会让计数归零、排序回到原样，
#   而排序正是"把最好用的效果推到最前"的关键，丢了就等于白做。
#   口径与 m24 面板的 `wb:fxpref` 一一对应（引擎侧唯一真源）。
#
#   ★ 复用 HomepageSettings(key-value, JSON) 而不是新建表：
#     这类"用户偏好"本质是 KV，字段会随前端演进而增删（今天 4 个字段，
#     明天可能加"图案过渡时长"），独立表就得跟着一套 migration 走；
#     放 KV 里加字段只是 value 变宽，零迁移。
FX_PREF_KEY = "wb_fx_pref"

# 允许写入的字段白名单 + 取值上限：这是**客户端可写**的公开接口，
# 不做钳制就等于任何人往里塞任意 JSON（也容易被脏数据撑爆）。
_FX_PREF_MAX_LAST_LEN = 64
_FX_PREF_MAX_USAGE = 10_000          # 单个模板的累计次数上限
_FX_PREF_MAX_ENTRIES = 64# 模板/旋钮条目数上限
_FX_PREF_MAX_KEY_LEN = 64
_FX_PREF_MAX_NESTED = 32             # knobs 每个模板的旋钮数上限


def _sanitize_fx_pref(raw: Any) -> Dict[str, Any]:
    """把客户端 payload 收敛成一个安全形状。

    设计原则：**宁可丢字段，绝不把脏数据写进库**。
    丢一个字段的代价只是"这处偏好回到默认"，而存进脏数据的代价是
    面板下次加载直接崩（用户连模板列表都打不开）。
    """
    src = raw if isinstance(raw, dict) else {}
    out: Dict[str, Any] = {"last": "", "usage": {}, "mix": {}, "knobs": {}}

    last = src.get("last")
    if isinstance(last, str) and 0 < len(last) <= _FX_PREF_MAX_LAST_LEN:
        out["last"] = last

    usage = src.get("usage")
    if isinstance(usage, dict):
        items = list(usage.items())[:_FX_PREF_MAX_ENTRIES]
        for k, v in items:
            if not isinstance(k, str) or not k or len(k) > _FX_PREF_MAX_KEY_LEN:
                continue
            try:
                n = int(v)
            except (TypeError, ValueError):
                continue
            if n < 0:
                continue
            out["usage"][k] = min(n, _FX_PREF_MAX_USAGE)

    mix = src.get("mix")
    if isinstance(mix, dict):
        sec = mix.get("secondary")
        if isinstance(sec, str) and len(sec) <= _FX_PREF_MAX_KEY_LEN:
            out["mix"]["secondary"] = sec
        try:
            w = float(mix.get("weight"))
            if 0.0 <= w <= 1.0:
                out["mix"]["weight"] = w
        except (TypeError, ValueError):
            pass

    knobs = src.get("knobs")
    if isinstance(knobs, dict):
        for tpl, kv in list(knobs.items())[:_FX_PREF_MAX_ENTRIES]:
            if not isinstance(tpl, str) or not tpl or len(tpl) > _FX_PREF_MAX_KEY_LEN:
                continue
            if not isinstance(kv, dict):
                continue
            clean: Dict[str, float] = {}
            for k, v in list(kv.items())[:_FX_PREF_MAX_NESTED]:
                if not isinstance(k, str) or not k or len(k) > _FX_PREF_MAX_KEY_LEN:
                    continue
                try:
                    f = float(v)
                except (TypeError, ValueError):
                    continue
                if f == f and f not in (float("inf"), float("-inf")):   # 拒 NaN/Inf
                    clean[k] = f
            if clean:
                out["knobs"][tpl] = clean

    return out


@router.get("/wb-fx-pref")
async def get_wb_fx_pref(db: AsyncSession = Depends(get_db)):
    """取手机端显形偏好（未设置过 ⇒ 返回空形状，前端据此走默认值）

    无需登录：这是纯观感偏好，且 App 可能未登录；真正的"跨设备"由登录态决定。
    """
    try:
        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == FX_PREF_KEY)
        )
        setting = result.scalar_one_or_none()
        if setting is None:
            return {"key": FX_PREF_KEY, "value": _sanitize_fx_pref({}), "exists": False}
        # ★ 读出来也过一次钳制：库里可能是旧版本写入的宽结构，
        #   而前端只认四个字段 ⇒ 不钳制会让前端读到意料之外的键。
        return {"key": FX_PREF_KEY, "value": _sanitize_fx_pref(setting.value), "exists": True}
    except Exception as e:
        logger.error(f"Failed to get wb fx pref: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get wb fx pref: {str(e)}"
        )


@router.put("/wb-fx-pref")
async def update_wb_fx_pref(
    body: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
):
    """写入手机端显形偏好

    Body: {"last":..., "usage":{...}, "mix":{...}, "knobs":{...}}  （或 {"value": {...}}）
    与 m24 面板的 localStorage 形状**同物同名**，不做二次包装（少一层映射 = 少一处可能跑偏）。
    """
    try:
        value = body.get("value") if isinstance(body.get("value"), dict) else body
        value = _sanitize_fx_pref(value)

        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == FX_PREF_KEY)
        )
        setting = result.scalar_one_or_none()
        if setting is None:
            setting = HomepageSettings(key=FX_PREF_KEY, value=value)
            db.add(setting)
        else:
            # ★ 计数取**最大**而不是直接覆盖：多设备（手机 App + 桌面 H5）
            #   先后 PUT 时，后到的请求不该把另一端已累加的次数抹回 0。
            #   面板每点一次就 PUT 一次，纯覆盖在多端交替使用下会出现"计数来回跳"。
            prev_usage = (setting.value or {}).get("usage") if isinstance(setting.value, dict) else None
            if isinstance(prev_usage, dict):
                merged = dict(prev_usage)
                for k, v in (value.get("usage") or {}).items():
                    merged[k] = min(int(prev_usage.get(k) or 0) + int(v), _FX_PREF_MAX_USAGE)
                value["usage"] = merged
            setting.value = value
            setting.updated_at = datetime.utcnow()

        await db.commit()
        await db.refresh(setting)
        return {"key": setting.key, "value": setting.value, "updated_at": str(setting.updated_at)}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update wb fx pref: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update wb fx pref: {str(e)}"
        )
        await db.refresh(setting)
    return value


@router.get("/render-defaults")
async def get_render_defaults(
    db: AsyncSession = Depends(get_db),
):
    """
    获取全局渲染默认配置（后端为唯一数据源）
    Get global render defaults

    首次读取时自动创建默认配置，后续可通过 PUT 接口或管理后台动态调整。
    无需登录认证，首页和admin页面都需要读取。
    """
    try:
        value = await _load_render_defaults(db)
        return {"key": RENDER_DEFAULTS_KEY, "value": value}
    except Exception as e:
        logger.error(f"Failed to get render defaults: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get render defaults: {str(e)}"
        )


@router.put("/render-defaults")
async def update_render_defaults(
    body: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    更新全局渲染默认配置（管理员）
    Update global render defaults (admin only)

    Body: {"value": { ...RenderConfig }}
    """
    try:
        value = body.get("value")
        if value is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Missing 'value' field in request body"
            )
        # ★ 写入前确保 engines 字段完整（避免后台清空数组后前端掉选项）
        value = _ensure_engines_field(value)

        # 查询或创建
        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == RENDER_DEFAULTS_KEY)
        )
        setting = result.scalar_one_or_none()

        if setting is None:
            setting = HomepageSettings(
                key=RENDER_DEFAULTS_KEY,
                value=value,
            )
            db.add(setting)
        else:
            setting.value = value
            setting.updated_at = datetime.utcnow()

        await db.commit()
        await db.refresh(setting)

        logger.info(f"Render defaults updated by {current_user.username}")
        return {"key": setting.key, "value": setting.value, "updated_at": str(setting.updated_at)}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update render defaults: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update render defaults: {str(e)}"
        )


# ══════════════════════════════════════════════════════════════════════
# 手机端 APK 打包配置（2026-10-26，用户定稿）
#   运维在 admin「手机端管理 → 打包配置」维护 env/apiBase/webBase/版本号；
#   打包脚本（mobile-apps/build-apk.mjs）打 APK 前拉取本配置写入
#   www/app-config.json —— 手机端环境由打包固化（打包即定死），App 内零配置调整。
#   ★ 复用 HomepageSettings(key-value JSON)，零迁移（与 render-defaults 同模式）。
MOBILE_BUILD_KEY = "wb_mobile_build_config"

_MOBILE_BUILD_DEFAULT = {
    "env": "dev",           # dev=开发（连本地后端） / prod=生产（客户服务器域名）
    "apiBase": "",          # 生产后端根地址，如 https://api.example.com
    "webBase": "",          # 网页端根地址（可选）
    "buildVersion": "",     # SW 版本串（如 20261026a），留空则打包脚本自动用日期
    "note": "",             # 备注
}


@router.get("/mobile-build-config")
async def get_mobile_build_config(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """读取手机端 APK 打包配置（admin）。GET /api/v1/settings/mobile-build-config"""
    result = await db.execute(select(HomepageSettings).where(HomepageSettings.key == MOBILE_BUILD_KEY))
    setting = result.scalar_one_or_none()
    value = dict(_MOBILE_BUILD_DEFAULT)
    if setting and setting.value:
        value.update({k: v for k, v in setting.value.items() if k in _MOBILE_BUILD_DEFAULT})
    return {"key": MOBILE_BUILD_KEY, "value": value}


@router.put("/mobile-build-config")
async def update_mobile_build_config(
    body: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """写入手机端 APK 打包配置（admin）。Body: {"value": {...}}"""
    value = dict(_MOBILE_BUILD_DEFAULT)
    incoming = body.get("value") or {}
    for k in _MOBILE_BUILD_DEFAULT:
        if k in incoming:
            v = incoming[k]
            # ★ None/空 → 空串（str(None) 会变成字面量 "None" 污染配置）
            value[k] = ('' if v is None else str(v).strip()) if not isinstance(v, (dict, list)) else v
    # 校验：env 枚举 / URL 格式 / prod 必填 apiBase
    if value["env"] not in ("dev", "prod"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="env 只能为 dev / prod")
    for _k in ("apiBase", "webBase"):
        if value[_k] and not re.match(r"^https?://", value[_k]):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"{_k} 必须是 http(s):// 开头的完整地址")
    if value["env"] == "prod" and not value["apiBase"]:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="生产环境（prod）必须填写 apiBase（客户服务器域名）")
    result = await db.execute(select(HomepageSettings).where(HomepageSettings.key == MOBILE_BUILD_KEY))
    setting = result.scalar_one_or_none()
    if setting is None:
        setting = HomepageSettings(key=MOBILE_BUILD_KEY, value=value)
        db.add(setting)
    else:
        setting.value = value
        setting.updated_at = datetime.utcnow()
        db.add(setting)
    await db.commit()
    logger.info(f"mobile build config updated by {current_user.username}: env={value['env']}")
    return {"key": MOBILE_BUILD_KEY, "value": value}


def _sanitize_lod_convert(value: Dict[str, Any]) -> Dict[str, Any]:
    """补齐缺失字段 + 钳制非法值：脏配置只回退默认，绝不让转换任务崩溃"""
    out = dict(BUILTIN_LOD_CONVERT_DEFAULTS)
    out.update(value or {})

    out["scale_split_enabled"] = bool(out.get("scale_split_enabled", False))
    out["keep_intermediates"] = bool(out.get("keep_intermediates", False))
    # ★ 2026-11-23：入库自动/手动 LOD 总开关（缺字段=内置默认 False=手动，脏值同样回退默认，
    #   绝不因脏配置让上传悄悄走重通道——用户实锤「每个模型提交后都自动转换，电脑没法用了」）
    out["auto_lod_on_upload"] = bool(out.get("auto_lod_on_upload", False))
    # ★ 2026-11-20：cfg_version 也必须清洗——历史/手改配置若写成非数字，
    #   下面 `int(value.get("cfg_version"))` 会直接 500，LOD 配置页整页打不开。
    try:
        out["cfg_version"] = int(out.get("cfg_version") or 1)
    except (TypeError, ValueError):
        out["cfg_version"] = 0      # 脏值按"最老代"处理 ⇒ 走一次迁移，落到当前版本

    for key, (lo, hi) in _LOD_INT_RANGES.items():
        try:
            v = int(out.get(key))
        except (TypeError, ValueError):
            v = BUILTIN_LOD_CONVERT_DEFAULTS[key]
        # 非正数视为脏值 → 回退默认；正数越界 → 钳制到合法区间
        out[key] = BUILTIN_LOD_CONVERT_DEFAULTS[key] if v <= 0 else max(lo, min(hi, v))

    # 官方 CLI 用 parseInteger 解析 --lod-chunk-extent，小数无意义，统一取整
    try:
        ext = int(round(float(out.get("chunk_extent"))))
        if ext <= 0:
            raise ValueError
    except (TypeError, ValueError):
        ext = int(BUILTIN_LOD_CONVERT_DEFAULTS["chunk_extent"])
    out["chunk_extent"] = ext

    # LOD 比例：至少 2 级，每项 0 < r <= 1
    clean: List[float] = []
    ratios = out.get("lod_ratios")
    if isinstance(ratios, (list, tuple)):
        for r in ratios:
            try:
                f = float(r)
            except (TypeError, ValueError):
                continue
            if 0 < f <= 1:
                clean.append(f)
    out["lod_ratios"] = clean if len(clean) >= 2 else list(BUILTIN_LOD_CONVERT_DEFAULTS["lod_ratios"])

    # gpu_mode：白名单 'auto' / 'cpu' / 数字索引；非法值回退默认（避免把非法串传给官方 CLI）
    raw_gpu = out.get("gpu_mode")
    if not isinstance(raw_gpu, str) or not _LOD_GPU_MODE_RE.match(raw_gpu):
        out["gpu_mode"] = BUILTIN_LOD_CONVERT_DEFAULTS["gpu_mode"]
    else:
        out["gpu_mode"] = raw_gpu

    # ★ 2026-11-04：分块档位模板白名单（safe/official/custom）；非法值回退 safe
    raw_prof = str(out.get("chunk_profile") or "").lower()
    out["chunk_profile"] = raw_prof if raw_prof in ("safe", "official", "custom") \
        else BUILTIN_LOD_CONVERT_DEFAULTS["chunk_profile"]

    return out


async def _load_lod_convert_defaults(db: AsyncSession) -> Dict[str, Any]:
    """读取 LOD 转换配置：首次自动建默认记录，缺字段自动补齐（向前/向后兼容）"""
    result = await db.execute(
        select(HomepageSettings).where(HomepageSettings.key == LOD_CONVERT_KEY)
    )
    setting = result.scalar_one_or_none()
    if setting is None:
        setting = HomepageSettings(
            key=LOD_CONVERT_KEY,
            value=dict(BUILTIN_LOD_CONVERT_DEFAULTS),
        )
        db.add(setting)
        await db.commit()
        await db.refresh(setting)
        return dict(setting.value or BUILTIN_LOD_CONVERT_DEFAULTS)

    value = _sanitize_lod_convert(setting.value or {})
    # ★ 2026-11-19 一次性迁移（用户实锤：8 个模型残留 60GB 中间产物）：
    #   历史配置里 keep_intermediates=true 是"旧默认"，升级后第一次读取强制关一次；
    #   迁移后写入 cfg_version，用户在面板显式开启仍会生效（不会反复覆盖）。
    if int(value.get("cfg_version") or 1) < LOD_CFG_VERSION:
        value["keep_intermediates"] = False
        value["cfg_version"] = LOD_CFG_VERSION
    if (setting.value or {}) != value:
        setting.value = value
        setting.updated_at = datetime.utcnow()
        db.add(setting)
        await db.commit()
        await db.refresh(setting)
    return value


@router.get("/lod-convert-defaults")
async def get_lod_convert_defaults(
    db: AsyncSession = Depends(get_db),
):
    """
    获取 LOD / Streamed SOG 转换参数（后台动态可调）
    Get LOD conversion defaults

    与 render-defaults 共用 HomepageSettings 存储，但使用独立 key，两者互不影响。
    """
    try:
        value = await _load_lod_convert_defaults(db)
        return {"key": LOD_CONVERT_KEY, "value": value}
    except Exception as e:
        logger.error(f"Failed to get lod convert defaults: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get lod convert defaults: {str(e)}",
        )


@router.put("/lod-convert-defaults")
async def update_lod_convert_defaults(
    body: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    更新 LOD / Streamed SOG 转换参数（管理员）
    Update LOD conversion defaults (admin only)

    Body: {"value": {"scale_split_enabled": bool, "min_lod_splats": int,
                     "chunk_count": int, "chunk_extent": float,
                     "lod_ratios": [float, ...], "iterations": int, "timeout_sec": int,
                     "lod_chunk_min": int, "webp_effort": int, "gpu_mode": "auto"|"cpu"|"<索引>",
                     "keep_intermediates": bool, "auto_lod_on_upload": bool}}

    非法值会被自动钳制 / 回退默认值，不会因脏配置导致转换任务失败。
    gpu_mode 仅接受 auto/cpu/数字索引，非法值回退 auto（绝不把非法串传给官方 CLI）。
    """
    try:
        raw = body.get("value")
        if raw is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Missing 'value' field in request body",
            )
        value = _sanitize_lod_convert(raw)

        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == LOD_CONVERT_KEY)
        )
        setting = result.scalar_one_or_none()
        if setting is None:
            setting = HomepageSettings(key=LOD_CONVERT_KEY, value=value)
            db.add(setting)
        else:
            setting.value = value
            setting.updated_at = datetime.utcnow()

        await db.commit()
        await db.refresh(setting)
        # ★ 2026-11-23：改了「自动/手动 LOD」开关必须立刻影响下一次入库——
        #   auto_convert 有 30s TTL 缓存，这里显式失效，避免「面板已切手动，上传还在自动建 LOD」。
        try:
            from app.services.auto_convert import invalidate_auto_lod_policy
            invalidate_auto_lod_policy()
        except Exception as _pe:  # noqa: BLE001
            logger.warning(f"LOD 开关缓存失效跳过（忽略）: {_pe}")
        logger.info(f"LOD convert defaults updated by {current_user.username}: {value}")
        return {"key": setting.key, "value": setting.value, "updated_at": str(setting.updated_at)}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update lod convert defaults: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update lod convert defaults: {str(e)}",
        )


@router.get("/carousel")
async def get_carousel_config(
    db: AsyncSession = Depends(get_db),
):
    """
    获取首页轮播配置
    Get homepage carousel configuration
    """
    try:
        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == CAROUSEL_CONFIG_KEY)
        )
        setting = result.scalar_one_or_none()

        if setting is None:
            # 未有配置时返回默认值，interval为秒
            return {"key": CAROUSEL_CONFIG_KEY, "value": {"interval": 15, "enabled": True}}

        return {"key": setting.key, "value": setting.value}
    except Exception as e:
        logger.error(f"Failed to get carousel config: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get carousel config: {str(e)}"
        )


@router.put("/carousel")
async def update_carousel_config(
    body: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    更新首页轮播配置（管理员）
    Update homepage carousel configuration (admin only)

    Body: {"value": {"interval": 15, "enabled": true}}
    interval: 切换间隔（秒），enabled: 是否启用自动轮播
    """
    try:
        value = body.get("value")
        if value is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Missing 'value' field in request body"
            )

        # 验证参数
        interval = value.get("interval", 15)
        if not isinstance(interval, (int, float)) or interval < 3 or interval > 120:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="interval must be between 3 and 120 seconds"
            )

        # 查询或创建
        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == CAROUSEL_CONFIG_KEY)
        )
        setting = result.scalar_one_or_none()

        if setting is None:
            setting = HomepageSettings(
                key=CAROUSEL_CONFIG_KEY,
                value=value,
            )
            db.add(setting)
        else:
            setting.value = value
            setting.updated_at = datetime.utcnow()

        await db.commit()
        await db.refresh(setting)

        logger.info(f"Carousel config updated by {current_user.username}: {value}")
        return {"key": setting.key, "value": setting.value, "updated_at": str(setting.updated_at)}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update carousel config: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update carousel config: {str(e)}"
        )


# ==================== API 密钥配置接口 ====================


def _mask_value(value: str) -> str:
    """密钥脱敏：显示前3位和后4位，中间用星号代替"""
    if not value:
        return ""
    if len(value) <= 8:
        return "****"
    return value[:3] + "*" * (len(value) - 7) + value[-4:]


class ApiKeyItem(BaseModel):
    """单个密钥配置项"""
    id: str = ""
    category: str
    config_key: str
    value: str = ""         # 脱敏后的值（GET 返回）
    label: str
    description: str = ""
    sort_order: int = 0
    is_active: bool = True
    source: str = "none"    # 值来源：db / env / none
    updated_at: Optional[str] = None


class ApiKeyUpdateItem(BaseModel):
    """单个密钥更新项"""
    id: str
    value: Optional[str] = None  # None 或空字符串表示不修改（保留原值）
    is_active: Optional[bool] = None


class ApiKeyBatchUpdate(BaseModel):
    """批量更新密钥"""
    items: List[ApiKeyUpdateItem]


@router.get("/api-keys")
async def get_api_keys(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    获取所有 API 密钥配置（管理员）
    返回值中的密钥已脱敏

    首次访问时自动同步预定义配置项到数据库
    """
    try:
        import os
        from app.config import settings as app_settings

        # 1. 确保预定义配置项已同步到数据库
        for defn in API_KEY_DEFINITIONS:
            result = await db.execute(
                select(ApiKeyConfig).where(
                    ApiKeyConfig.category == defn["category"],
                    ApiKeyConfig.config_key == defn["config_key"],
                )
            )
            existing = result.scalar_one_or_none()
            if not existing:
                new_config = ApiKeyConfig(
                    category=defn["category"],
                    config_key=defn["config_key"],
                    label=defn["label"],
                    description=defn["description"],
                    sort_order=defn["sort_order"],
                    # 从环境变量读取当前值作为初始值，处理布尔类型
                    value=str(getattr(app_settings, defn["config_key"], "") or ""),
                )
                db.add(new_config)

        # 批量提交同步
        if db.new:
            await db.flush()

        # 2. 清理数据库中已废弃、不在当前定义列表中的配置项
        valid_keys = {(d["category"], d["config_key"]) for d in API_KEY_DEFINITIONS}
        defn_map = {(d["category"], d["config_key"]): d for d in API_KEY_DEFINITIONS}
        secret_keys = {
            d["config_key"]
            for d in API_KEY_DEFINITIONS
            if d.get("input_type") == "secret"
        }
        result = await db.execute(select(ApiKeyConfig))
        all_configs = result.scalars().all()
        removed = 0
        for cfg in all_configs:
            if (cfg.category, cfg.config_key) not in valid_keys:
                await db.delete(cfg)
                removed += 1
        if removed:
            await db.flush()
            logger.info(f"已清理 {removed} 个废弃 API 配置项")

        # 3. 查询有效配置，按 category 和 sort_order 排序
        result = await db.execute(
            select(ApiKeyConfig).order_by(
                ApiKeyConfig.category, ApiKeyConfig.sort_order
            )
        )
        configs = result.scalars().all()

        items = []
        for cfg in configs:
            # 仅保留当前定义列表中的配置项，防止旧数据回显
            if (cfg.category, cfg.config_key) not in valid_keys:
                continue

            # 判断值来源
            if cfg.value:
                source = "db"
            else:
                env_val = getattr(app_settings, cfg.config_key, "") or ""
                source = "env" if env_val else "none"

            items.append({
                "id": cfg.id,
                "category": cfg.category,
                "config_key": cfg.config_key,
                "value": (_mask_value(cfg.value) if (cfg.value and cfg.config_key in secret_keys) else (cfg.value or "")),
                "label": (defn_map.get((cfg.category, cfg.config_key)) or {}).get("label", cfg.label),
                "description": cfg.description,
                "input_type": (defn_map.get((cfg.category, cfg.config_key)) or {}).get("input_type", "text"),
                "options": (defn_map.get((cfg.category, cfg.config_key)) or {}).get("options"),
                "sort_order": cfg.sort_order,
                "is_active": cfg.is_active,
                "source": source,
                "updated_at": str(cfg.updated_at) if cfg.updated_at else None,
            })

        # 按分类分组返回
        categories: Dict[str, Dict[str, Any]] = {}
        category_labels = {
            "hunyuan3d": "腾讯混元3D",
            "ai_llm": "AI 大模型参数顾问",
        }
        category_model_hint = {
            "hunyuan3d": "对应模型：Hunyuan3D-Standard / Hunyuan3D-Pro / Hunyuan3D-Express",
        }

        for item in items:
            cat = item["category"]
            if cat not in categories:
                categories[cat] = {
                    "label": category_labels.get(cat, cat),
                    "model_hint": category_model_hint.get(cat, ""),
                    "items": [],
                }
            categories[cat]["items"].append(item)

        return {"categories": categories}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to get API keys: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get API keys: {str(e)}"
        )


@router.put("/api-keys/batch")
async def batch_update_api_keys(
    body: ApiKeyBatchUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    批量更新 API 密钥配置（管理员）

    每个项的 value 为 None 或空字符串时表示不修改（保留原值）。
    更新后会清除 model_versions 缓存使密钥配置生效。
    """
    try:
        from app.services.model_versions import model_versions

        updated_count = 0
        for item in body.items:
            result = await db.execute(
                select(ApiKeyConfig).where(ApiKeyConfig.id == item.id)
            )
            cfg = result.scalar_one_or_none()
            if not cfg:
                logger.warning(f"ApiKeyConfig id={item.id} not found, skipping")
                continue

            # 仅当 value 非 None 且非空时才更新
            if item.value is not None and item.value.strip():
                cfg.value = item.value.strip()
                updated_count += 1

            # 更新启用状态
            if item.is_active is not None:
                cfg.is_active = item.is_active

            cfg.updated_at = datetime.utcnow()

        # 清除模型版本缓存，使密钥配置立即生效
        model_versions.invalidate_cache()

        # 重新从数据库加载密钥覆盖到缓存
        await model_versions.load_db_secrets()

        # 刷新 LLM 管理器（DB 动态配置生效，无需重启）
        try:
            from app.services.llm.llm_client import get_llm_manager
            await get_llm_manager().refresh(db)
            logger.info("[LLM] API Key 配置已更新，LLM 管理器已刷新")
        except Exception as _e:
            logger.warning(f"[LLM] 刷新管理器失败: {_e}")

        await db.commit()

        logger.info(f"API keys batch updated by {current_user.username}: {updated_count} keys changed")
        return {
            "message": f"已更新 {updated_count} 个配置项",
            "updated_count": updated_count,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to batch update API keys: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update API keys: {str(e)}"
        )


@router.post("/api-keys/sync")
async def sync_api_key_definitions(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    同步预定义密钥配置项到数据库（管理员）

    仅同步元数据（label、description、sort_order），
    不会覆盖已有的值。
    """
    try:
        from app.config import settings as app_settings

        added = 0
        updated = 0

        for defn in API_KEY_DEFINITIONS:
            result = await db.execute(
                select(ApiKeyConfig).where(
                    ApiKeyConfig.category == defn["category"],
                    ApiKeyConfig.config_key == defn["config_key"],
                )
            )
            existing = result.scalar_one_or_none()

            if not existing:
                new_config = ApiKeyConfig(
                    category=defn["category"],
                    config_key=defn["config_key"],
                    value=str(getattr(app_settings, defn["config_key"], "") or ""),
                    label=defn["label"],
                    description=defn["description"],
                    sort_order=defn["sort_order"],
                )
                db.add(new_config)
                added += 1
            else:
                # 仅更新元数据，不覆盖 value
                existing.label = defn["label"]
                existing.description = defn["description"]
                existing.sort_order = defn["sort_order"]
                updated += 1

        await db.commit()

        logger.info(f"API key definitions synced by {current_user.username}: {added} added, {updated} updated")
        return {
            "message": f"同步完成：新增 {added} 项，更新 {updated} 项",
            "added": added,
            "updated": updated,
        }
    except Exception as e:
        logger.error(f"Failed to sync API key definitions: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to sync API key definitions: {str(e)}"
        )


@router.post("/api-keys/ai-llm/test", summary="测试 AI 参数顾问配置（用已保存配置真发 1 token）")
async def test_ai_llm_config(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """验证「AI 大模型参数顾问」这套配置**到底能不能用**。

    为什么必须打 chat 而不是只探 /models：本次实测就遇到过
    `/models` 返回 200（Key 有效）但目标模型 `403 AccessDenied.Unpurchased`（该业务空间未开通该模型），
    只看 /models 会给出"配置没问题"的假结论。

    只读：不改库、不返回 Key（错误体统一走 `_readable_error` 脱敏）。
    """
    import time as _t

    import aiohttp

    # 与对话链路共用同一套「可读错误 / 可重试」尺子
    from app.api.v1.llm_models import _is_retryable, _readable_error
    from app.services.llm.config_loader import load_llm_config

    cfg = await load_llm_config(db)
    provider = (cfg.provider or "aliyun").strip().lower()
    if provider == "deepseek":
        base, key, model = cfg.deepseek_base_url, cfg.deepseek_api_key, cfg.deepseek_model
    else:
        provider = "aliyun"
        base, key, model = cfg.aliyun_base_url, cfg.aliyun_api_key, cfg.aliyun_model

    out = {"provider": provider, "model": model or "", "enabled": bool(cfg.enabled)}
    base = (base or "").strip().rstrip("/")
    if not base or not model:
        return {**out, "ok": False, "retryable": False, "error": "端点或模型未配置"}
    if not key:
        return {**out, "ok": False, "retryable": False, "error": "未配置 API Key"}

    t0 = _t.perf_counter()
    # 30s：推理型模型（如 deepseek-v4.1-flash）单次可能要十几秒，15s 会误报超时
    timeout = aiohttp.ClientTimeout(total=30)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.post(
                f"{base}/chat/completions",
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
                json={"model": model, "messages": [{"role": "user", "content": "ping"}], "max_tokens": 1},
            ) as r:
                status = r.status
                body = await r.text()
        latency = int((_t.perf_counter() - t0) * 1000)
        if status == 200:
            return {**out, "ok": True, "status": status, "latency_ms": latency, "retryable": False}
        return {**out, "ok": False, "status": status, "latency_ms": latency,
                "error": _readable_error(body), "retryable": _is_retryable(status)}
    except Exception as e:  # noqa: BLE001 —— 网络异常也归一成可读结果，绝不 500
        latency = int((_t.perf_counter() - t0) * 1000)
        name = type(e).__name__
        if "Timeout" in name:
            return {**out, "ok": False, "latency_ms": latency, "retryable": True,
                    "error": f"{name}：连接超时（30s 无响应）"}
        return {**out, "ok": False, "latency_ms": latency, "retryable": True,
                "error": f"{name}：{str(e)[:160]}"}



# ==================== 画廊布局配置接口 ====================


@router.get("/gallery-layouts")
async def get_gallery_layouts(
    db: AsyncSession = Depends(get_db),
):
    """
    获取画廊布局配置
    Get gallery layout configuration

    无需登录认证，画廊页面需要读取
    """
    try:
        result = await db.execute(
            select(GalleryLayoutSettings).where(
                GalleryLayoutSettings.key == GALLERY_LAYOUT_KEY,
                GalleryLayoutSettings.is_active == True
            )
        )
        setting = result.scalar_one_or_none()

        if setting is None:
            # 未有配置时返回空对象，前端使用组件默认值
            return {"key": GALLERY_LAYOUT_KEY, "value": {}}

        return {"key": setting.key, "value": setting.value}
    except Exception as e:
        logger.error(f"Failed to get gallery layouts: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get gallery layouts: {str(e)}"
        )


@router.put("/gallery-layouts")
async def update_gallery_layouts(
    body: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    更新画廊布局配置（管理员）
    Update gallery layout configuration (admin only)

    Body: {"value": { "currentLayout": "grid-3x2", "layouts": {...} }}
    """
    try:
        value = body.get("value")
        if value is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Missing 'value' field in request body"
            )

        # 查询或创建
        result = await db.execute(
            select(GalleryLayoutSettings).where(
                GalleryLayoutSettings.key == GALLERY_LAYOUT_KEY
            )
        )
        setting = result.scalar_one_or_none()

        if setting is None:
            setting = GalleryLayoutSettings(
                key=GALLERY_LAYOUT_KEY,
                value=value,
                is_active=True,
            )
            db.add(setting)
        else:
            setting.value = value
            setting.updated_at = datetime.utcnow()

        await db.commit()
        await db.refresh(setting)

        logger.info(f"Gallery layouts updated by {current_user.username}")
        return {"key": setting.key, "value": setting.value, "updated_at": str(setting.updated_at)}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update gallery layouts: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update gallery layouts: {str(e)}"
        )


# ==================== 服务端点配置接口 ====================
SERVICE_ENDPOINTS_KEY = "service_endpoints"

SERVICE_ENDPOINTS_DEFAULTS = {
    "api_base_url": "",
    "ws_url": "",
    "minio_endpoint": "http://localhost:9000",
    "hunyuan3d_endpoint": "",
    "node_service_endpoint": "http://localhost:3001",
    "share_base_url": "",  # ★ 分享链接基础地址（二维码/嵌入代码用，手机扫码可访问的域名或IP:端口）
}

SERVICE_ENDPOINTS_LABELS = {
    "api_base_url": "后端API地址",
    "ws_url": "WebSocket地址",
    "minio_endpoint": "MinIO对象存储端点",
    "hunyuan3d_endpoint": "腾讯混元3D端点",
    "node_service_endpoint": "Node.js 转换服务",
    "share_base_url": "分享链接基础地址",
}

SERVICE_ENDPOINTS_PLACEHOLDERS = {
    "api_base_url": "例如: https://api.your-domain.com",
    "ws_url": "例如: wss://api.your-domain.com/ws",
    "minio_endpoint": "例如: http://minio.your-domain.com:9000",
    "hunyuan3d_endpoint": "例如: https://hunyuan3d.tencentcloudapi.com",
    "node_service_endpoint": "例如: http://localhost:3001",
    "share_base_url": "例如: https://www.your-domain.com（手机扫码可访问的地址）",
}


class EndpointItem(BaseModel):
    """单个端点配置"""
    key: str
    value: str = ""
    label: str = ""
    placeholder: str = ""


class EndpointBatchUpdate(BaseModel):
    """批量更新端点"""
    items: List[EndpointItem]


class EndpointTestRequest(BaseModel):
    """测试端点请求"""
    key: str
    url: str


@router.get("/service-endpoints")
async def get_service_endpoints(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    获取所有服务端点配置（管理员）
    """
    try:
        from app.config import settings as app_settings

        # 从数据库读取
        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == SERVICE_ENDPOINTS_KEY)
        )
        setting = result.scalar_one_or_none()
        stored_values = setting.value if setting else {}

        # 与环境变量合并
        env_mapping = {
            "api_base_url": "",
            "ws_url": "",
            "minio_endpoint": getattr(app_settings, 'MINIO_ENDPOINT', 'http://localhost:9000'),
            "hunyuan3d_endpoint": getattr(app_settings, 'HUNYUAN3D_ENDPOINT', ''),
            "node_service_endpoint": getattr(app_settings, 'NODE_SERVICE_URL', 'http://localhost:3001'),
            "share_base_url": getattr(app_settings, 'SHARE_BASE_URL', ''),
        }

        items = []
        for key, default_val in SERVICE_ENDPOINTS_DEFAULTS.items():
            # 优先级：数据库 > 环境变量 > 默认值
            db_val = stored_values.get(key, "")
            env_val = env_mapping.get(key, "")
            value = db_val or env_val or default_val
            source = "db" if db_val else ("env" if env_val else "default")

            items.append({
                "key": key,
                "value": value,
                "label": SERVICE_ENDPOINTS_LABELS.get(key, key),
                "placeholder": SERVICE_ENDPOINTS_PLACEHOLDERS.get(key, ""),
                "source": source,
            })

        return {"items": items, "updated_at": str(setting.updated_at) if setting and setting.updated_at else None}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to get service endpoints: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get service endpoints: {str(e)}"
        )


@router.get("/service-endpoints/public")
async def get_service_endpoints_public(db: AsyncSession = Depends(get_db)):
    """
    公开只读端点：仅暴露 api_base_url 和 share_base_url，供前端启动时动态发现。
    无需认证（前端 bootstrap 尚未登录即可调用，且走同源 Nginx 反代）。
    不做任何密钥/内部端点泄露，仅返回前端渲染所需的主机前缀和分享基础地址。
    """
    try:
        from app.config import settings as app_settings

        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == SERVICE_ENDPOINTS_KEY)
        )
        setting = result.scalar_one_or_none()
        stored_values = setting.value if setting else {}

        env_api_base = getattr(app_settings, 'API_BASE_URL', '') or ''
        api_base_url = (stored_values.get('api_base_url') or env_api_base or '').strip()

        # ★ 分享链接基础地址（二维码/嵌入代码用）
        env_share_base = getattr(app_settings, 'SHARE_BASE_URL', '') or ''
        share_base_url = (stored_values.get('share_base_url') or env_share_base or '').strip()

        return {"api_base_url": api_base_url, "share_base_url": share_base_url}
    except Exception as e:
        logger.error(f"Failed to get public service endpoint: {str(e)}")
        # 失败时静默返回空，前端回退到同源默认
        return {"api_base_url": ""}


@router.put("/service-endpoints")
async def update_service_endpoints(
    body: EndpointBatchUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    批量更新服务端点配置（管理员）
    修改后前端需刷新页面才能生效
    """
    try:
        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == SERVICE_ENDPOINTS_KEY)
        )
        setting = result.scalar_one_or_none()

        current_values = setting.value if setting else {}

        # 合并更新
        for item in body.items:
            if item.value is not None:
                current_values[item.key] = item.value.strip()

        if setting is None:
            setting = HomepageSettings(
                key=SERVICE_ENDPOINTS_KEY,
                value=current_values,
            )
            db.add(setting)
        else:
            setting.value = current_values
            setting.updated_at = datetime.utcnow()

        await db.commit()
        await db.refresh(setting)

        logger.info(f"Service endpoints updated by {current_user.username}: {[i.key for i in body.items]}")
        return {
            "message": f"已更新 {len(body.items)} 个端点配置",
            "items": [{"key": i.key, "value": current_values.get(i.key, "")} for i in body.items],
            "updated_at": str(setting.updated_at),
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update service endpoints: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update service endpoints: {str(e)}"
        )


@router.post("/service-endpoints/test")
async def test_service_endpoint(
    body: EndpointTestRequest,
    current_user: User = Depends(require_role("admin")),
):
    """
    测试端点连通性（管理员）
    
    不同类型端点使用不同的测试策略：
    - api_base_url / node_service_endpoint: GET /health
    - minio_endpoint: GET /minio/health/cluster  
    - hunyuan3d_endpoint / tongyi3d_endpoint: GET 根路径
    - ws_url: 转 HTTP 后 GET /health
    """
    try:
        import httpx

        test_url = body.url.strip()
        
        # 自动补全协议前缀
        if not test_url.startswith(("http://", "https://", "ws://", "wss://")):
            return {"key": body.key, "status": "error", "message": "URL 格式无效，必须以 http:// 或 https:// 开头"}

        # 根据端点类型决定测试路径和方式
        key = body.key

        # WebSocket 端点 → 转为 HTTP 健康检查
        if test_url.startswith(("ws://", "wss://")):
            test_url = test_url.replace("ws://", "http://").replace("wss://", "https://").rstrip("/ws")
            test_url = f"{test_url}/health"

        # MinIO → 访问集群健康检查端点
        elif key == "minio_endpoint":
            test_url = test_url.rstrip("/") + "/minio/health/cluster"

        # Node.js 服务 / 后端API → 通用健康检查
        elif key in ("api_base_url", "node_service_endpoint"):
            test_url = test_url.rstrip("/") + "/health"

        # 云服务API → 直接测连通性 (GET)
        # (混元3D / 通义3D 没有标准 health 端点，测根路径即可)
        
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(test_url, follow_redirects=True)
            return {
                "key": body.key,
                "status": "success" if resp.status_code < 500 else "error",
                "code": resp.status_code,
                "message": f"HTTP {resp.status_code}",
            }
    except httpx.ConnectError:
        return {"key": body.key, "status": "error", "message": "连接失败：无法访问目标地址（请确认服务已启动）"}
    except httpx.TimeoutException:
        return {"key": body.key, "status": "error", "message": "连接超时（服务可能负载过高）"}
    except Exception as e:
        logger.error(f"Endpoint test failed for {body.key}: {str(e)}")
        return {"key": body.key, "status": "error", "message": f"测试失败: {str(e)}"}


# ==================== 模型防护配置接口 ====================


async def _load_model_protection(db: AsyncSession) -> dict:
    """读取模型防护配置（缺则创建默认），并补全缺失字段"""
    result = await db.execute(
        select(HomepageSettings).where(HomepageSettings.key == MODEL_PROTECTION_KEY)
    )
    setting = result.scalar_one_or_none()
    if setting is None:
        setting = HomepageSettings(key=MODEL_PROTECTION_KEY, value=BUILTIN_MODEL_PROTECTION)
        db.add(setting)
        await db.commit()
        await db.refresh(setting)
    value = dict(BUILTIN_MODEL_PROTECTION)
    if isinstance(setting.value, dict):
        value.update(setting.value)
    return value


@router.get("/model-protection")
async def get_model_protection(db: AsyncSession = Depends(get_db)):
    """
    获取模型防护配置（是否允许下载/导出、是否允许跨站引用）
    无需认证，前端展示下载按钮与防盗链提示时使用
    """
    try:
        value = await _load_model_protection(db)
        return {"key": MODEL_PROTECTION_KEY, "value": value}
    except Exception as e:
        logger.error(f"Failed to get model protection: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get model protection: {str(e)}"
        )


@router.put("/model-protection")
async def update_model_protection(
    body: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    更新模型防护配置（管理员）
    Body: {"value": {"allow_download": true, "allow_hotlink": false}}

    - allow_download: 是否允许下载/导出官网模型（控制前端下载按钮 + 后端 /download 接口）
    - allow_hotlink:  是否允许跨站引用模型静态资源（配合 nginx 防盗链使用）
    """
    try:
        value = body.get("value")
        if value is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Missing 'value' field in request body"
            )
        merged = dict(BUILTIN_MODEL_PROTECTION)
        merged.update({k: v for k, v in value.items() if k in BUILTIN_MODEL_PROTECTION})

        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == MODEL_PROTECTION_KEY)
        )
        setting = result.scalar_one_or_none()
        if setting is None:
            setting = HomepageSettings(key=MODEL_PROTECTION_KEY, value=merged)
            db.add(setting)
        else:
            setting.value = merged
            setting.updated_at = datetime.utcnow()
        await db.commit()
        await db.refresh(setting)
        logger.info(f"Model protection updated by {current_user.username}: {merged}")
        return {"key": setting.key, "value": setting.value, "updated_at": str(setting.updated_at)}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update model protection: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update model protection: {str(e)}"
        )


# ==================== 编辑器外观（背景配色盘）接口 ====================
# ★ 2026-11-10（用户诉求）：3D 空间编辑器的画布背景色由**后台动态控制**——
#   内置黑白，可再加 7 色（共 9），用户在前端设置里挑自己喜欢的。
#   存储复用 HomepageSettings(KV)，零迁移；前端按 id 选色，色值以后台为准。
EDITOR_APPEARANCE_KEY = "editor_appearance"
BUILTIN_EDITOR_APPEARANCE = {
    "version": 1,
    # ★ 2026-11-10（用户：纯黑底没做透明统一）：默认改为「透明」——
    #   画布 alpha=0，底下是编辑器内统一渐变，面板玻璃与画布同底色，不再出现一块纯黑。
    "defaultId": "transparent",
    "backgrounds": [
        {"id": "transparent", "label": "透明（统一）", "color": "#0b1120", "transparent": True},
        {"id": "ink", "label": "曜石黑", "color": "#0b1120"},
        {"id": "paper", "label": "宣纸白", "color": "#f5f6f8"},
        {"id": "navy", "label": "深海蓝", "color": "#0d2137"},
        {"id": "forest", "label": "墨玉绿", "color": "#0f2419"},
        {"id": "plum", "label": "暮色紫", "color": "#1a1326"},
        {"id": "slate", "label": "雾灰", "color": "#e8eaf0"},
        {"id": "sand", "label": "暖砂", "color": "#f3ead9"},
        {"id": "sky", "label": "天青", "color": "#dceef6"},
        {"id": "cocoa", "label": "深褐", "color": "#241a14"},
    ],
}

_APPEARANCE_COLOR_RE = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
_APPEARANCE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,32}$")


def _sanitize_editor_appearance(raw: Any) -> Dict[str, Any]:
    """收敛配置：非法 id/色值直接丢弃；至少保留内置黑白。

    「宁可丢一项，绝不把坏色值写库」——前端把色值直接塞进 THREE.Color，
    坏值会造成整个画布异常，代价远大于丢掉一个自定义色。
    """
    src = raw if isinstance(raw, dict) else {}
    items: List[Dict[str, Any]] = []
    seen = set()
    for it in (src.get("backgrounds") or [])[:16]:
        if not isinstance(it, dict):
            continue
        bid = str(it.get("id") or "").strip()
        color = str(it.get("color") or "").strip()
        if not _APPEARANCE_ID_RE.match(bid) or bid in seen:
            continue
        if not _APPEARANCE_COLOR_RE.match(color):
            continue
        label = str(it.get("label") or bid).strip()[:16] or bid
        entry: Dict[str, Any] = {"id": bid, "label": label, "color": color}
        if it.get("transparent") is True:
            entry["transparent"] = True
        seen.add(bid)
        items.append(entry)
    if not items:
        items = [dict(x) for x in BUILTIN_EDITOR_APPEARANCE["backgrounds"]]
    default_id = str(src.get("defaultId") or "").strip()
    if default_id not in {x["id"] for x in items}:
        default_id = items[0]["id"]
    return {"version": 1, "defaultId": default_id, "backgrounds": items}


async def _load_editor_appearance(db: AsyncSession) -> Dict[str, Any]:
    result = await db.execute(
        select(HomepageSettings).where(HomepageSettings.key == EDITOR_APPEARANCE_KEY)
    )
    setting = result.scalar_one_or_none()
    if setting is None:
        setting = HomepageSettings(
            key=EDITOR_APPEARANCE_KEY,
            value=dict(BUILTIN_EDITOR_APPEARANCE),
        )
        db.add(setting)
        await db.commit()
        await db.refresh(setting)
        return _sanitize_editor_appearance(setting.value)
    value = _sanitize_editor_appearance(setting.value or {})
    # ★ 2026-11-10 迁移：老配置没有「透明」项 → 补到首位并把默认改过来（用户点名黑底要统一）
    if not any(b.get("id") == "transparent" for b in value.get("backgrounds", [])):
        value["backgrounds"].insert(0, {"id": "transparent", "label": "透明（统一）", "color": "#0b1120", "transparent": True})
        if value.get("defaultId") == "ink":
            value["defaultId"] = "transparent"
    if (setting.value or {}) != value:
        setting.value = value
        setting.updated_at = datetime.utcnow()
        db.add(setting)
        await db.commit()
        await db.refresh(setting)
    return value


@router.get("/editor-appearance")
async def get_editor_appearance(db: AsyncSession = Depends(get_db)):
    """读取编辑器背景配色盘（公开只读：编辑器/移动端都要用，无需登录）。"""
    try:
        value = await _load_editor_appearance(db)
        return {"key": EDITOR_APPEARANCE_KEY, "value": value}
    except Exception as e:
        logger.error(f"Failed to get editor appearance: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get editor appearance: {str(e)}",
        )


@router.put("/editor-appearance")
async def update_editor_appearance(
    body: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """更新编辑器背景配色盘（管理员）。Body: {"value": {"defaultId": "ink", "backgrounds": [...]}}"""
    try:
        raw = body.get("value")
        if raw is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Missing 'value' field in request body",
            )
        value = _sanitize_editor_appearance(raw)
        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == EDITOR_APPEARANCE_KEY)
        )
        setting = result.scalar_one_or_none()
        if setting is None:
            setting = HomepageSettings(key=EDITOR_APPEARANCE_KEY, value=value)
            db.add(setting)
        else:
            setting.value = value
            setting.updated_at = datetime.utcnow()
        await db.commit()
        await db.refresh(setting)
        logger.info(f"Editor appearance updated by {current_user.username}: {len(value['backgrounds'])} colors")
        return {"key": setting.key, "value": setting.value, "updated_at": str(setting.updated_at)}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update editor appearance: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to update editor appearance: {str(e)}",
        )


# ==================== 可用生成模型接口 ====================

# 生成模型定义：所有可用的生成服务及对应的 API 密钥配置
GENERATION_MODEL_DEFINITIONS = [
    {
        "id": "hunyuan3d-cloud",
        "name": "hy-3d-3.0 标准版",
        "description": "腾讯混元3D hy-3d-3.0 标准版，平衡质量与速度，推荐日常使用",
        "category": "image-to-3d",
        "input_type": "image",
        "output_type": "glb",
        "api_category": "hunyuan3d",
        "required_keys": ["HUNYUAN3D_SECRET_ID", "HUNYUAN3D_SECRET_KEY"],
        "endpoint": "/api/v1/generation/hunyuan3d/upload",
        "icon": "hunyuan3d",
        "tags": ["云端API", "高质量", "腾讯"],
        "priority": 1,
    },
    {
        "id": "hunyuan3d-cloud-pro",
        "name": "hy-3d-3.1 专业版",
        "description": "腾讯混元3D hy-3d-3.1 专业版，最高质量，适合精细模型",
        "category": "image-to-3d",
        "input_type": "image",
        "output_type": "glb",
        "api_category": "hunyuan3d",
        "required_keys": ["HUNYUAN3D_SECRET_ID", "HUNYUAN3D_SECRET_KEY"],
        "endpoint": "/api/v1/generation/hunyuan3d/upload",
        "icon": "hunyuan3d",
        "tags": ["云端API", "专业版", "腾讯"],
        "priority": 2,
    },
    {
        "id": "hunyuan3d-cloud-express",
        "name": "HY-3D-Express 极速版",
        "description": "腾讯混元3D国际站极速版，10-20秒快速生成",
        "category": "image-to-3d",
        "input_type": "image",
        "output_type": "glb",
        "api_category": "hunyuan3d",
        "required_keys": ["HUNYUAN3D_SECRET_ID", "HUNYUAN3D_SECRET_KEY"],
        "endpoint": "/api/v1/generation/hunyuan3d/upload",
        "icon": "hunyuan3d",
        "tags": ["云端API", "极速", "腾讯"],
        "priority": 3,
    },
]


@router.get("/available-models")
async def get_available_models(
    db: AsyncSession = Depends(get_db),
):
    """
    获取所有可用的生成模型及其配置状态

    无需管理员权限，生成页面需要查询模型可用性

    Returns:
        models: 模型列表，每个包含配置状态
        - id: 模型ID
        - name: 显示名称
        - description: 描述
        - configured: 是否已配置密钥（true=可用，false=需配置）
        - missing_keys: 缺少的配置项列表
        - available: 是否真正可用（configured + enabled）
    """
    try:
        from app.config import settings as app_settings

        # 查询所有 API 密钥配置
        result = await db.execute(
            select(ApiKeyConfig).where(ApiKeyConfig.is_active == True)
        )
        configs = result.scalars().all()
        config_map = {cfg.config_key: cfg.value for cfg in configs}

        models = []
        for model_def in GENERATION_MODEL_DEFINITIONS:
            missing_keys = []
            configured = True

            for key in model_def["required_keys"]:
                # 优先从数据库读取，再从环境变量读取
                db_val = config_map.get(key, "")
                env_raw = getattr(app_settings, key, "")
                env_val = str(env_raw) if env_raw else ""
                if not db_val and not env_val:
                    missing_keys.append(key)
                    configured = False

            # 检查启用状态：数据库 > 环境变量 > 默认启用
            enabled_key = f"{model_def['api_category'].upper()}_ENABLED"
            enabled = True  # 默认启用（如果相关服务没有启用开关）
            if enabled_key in config_map:
                enabled = config_map.get(enabled_key, "").lower() == "true"
            else:
                env_enabled = getattr(app_settings, enabled_key, None)
                if env_enabled is not None:
                    enabled = bool(env_enabled)

            models.append({
                **model_def,
                "configured": configured,
                "available": configured and enabled,
                "missing_keys": missing_keys,
                "enabled": enabled,
            })

        return {
            "models": models,
            "total": len(models),
            "available_count": sum(1 for m in models if m["available"]),
        }
    except Exception as e:
        logger.error(f"Failed to get available models: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to get available models: {str(e)}"
        )

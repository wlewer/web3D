"""
入库自动压缩转换 + SOG 解包（2026-09-24，渐进加载 P0-A/P0-C）

核心诉求：传输体积是公网加载的最大瓶颈——435MB 原始 PLY @10Mbps ≈ 6 分钟，
而 SPZ/SOG 压缩格式体积只有 1/5~1/10。本服务在模型入库后**后台**自动处理：

① .ply/.splat ≥20MB → 转 .sog（splat-convert-service :3001）并切 model_url
② .sog ≥10MB → **解包成 meta.json+webp 流式目录**（纯 zipfile 成本极低）→
   Spark 对该目录原生流式渐进（按视点分页拉取 webp，GPU 着色器反解）——
   这补全了格式矩阵最后一块（SOG ZIP 解码在 GPU 内，CPU 无解包逻辑可复用，
   入库解包是零自研成本的渐进正解）

通用铁律：
- 原始文件**保留在磁盘**（可随时手工回滚，model_url_fallback 记录原 URL）
- 失败/超时**静默降级**：保持原 URL——渐进骨架管线已兜底加载体验，不阻塞入库
- 绝不阻塞上传/导入响应；失败不影响入库成功状态
"""
import asyncio
import logging
import os
import urllib.parse
import zipfile
from datetime import datetime
from typing import Optional

from app.services import splat_client

logger = logging.getLogger(__name__)

# 骨架管线已兜底加载体验 → 只对「下载体积真疼」的大文件做转换
MIN_CONVERT_BYTES = 20 * 1024 * 1024
CONVERT_EXTS = {'.ply', '.splat'}
MIN_UNPACK_BYTES = 10 * 1024 * 1024          # .sog 解包阈值（解包成本极低，阈值放宽）
MIN_LOD_BYTES = 50 * 1024 * 1024             # ★ LOD 阈值（2026-10-10）：≥50MB 才自动建分级 LOD，
                                             #   小模型 LOD 层数少收益低、转换分钟级不划算，避免浪费资源


def should_auto_convert(abs_path: str) -> bool:
    """入库判定：是否值得后台转 SOG"""
    try:
        ext = os.path.splitext(abs_path)[1].lower()
        if ext not in CONVERT_EXTS:
            return False
        return os.path.getsize(abs_path) >= MIN_CONVERT_BYTES
    except OSError:
        return False


def should_unpack_sog(abs_path: str) -> bool:
    """入库判定：SOG ZIP 是否值得解包成流式目录"""
    try:
        return os.path.splitext(abs_path)[1].lower() == '.sog' and os.path.getsize(abs_path) >= MIN_UNPACK_BYTES
    except OSError:
        return False


# ★ LOD 自动闭环（2026-10-10，2026-10-11 扩展）：≥50MB 的高斯源后台直出官方分级 LOD。
#   2026-10-11：纳入 .sog/.ksplat/.lcc —— 实测 splat-transform 3.10.0 源码(sog 归类为 'sog')
#   不支持 sog 直转 lod-meta，但两步归一化(sog→临时PLY→tag-lod)已验证可行且不额外叠损
#   (SOG→PLY 是 webp 逆量化无损)，故 SOG 存量也走 LOD 闭环。
LOD_EXTS = {'.ply', '.splat', '.spz', '.sog', '.ksplat', '.lcc'}


def should_build_lod(abs_path: str) -> bool:
    """入库判定：是否值得后台直出官方分级 LOD（lod-meta.json）"""
    try:
        ext = os.path.splitext(abs_path)[1].lower()
        if ext not in LOD_EXTS:
            return False
        return os.path.getsize(abs_path) >= MIN_LOD_BYTES
    except OSError:
        return False


def schedule_auto_convert(model_id: str, abs_path: str, auto_lod: bool = True) -> None:
    """入库后调度后台处理（fire-and-forget；绝不抛出、绝不阻塞响应）

    auto_lod=True（单传）：≥50MB 的 SOG/PLY/SPZ 等直接建造分级 LOD（两步归一化）；
    auto_lod=False（批量）：跳过重型 LOD 建造——SOG 仅做廉价的 zipfile 解包流式，
    留待「批量转 LOD」按钮统一触发，避免占用转换通道拖慢批量入库。
    """
    try:
        ext = os.path.splitext(abs_path)[1].lower()
        if ext == '.sog' and should_unpack_sog(abs_path):
            # SOG：单传优先建造分级 LOD；批量则只做廉价解包（快速流式，不占重通道）
            if auto_lod and should_build_lod(abs_path):
                asyncio.create_task(_lod_task(model_id, abs_path))
            else:
                asyncio.create_task(_unpack_task(model_id, abs_path))
        elif should_build_lod(abs_path) and auto_lod:
            # ★ ≥50MB 高斯源直出官方分级 LOD（单传自动闭环）
            asyncio.create_task(_lod_task(model_id, abs_path))
        elif should_auto_convert(abs_path):
            asyncio.create_task(_convert_task(model_id, abs_path))
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[auto-convert] 调度失败（忽略）: {e}")


def model_url_to_abs(model_url: str) -> Optional[str]:
    """/static-models/xxx → models/xxx 绝对路径（供调度方换算磁盘路径）"""
    if not model_url or '/static-models/' not in model_url:
        return None
    rel = urllib.parse.unquote(model_url.split('/static-models/', 1)[1].split('?')[0])
    here = os.path.dirname(os.path.abspath(__file__))          # backend/app/services
    project_root = os.path.dirname(os.path.dirname(os.path.dirname(here)))
    return os.path.join(project_root, 'models', rel)


def _project_models_dir() -> str:
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(here))), 'models')


async def _update_model_row(model_id: str, apply) -> bool:
    """独立会话更新模型行（apply(row) 内修改字段；返回行是否存在）"""
    from app.database import async_session_maker
    from app.models.model import Model3D
    from sqlalchemy import select

    async with async_session_maker() as db:
        row = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalars().first()
        if not row:
            logger.warning(f"[auto-convert] 模型记录不存在: {model_id}")
            return False
        apply(row)
        await db.commit()
        return True


async def _convert_task(model_id: str, abs_path: str) -> None:
    """后台任务：健康检查 → PLY 转 SOG → 更新 model_url/format/metadata"""
    src_name = os.path.basename(abs_path)
    try:
        if not await splat_client.check_health():
            logger.warning(f"[auto-convert] 转换服务不可用，保持原始格式: {src_name}")
            return

        dst = os.path.splitext(abs_path)[0] + '.sog'
        if os.path.exists(dst):
            logger.info(f"[auto-convert] SOG 已存在，跳过转换: {dst}")
        else:
            logger.info(f"[auto-convert] 开始 PLY→SOG: {src_name} ({os.path.getsize(abs_path)} bytes)")
            result = await splat_client.convert_ply_to_sog(abs_path, dst)
            logger.info(f"[auto-convert] 转换完成: {result}")

        if not os.path.exists(dst):
            logger.warning(f"[auto-convert] 转换产物缺失: {dst}")
            return
        sog_size = os.path.getsize(dst)
        if sog_size <= 0 or sog_size >= os.path.getsize(abs_path):
            logger.warning(f"[auto-convert] SOG 未变小（{sog_size}B），保持原始格式: {src_name}")
            return

        def apply(row):
            if row.format == 'sog':
                logger.info(f"[auto-convert] 已是 sog，跳过: {row.name}")
                return
            old_url = row.model_url
            filename = os.path.basename(dst)
            new_url = f"/static-models/{urllib.parse.quote(filename)}"

            row.model_url_fallback = old_url
            row.model_url = new_url
            row.format = 'sog'
            row.file_size = sog_size
            meta = row.metadata_json if isinstance(row.metadata_json, dict) else {}
            meta.update({
                'auto_converted': True,
                'converted_at': datetime.utcnow().isoformat(),
                'original_url': old_url,
                'original_format': os.path.splitext(abs_path)[1].lstrip('.'),
                'original_size': os.path.getsize(abs_path),
            })
            row.metadata_json = meta
            logger.info(
                f"[auto-convert] ✅ {row.name}: {src_name}({os.path.getsize(abs_path)//1048576}MB) "
                f"→ {filename}({sog_size//1048576}MB)，原始文件保留，model_url 已切换"
            )

        await _update_model_row(model_id, apply)
    except Exception as e:  # noqa: BLE001 —— 静默降级：转换失败绝不影响入库
        logger.warning(f"[auto-convert] 转换失败（保持原始格式，渐进骨架已兜底体验）: {src_name} — {e}")


async def _unpack_task(model_id: str, abs_path: str) -> None:
    """后台任务：SOG ZIP → 解包成 meta.json+webp 流式目录 → format=streaming（Spark 原生渐进）"""
    src_name = os.path.basename(abs_path)
    try:
        stem = os.path.splitext(src_name)[0]
        out_dir = os.path.join(_project_models_dir(), 'converted', stem)
        meta_path = os.path.join(out_dir, 'meta.json')

        if not os.path.exists(meta_path):
            os.makedirs(out_dir, exist_ok=True)
            with zipfile.ZipFile(abs_path) as zf:
                zf.extractall(out_dir)
            logger.info(f"[auto-unpack] SOG 解包完成: {src_name} → {out_dir}")

        if not os.path.exists(meta_path):
            logger.warning(f"[auto-unpack] 解包后无 meta.json（非标准 SOG 包）: {src_name}")
            return

        meta_rel = f"converted/{stem}/meta.json"
        stream_url = f"/static-models/{urllib.parse.quote(meta_rel)}"
        new_model_url = f"/static-models/{urllib.parse.quote('converted/' + stem + '/meta.json')}"

        def apply(row):
            if row.format == 'streaming' and row.stream_url == stream_url:
                logger.info(f"[auto-unpack] 已是流式，跳过: {row.name}")
                return
            row.model_url_fallback = row.model_url
            row.model_url = new_model_url
            row.stream_url = stream_url
            row.format = 'streaming'
            meta = row.metadata_json if isinstance(row.metadata_json, dict) else {}
            meta.update({
                'auto_unpacked': True,
                'unpacked_at': datetime.utcnow().isoformat(),
                'original_sog_url': f"/static-models/{urllib.parse.quote(src_name)}",
            })
            row.metadata_json = meta
            logger.info(f"[auto-unpack] ✅ {row.name}: SOG → 流式目录（Spark 原生渐进），stream_url 已切换")

        await _update_model_row(model_id, apply)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[auto-unpack] 解包失败（保持原始 SOG 直连）: {src_name} — {e}")


def _dir_size(path: str) -> int:
    """目录总大小（lod-meta.json + 全部分块 webp/json，与 import 端点同口径）"""
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            if name.lower().endswith(('.json', '.webp')):
                try:
                    total += os.path.getsize(os.path.join(root, name))
                except OSError:
                    pass
    return total


async def _lod_task(model_id: str, abs_path: str) -> None:
    """后台任务：官方分级 LOD（lod-meta.json + 分块）→ 原地升级记录为 lod-sog 流式

    ★ 2026-10-10 新增（上传自动 LOD 闭环）：
    - 只对 ≥50MB 的 .ply/.splat/.spz 触发（should_build_lod）；
    - 复用 model_convert._build_lod_official（100% 官方 splat-transform，国庆xxx 实证跑通）；
    - 成功后原地升级本记录（不新建条目）：stream_url→lod-meta.json、format=streaming、
      metadata_json.stream_format='lod-sog'；fallback 仅在 URL 变化时记录（幂等防污染）；
    - 失败静默降级：保持原 URL/原格式，绝不影响入库状态。
    """
    src_name = os.path.basename(abs_path)
    task_id = f"auto-lod-{model_id[:8]}"
    try:
        # ★ 延迟 import：models.py → 本模块，顶层 import model_convert 会形成循环依赖
        from app.api.v1.model_convert import _build_lod_official, _load_lod_convert_config

        cfg = await _load_lod_convert_config()
        stem = os.path.splitext(src_name)[0]
        out_dir = os.path.join(_project_models_dir(), 'converted', stem)
        meta_path = os.path.join(out_dir, 'lod-meta.json')

        if not os.path.exists(meta_path):
            logger.info(f"[auto-lod] 开始官方分级 LOD 建造: {src_name} ({os.path.getsize(abs_path)} bytes)")
            await _build_lod_official(task_id, abs_path, out_dir, cfg)

        if not os.path.exists(meta_path):
            logger.warning(f"[auto-lod] 产物缺失（lod-meta.json 未生成）: {out_dir}")
            return

        lod_meta_url = f"/static-models/{urllib.parse.quote('converted/' + stem + '/lod-meta.json')}"
        lod_size = _dir_size(out_dir)

        def apply(row):
            if row.format == 'streaming' and row.stream_url == lod_meta_url:
                logger.info(f"[auto-lod] 已是 lod 流式，跳过: {row.name}")
                return
            old_url = row.model_url
            # ★ 幂等防污染：仅在 URL 实际变化时记录 fallback（对齐 models.py 修复）
            if old_url != lod_meta_url:
                row.model_url_fallback = old_url
            row.model_url = lod_meta_url
            row.stream_url = lod_meta_url
            row.format = 'streaming'
            # ★ 同步写 stream_format 列（不只是 metadata_json）：前端 getModelBadge 按列显示
            #   LOD/SOG 青紫标签，且 frontend-route 按列路由 octree 渲染器（与建造过程路径
            #   _run_background_lod_build:2185 保持一致，避免三条 LOD 路径行为漂移）。
            row.stream_format = 'lod-sog'
            row.file_size = lod_size
            meta = row.metadata_json if isinstance(row.metadata_json, dict) else {}
            meta.update({
                'auto_lod': True,
                'lod_at': datetime.utcnow().isoformat(),
                'original_url': old_url,
                'original_format': os.path.splitext(abs_path)[1].lstrip('.'),
                'original_size': os.path.getsize(abs_path),
                'stream_format': 'lod-sog',
            })
            row.metadata_json = meta
            logger.info(
                f"[auto-lod] ✅ {row.name}: {src_name}({os.path.getsize(abs_path)//1048576}MB) "
                f"→ 官方分级 LOD（{lod_size//1048576}MB），原地升级完成，原始文件保留"
            )

        await _update_model_row(model_id, apply)
    except Exception as e:  # noqa: BLE001 —— 静默降级：失败绝不影响入库
        logger.warning(f"[auto-lod] LOD 建造失败（保持原始格式）: {src_name} — {e}")

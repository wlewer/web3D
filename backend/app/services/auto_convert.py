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


def schedule_auto_convert(model_id: str, abs_path: str) -> None:
    """入库后调度后台处理（fire-and-forget；绝不抛出、绝不阻塞响应）"""
    try:
        ext = os.path.splitext(abs_path)[1].lower()
        if ext == '.sog' and should_unpack_sog(abs_path):
            asyncio.create_task(_unpack_task(model_id, abs_path))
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

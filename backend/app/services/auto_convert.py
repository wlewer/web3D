"""
入库自动压缩转换（2026-09-24，渐进加载 P0-A）

核心诉求：传输体积是公网加载的最大瓶颈——435MB 原始 PLY @10Mbps ≈ 6 分钟，
而 SPZ/SOG 压缩格式体积只有 1/5~1/10。本服务在模型入库后**后台**自动把大体积
原始高斯（.ply/.splat）转换为 .sog 并把 model_url 切到压缩件：

- 原始文件**保留在磁盘**（可随时手工回滚，model_url_fallback 记录原 URL）
- 转换走 splat-convert-service（:3001，splat-transform）+ CLI 兜底由其内部处理
- 转换失败/超时**静默降级**：保持原 URL——渐进骨架管线已兜底加载体验，不阻塞入库
- 阈值：≥20MB 的 .ply/.splat 才转（小文件本来秒开，转换不划算）

铁律：绝不删除原始文件；绝不阻塞上传/导入响应；失败不影响入库成功状态。
"""
import asyncio
import logging
import os
import urllib.parse
from datetime import datetime
from typing import Optional

from app.services import splat_client

logger = logging.getLogger(__name__)

# 骨架管线已兜底加载体验 → 只对「下载体积真疼」的大文件做转换
MIN_CONVERT_BYTES = 20 * 1024 * 1024
CONVERT_EXTS = {'.ply', '.splat'}


def should_auto_convert(abs_path: str) -> bool:
    """入库判定：是否值得后台转 SOG"""
    try:
        ext = os.path.splitext(abs_path)[1].lower()
        if ext not in CONVERT_EXTS:
            return False
        return os.path.getsize(abs_path) >= MIN_CONVERT_BYTES
    except OSError:
        return False


def schedule_auto_convert(model_id: str, abs_path: str) -> None:
    """入库后调度后台转换（fire-and-forget；绝不抛出、绝不阻塞响应）"""
    if not should_auto_convert(abs_path):
        return
    asyncio.create_task(_convert_task(model_id, abs_path))


async def _convert_task(model_id: str, abs_path: str) -> None:
    """后台任务：健康检查 → PLY 转 SOG → 更新 model_url/format/metadata（独立会话）"""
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

        # ── 更新 DB（独立会话；model_url 切到 SOG，原始记入 fallback 与 metadata）──
        from app.database import async_session_maker
        from app.models.model import Model3D
        from sqlalchemy import select

        async with async_session_maker() as db:
            row = (await db.execute(
                select(Model3D).where(Model3D.id == model_id)
            )).scalars().first()
            if not row:
                logger.warning(f"[auto-convert] 模型记录不存在: {model_id}")
                return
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
            await db.commit()

            logger.info(
                f"[auto-convert] ✅ {row.name}: {src_name}({os.path.getsize(abs_path)//1048576}MB) "
                f"→ {filename}({sog_size//1048576}MB)，原始文件保留，model_url 已切换"
            )
    except Exception as e:  # noqa: BLE001 —— 静默降级：转换失败绝不影响入库
        logger.warning(f"[auto-convert] 转换失败（保持原始格式，渐进骨架已兜底体验）: {src_name} — {e}")


def model_url_to_abs(model_url: str) -> Optional[str]:
    """/static-models/xxx → models/xxx 绝对路径（供调度方换算磁盘路径）"""
    if not model_url or '/static-models/' not in model_url:
        return None
    rel = urllib.parse.unquote(model_url.split('/static-models/', 1)[1].split('?')[0])
    here = os.path.dirname(os.path.abspath(__file__))          # backend/app/services
    project_root = os.path.dirname(os.path.dirname(os.path.dirname(here)))
    return os.path.join(project_root, 'models', rel)

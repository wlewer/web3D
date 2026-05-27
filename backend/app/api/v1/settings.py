"""
Web3D Backend - 系统设置API路由
System Settings API endpoints - global render defaults, API keys, etc.
"""
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Dict, List, Optional
from datetime import datetime

from app.database import get_db
from app.models.settings import HomepageSettings, ApiKeyConfig, API_KEY_DEFINITIONS, GalleryLayoutSettings
from app.models.user import User
from app.dependencies import require_role
from loguru import logger

router = APIRouter()

RENDER_DEFAULTS_KEY = "render_defaults"
CAROUSEL_CONFIG_KEY = "carousel_config"
GALLERY_LAYOUT_KEY = "layout_presets"


@router.get("/render-defaults")
async def get_render_defaults(
    db: AsyncSession = Depends(get_db),
):
    """
    获取全局渲染默认配置
    Get global render defaults

    无需登录认证，首页和admin页面都需要读取
    """
    try:
        result = await db.execute(
            select(HomepageSettings).where(HomepageSettings.key == RENDER_DEFAULTS_KEY)
        )
        setting = result.scalar_one_or_none()

        if setting is None:
            # 未有配置时返回空对象，前端使用组件默认值
            return {"key": RENDER_DEFAULTS_KEY, "value": {}}

        return {"key": setting.key, "value": setting.value}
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
                    # 从环境变量读取当前值作为初始值
                    value=getattr(app_settings, defn["config_key"], "") or "",
                )
                db.add(new_config)

        # 批量提交同步
        if db.new:
            await db.flush()

        # 2. 查询所有配置，按 category 和 sort_order 排序
        result = await db.execute(
            select(ApiKeyConfig).order_by(
                ApiKeyConfig.category, ApiKeyConfig.sort_order
            )
        )
        configs = result.scalars().all()

        items = []
        for cfg in configs:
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
                "value": _mask_value(cfg.value) if cfg.value else "",
                "label": cfg.label,
                "description": cfg.description,
                "sort_order": cfg.sort_order,
                "is_active": cfg.is_active,
                "source": source,
                "updated_at": str(cfg.updated_at) if cfg.updated_at else None,
            })

        # 按分类分组返回
        categories: Dict[str, Dict[str, Any]] = {}
        category_labels = {
            "hunyuan3d": "腾讯混元3D",
            "minio": "MinIO 对象存储",
            "oauth": "OAuth2 登录",
            "smtp": "邮件服务",
        }

        for item in items:
            cat = item["category"]
            if cat not in categories:
                categories[cat] = {
                    "label": category_labels.get(cat, cat),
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
                    value=getattr(app_settings, defn["config_key"], "") or "",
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

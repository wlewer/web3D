"""Database models"""
from app.models.user import User
from app.models.model import Model3D, ModelLike
from app.models.model_asset import ModelAsset
from app.models.quota import UserQuota
from app.models.settings import HomepageSettings, UserSettings, ApiKeyConfig
from app.models.supersplat_task import SuperSplatTask
from app.models.tenant import Tenant, TenantConfig
from app.models.website_template import (
    WebsiteTemplate, NavMenu, TemplateSlot, RegisteredComponent,
    _register_user_relationships,
)
from app.models.page import Page, PageVersion
from app.models.convert_task import ConvertTask
from app.models.render_engine import RenderEngine, RenderStrategy, RenderConfigSnapshot, OfficialRepo, INITIAL_OFFICIAL_REPOS, TenantEnginePolicy
from app.models.audit_log import AuditLog
from app.models.annotation import Annotation

# 确保 User 模型的反向关系到网站模板系统
_register_user_relationships()

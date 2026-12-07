"""Database models

注意：本文件必须显式 import 每一个模型模块，否则该模块里定义的表不会注册到
Base.metadata，导致：
  1) PostgreSQL 启动时不会自动建这些表（schema_sync 也无能为力，除非是 raw-DDL 表）
  2) Alembic / ORM 查询找不到表
新增模型文件后，务必在此处补一行 import —— 这是「ORM 表遗漏」的根因防线。
"""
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
# 数字孪生看板：数据源连接（twin_datasources）+ 时序指标（metric_series）
# 遗漏 import 会导致 schema_sync 不建表（见文件头「ORM 表遗漏」防线）
from app.models.datasource import TwinDatasource  # noqa: F401
from app.models.metric_series import MetricSeries  # noqa: F401
from app.models.dashboard_layout import DashboardLayout  # noqa: F401
# 以下两个文件曾被遗漏 import，导致 scene_templates / template_versions /
# llm_model_configs 表未注册进 ORM，已在 v0.3 起强制补回
from app.models.template import SceneTemplate, TemplateVersion  # noqa: F401
from app.models.llm_model import LLMModelConfig  # noqa: F401
# 3DGS 空间展厅：场景编排三表（scenes / scene_instances / scene_annotations）
# 遗漏 import 会导致 schema_sync 不建表（见文件头「ORM 表遗漏」防线）
from app.models.scene import Scene, SceneInstance, SceneAnnotation  # noqa: F401
# 模型类型字典（后台可增改排序停用；遗漏 import 会导致 schema_sync 不建表）
from app.models.model_category import ModelCategoryDict  # noqa: F401
# L1-L4 视觉特效档案（遗漏 import ⇒ schema_sync 不建表）
from app.models.effect_profile import EffectProfile  # noqa: F401
from app.models.effect_pattern import EffectPattern  # noqa: F401
# 3D/4D 录制棚跨设备持久化（档案 + 用户状态）；遗漏 import 会不建表
from app.models.orbit_capture import (  # noqa: F401
    OrbitCaptureProfile, OrbitCaptureSession, OrbitCaptureUserState,
)

# 确保 User 模型的反向关系到网站模板系统
_register_user_relationships()

# 数字舞台任务队列（P2）；遗漏 import 会导致 schema_sync 不建表
from app.models.stage_job import StageJob  # noqa: F401
# 面板模板与模型空间标定；遗漏 import 同样会导致 schema_sync 不建表
from app.models.panel_template import PanelTemplate  # noqa: F401
from app.models.model_spatial_profile import ModelSpatialProfile  # noqa: F401
# 开发经验与规范闭环；项目、标签、试错、证据、关联和活动必须同库事务持久化
from app.models.dev_knowledge import (  # noqa: F401
    DevProject, DevTag, DevItem, DevAttempt, DevEvidence,
    DevRelation, DevComment, DevActivity, DevModelRun,
)

"""
Web3D Backend - 渲染引擎插件化与版本控制数据模型
Render Engine Plugin & Version Control models:

  RenderEngine        - 渲染引擎版本注册表（每个 engine_key + version 一行）
  RenderStrategy       - 渲染策略（engine_chain 按格式/设备的自定义回退链）
  RenderConfigSnapshot - 配置快照（引擎晋升/菜单绑版本时写入，支持一键回滚）

设计依据：docs/03-技术文档/OK渲染引擎插件化与后台版本控制-可行性技术方案-v1.1.md §3.2 / §3.12 / §3.13
"""
from sqlalchemy import (
    Column, String, Integer, Boolean, DateTime, BigInteger, JSON, Text, UniqueConstraint,
)
from sqlalchemy.sql import func
import uuid

from app.database import Base


class RenderEngine(Base):
    """
    渲染引擎版本表
    每个 (engine_key, version) 唯一一行；引擎路径/状态/优先级/类型均存于此。
    """
    __tablename__ = "render_engines"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    engine_key = Column(String(32), nullable=False, index=True)   # iframe/spark/threepipe/playcanvas/cesium/osm
    version = Column(String(32), nullable=False)
    engine_kind = Column(String(16), nullable=False, index=True)  # iframe/spark/threepipe（取代前端硬编码判断）
    viewer_path = Column(String(255), nullable=True)              # iframe 类引擎的相对路径，如 /app/supersplat-viewer26/index.html
    entry_params = Column(JSON, nullable=True, default=dict)      # 版本相关查询参数模板，如 {"model": "${url}"}
    supported_formats = Column(JSON, nullable=True, default=list) # 支持的模型格式列表
    gpu_tier = Column(String(16), nullable=True)                  # low/mid/high
    max_file_size = Column(BigInteger, nullable=True)             # 最大文件字节数
    is_active = Column(Boolean, default=True)
    status = Column(String(16), default="beta")                  # stable/beta/disabled/archived
    priority = Column(Integer, default=0)                        # 同 engine_key 内 stable 的最高 priority 优先
    checksum = Column(String(64), nullable=True)                 # 版本目录构建指纹（sha256），完整性校验
    archived_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, server_default=func.now())

    __table_args__ = (
        UniqueConstraint("engine_key", "version", name="uq_render_engines_key_version"),
    )

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "engine_key": self.engine_key,
            "version": self.version,
            "engine_kind": self.engine_kind,
            "viewer_path": self.viewer_path,
            "entry_params": self.entry_params or {},
            "supported_formats": self.supported_formats or [],
            "gpu_tier": self.gpu_tier,
            "max_file_size": self.max_file_size,
            "is_active": self.is_active,
            "status": self.status,
            "priority": self.priority,
            "checksum": self.checksum,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class RenderStrategy(Base):
    """
    渲染策略表
    engine_chain 为 [{engine_key, version?}] 数组；version 省略时取该 engine_key 的 stable 最高 priority。
    """
    __tablename__ = "render_strategy"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String(64), nullable=False)
    engine_chain = Column(JSON, nullable=False, default=list)
    rollout = Column(Integer, default=100)                        # 灰度百分比 0-100
    created_at = Column(DateTime, server_default=func.now())

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "engine_chain": self.engine_chain or [],
            "rollout": self.rollout,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class RenderConfigSnapshot(Base):
    """
    配置快照表（阶段 6 启用）
    记录 render_engines / render_strategy / nav_menus.config 的完整状态，支持一键回滚。
    """
    __tablename__ = "render_config_snapshots"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    snapshot = Column(JSON, nullable=False)                       # 三表完整状态
    reason = Column(String(255), nullable=True)
    created_at = Column(DateTime, server_default=func.now())

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "snapshot": self.snapshot,
            "reason": self.reason,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


# 初始引擎 seed 清单（§3.13.2）：v1.0.0 全部 stable 作为上线基线
INITIAL_ENGINES = [
    {"engine_key": "iframe",     "version": "v1.0.0", "engine_kind": "iframe",    "viewer_path": "/app/supersplat-viewer26/index.html"},
    {"engine_key": "spark",      "version": "v1.0.0", "engine_kind": "spark",     "viewer_path": None},
    {"engine_key": "threepipe",  "version": "v1.0.0", "engine_kind": "threepipe", "viewer_path": None},
    {"engine_key": "playcanvas", "version": "v1.0.0", "engine_kind": "iframe",    "viewer_path": "/app/playcanvas/index.html"},
    {"engine_key": "cesium",     "version": "v1.0.0", "engine_kind": "iframe",    "viewer_path": "/app/cesium/index.html"},
    {"engine_key": "osm",        "version": "v1.0.0", "engine_kind": "iframe",    "viewer_path": "/app/osm/index.html"},
]

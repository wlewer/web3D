"""
3D/4D 录制棚（HONGYANG 模块）跨设备持久化表
================================================
两张表，均按 `created_by`（users.id）隔离：
  - orbit_capture_profiles：模型参数档案（每个用户 + 每个模型一条）
  - orbit_capture_user_state：用户级会话参数 + 字段锁（每用户一条）

设计对齐 dashboard_layouts / model_annotations：
  - String(36) uuid 主键；tenant_id 随用户；created_by String(36)
  - JSON 存完整快照，键列用于索引/隔离；前端加字段零迁移
  - version 乐观锁：并发保存冲突返回 409
  - 数据表由启动 `schema_sync` 的 Base.metadata.create_all 自动创建
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    BigInteger, Boolean, Column, DateTime, Float, Index, Integer, JSON, String, Text,
)

from app.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class OrbitCaptureProfile(Base):
    """模型录制参数档案（按用户 + model_key 唯一）"""

    __tablename__ = "orbit_capture_profiles"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    tenant_id = Column(String(36), nullable=True, index=True, comment="租户隔离")
    created_by = Column(String(36), nullable=False, index=True, comment="归属用户 users.id")

    # 模型身份：URL 为规范化 origin+path；本地上传为 file:sha256:<hash>
    model_key = Column(String(512), nullable=False, comment="跨设备稳定模型身份")
    model_name = Column(String(255), nullable=True)
    kind = Column(String(16), nullable=True, comment="mesh / gaussian")
    hint = Column(String(255), nullable=True)
    url = Column(Text, nullable=True)

    snapshot = Column(JSON, nullable=False, default=dict, comment="录制参数快照")
    snapshot_v = Column(Integer, nullable=False, default=1, comment="快照 schema 版本")
    summary = Column(JSON, nullable=True, comment="决策摘要")
    runs = Column(JSON, nullable=True, comment="历次采集摘要（不含图片）")
    frames = Column(Integer, nullable=False, default=0)
    pass_rate = Column(Float, nullable=False, default=0)

    # 图片只存最新一份 dataURL：避免把每次采集的图都堆进数据库
    poster_data = Column(Text, nullable=True, comment="最新海报 dataURL")
    gallery_data = Column(JSON, nullable=True, comment="最新帧网格 dataURL 数组(<=8)")

    starred = Column(Boolean, nullable=False, default=False)
    starred_at = Column(DateTime(timezone=True), nullable=True)
    version = Column(Integer, nullable=False, default=1, comment="乐观锁")
    # 软删墓碑：跨设备同步时用于删除旧设备上的副本，避免“删了又被传回来”
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)

    created_at = Column(DateTime(timezone=True), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)

    __table_args__ = (
        Index(
            "ix_orbit_capture_profile_owner_model",
            "created_by", "model_key", unique=True,
        ),
        Index("ix_orbit_capture_profile_tenant", "tenant_id", "created_by"),
    )


class OrbitCaptureSession(Base):
    """一次可训练录制导出的不可变护照。"""

    __tablename__ = "orbit_capture_sessions"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    capture_token = Column(String(80), nullable=True, unique=True, index=True, comment="客户端幂等令牌")
    import_uid = Column(String(40), nullable=False, unique=True, index=True, comment="orbit_<8hex>")
    profile_id = Column(String(36), nullable=True, index=True, comment="录制档案；不设级联删除")
    created_by = Column(String(36), nullable=False, index=True)
    family_key = Column(String(120), nullable=False, default="", index=True)
    model_key = Column(String(512), nullable=False, default="")
    work_ref = Column(String(160), nullable=False, default="")
    scene_ref = Column(String(160), nullable=False, default="")
    status = Column(String(24), nullable=False, default="imported", index=True)
    grade = Column(String(8), nullable=False, default="unknown")
    grade_reason = Column(JSON, nullable=False, default=dict)
    frame_count = Column(Integer, nullable=False, default=0)
    manifest_json = Column(JSON, nullable=False, default=dict)
    artifact_uri = Column(Text, nullable=False, default="")
    artifact_sha256 = Column(String(64), nullable=False, default="")
    manifest_sha256 = Column(String(64), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), default=_utcnow, index=True)
    finished_at = Column(DateTime(timezone=True), nullable=True)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)

    __table_args__ = (
        Index("ix_orbit_capture_session_owner_created", "created_by", "created_at"),
        Index("ix_orbit_capture_session_profile", "profile_id", "created_at"),
    )


class OrbitCaptureUserState(Base):
    """用户级录制会话参数（每用户一条，跨设备恢复最近参数与字段锁）"""

    __tablename__ = "orbit_capture_user_state"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    tenant_id = Column(String(36), nullable=True, index=True)
    created_by = Column(String(36), nullable=False, unique=True, index=True, comment="归属用户 users.id")

    session = Column(JSON, nullable=True, comment="options/traj/rec/recMode/gridOn（不含模型字节）")
    locks = Column(JSON, nullable=True, comment="3D 轨迹/4D 阵列/输出字段锁")
    client_saved_at = Column(BigInteger, nullable=True, comment="客户端保存时间(ms)，用于新旧比较")
    version = Column(Integer, nullable=False, default=1)

    created_at = Column(DateTime(timezone=True), default=_utcnow)
    updated_at = Column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)

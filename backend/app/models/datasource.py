"""
数据源配置表（twin_datasources）
=================================
数字孪生看板的「数据源连接」单一真源（对标 FUXA 的连接器 / ThingsBoard 的 datasource 模型）。

★ 安全铁律（S1-0，P0）：
  - 连接配置（可能含 DB 密码 / API Token / WS 鉴权）**整体 Fernet 加密**存 `config_enc`，
    复用 `services/llm/crypto.py`（Key 来自 env.LLM_KEY_ENCRYPTION_KEY，部署必须固定）。
  - 列表/详情 API 只返回**脱敏后**的 config（密钥字段打码），前端永不见明文。
  - 归属过滤：非平台管理员仅能看/改 `created_by == 自己` 的记录（跨租户不可见）。

代码级约定（对齐 llm_model_configs）：
  - PK 用 String(36) uuid；`created_by` String(36) 对齐 users.id。
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, Column, DateTime, Index, Integer, String, Text

from app.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class TwinDatasource(Base):
    """数字孪生看板数据源（twin_datasources）"""

    __tablename__ = "twin_datasources"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    tenant_id = Column(String(36), nullable=True, index=True, comment="租户隔离（NULL=平台级）")
    created_by = Column(
        String(36), nullable=True, index=True, comment="归属用户（String 对齐 users.id）"
    )
    name = Column(String(100), nullable=False, comment="数据源名称")
    type = Column(String(16), nullable=False, comment="rest | ws | db | excel")
    config_enc = Column(
        Text, nullable=True, default="", comment="Fernet 加密的 JSON 连接配置（含密钥）"
    )
    refresh_interval = Column(
        Integer, nullable=True, comment="轮询秒数（ws 忽略；NULL=默认）"
    )
    is_active = Column(Boolean, nullable=False, default=True, comment="启用状态")
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)

    __table_args__ = (
        Index("ix_twin_datasource_owner", "tenant_id", "created_by"),
    )

    def __repr__(self) -> str:
        return f"<TwinDatasource {self.name} ({self.type})>"

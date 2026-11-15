"""
看板布局持久化表（dashboard_layouts）
======================================
把「看板模板编辑器」的布局从浏览器 `localStorage` 迁到后端（S4-1），
使布局可跨设备/跨人共享、可版本化、可作为后续发布快照的输入。

设计（对齐 `model_annotations` 的乐观锁与租户字段）
-------------------------------------------------
- 一个用户 + 一个模板 = 一条记录（`template_id` + `created_by`）。
- `blocks_json` 存完整区块数组（与前端 `saveDashboardEdits` 的 `blocks` 形状一致）。
- `version` **乐观锁**：并发保存走 CAS，冲突返回 409，避免互相覆盖。
- **不存密钥**：区块里只应有数据源引用（`binding.entityId` / endpoint），
  真实密钥在 `twin_datasources.config_enc` 加密存放。

代码级约定（对齐 twin_datasources / llm_model_configs）
-----------------------------------------------------
- PK 用 String(36) uuid；`created_by` String(36) 对齐 users.id。
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, Index, Integer, String, Text

from app.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class DashboardLayout(Base):
    """看板模板布局（dashboard_layouts）"""

    __tablename__ = "dashboard_layouts"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    tenant_id = Column(String(36), nullable=True, index=True, comment="租户隔离（NULL=平台级）")
    created_by = Column(
        String(36), nullable=True, index=True, comment="归属用户（String 对齐 users.id）"
    )
    template_id = Column(String(64), nullable=False, comment="模板 id（如 001 / park-overview）")
    name = Column(String(100), nullable=True, comment="布局名称（可覆盖模板名）")
    blocks_json = Column(
        Text, nullable=False, default="[]", comment="区块数组 JSON（绝对定位版式树）"
    )
    version = Column(Integer, nullable=False, default=1, comment="乐观锁版本（CAS）")
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)

    __table_args__ = (
        # 同一用户同一模板唯一（upsert 依据）
        Index("ix_dashboard_layout_owner_template", "template_id", "created_by", unique=True),
        Index("ix_dashboard_layout_tenant", "tenant_id", "created_by"),
    )

    def __repr__(self) -> str:
        return f"<DashboardLayout {self.template_id} v{self.version}>"

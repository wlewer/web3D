# -*- coding: utf-8 -*-
"""L1-L4 视觉特效档案（声明式、版本化、引擎无关）

设计（2026-11-22 用户裁决：独立档案 + 引擎/菜单/模型三层绑定）：
- 档案只描述“四层是什么”（调色/时长/图案/后处理），不含任何引擎实现；
- 引擎版本/菜单/模型的**引用**嵌入现有配置（entry_params / config / metadata_json），
  因此现有 render_config_snapshots 的回滚天然覆盖绑定关系；
- 内置默认档案 = 现有硬编码值，后台未发布时行为与今天完全一致。
"""
from sqlalchemy import Column, DateTime, Integer, JSON, String
from sqlalchemy.sql import func

from app.database import Base


class EffectProfile(Base):
    __tablename__ = "effect_profiles"

    id = Column(String(36), primary_key=True)
    profile_key = Column(String(64), nullable=False, unique=True, index=True)  # default / 自定义 key
    name = Column(String(120), nullable=False, default="")
    version = Column(Integer, nullable=False, default=1)
    schema_version = Column(String(32), nullable=False, default="wb-effects/v1")
    payload = Column(JSON, nullable=False, default=dict)
    status = Column(String(20), nullable=False, default="published")   # draft / published / archived
    checksum = Column(String(64), nullable=True)
    created_by = Column(String(36), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

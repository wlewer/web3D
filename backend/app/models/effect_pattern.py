# -*- coding: utf-8 -*-
"""L1-L4 图案目录与后台覆盖（2026-11-22）

- 目录真源 = viewer 的 m23 注册表：viewer 加载后把 key/label/knobs 上报，服务端只存元数据；
- 后台只覆盖 enabled / sort / default_params（绝不存/下发可执行代码）；
- 新增算法：代码里 __wbStrategiesRegister(key, fn) + 本表自动出现，面板按覆盖生效。
"""
from sqlalchemy import Boolean, Column, DateTime, Integer, JSON, String
from sqlalchemy.sql import func

from app.database import Base


class EffectPattern(Base):
    __tablename__ = "effect_patterns"

    key = Column(String(64), primary_key=True)
    label = Column(String(120), nullable=False, default="")
    hint = Column(String(200), nullable=True)
    kind = Column(String(32), nullable=True)
    # ★ 2026-11-25 后台预设：非空 = 该行是「基准算法 + 参数」的变体（无需改渲染引擎代码）
    base = Column(String(64), nullable=True)
    # ★ 2026-11-25 viewer 上报：该图案在 LOD(WebGPU) 路线是否有确切语义（供后台展示）
    lod = Column(Boolean, nullable=True)
    knobs = Column(JSON, nullable=True)
    enabled = Column(Boolean, nullable=False, default=True)
    sort = Column(Integer, nullable=True)
    default_params = Column(JSON, nullable=True)
    reported_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_by = Column(String(36), nullable=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

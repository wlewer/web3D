"""模型类型字典（可后台管理的新增/改名/排序/停用）

设计说明：
- code  = 落库到 models_3d.category 的值（内置沿用英文 key：food/animal…；
          自定义沿用中文本身，兼容历史数据）
- label = 界面展示名
- 内置 13 类由启动时幂等播种（is_builtin=True），不可删除，只能改名/排序/停用
- 停用只影响下拉可选性，不改变已落库模型
"""
from sqlalchemy import Column, String, Integer, Boolean, DateTime
from sqlalchemy.sql import func

from app.database import Base


class ModelCategoryDict(Base):
    __tablename__ = "model_categories"

    id = Column(String(36), primary_key=True)
    code = Column(String(20), nullable=False, unique=True, index=True)
    label = Column(String(50), nullable=False)
    sort_order = Column(Integer, nullable=False, default=0)
    enabled = Column(Boolean, nullable=False, default=True)
    is_builtin = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

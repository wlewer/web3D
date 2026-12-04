"""
模型空间标定（model_spatial_profiles）

★ 为什么需要这张表：3DGS 的 .splat/.sog 只有"渲染单位"，没有米、没有朝向。
  而卡片体系里三件事全都依赖它：
    1) 接近触发半径按**米**配（3 m / 10 m）→ 必须有 米/单位(mpu) 才能换算；
    2) 世界坐标面板的尺寸按**米**设计（1.4×0.9 m 展签）→ 同样要 mpu；
    3) 遮挡代理与贴墙法线要贴合模型真实体量 → 需要朝向与代理包。
  demo 阶段这些散在 cards.json 里（rotation / realHeightMeters / occluders），
  但它们是**模型属性**，不是场景属性：同一个模型在任何场景里朝向和真实高度都一样。
  散着放会导致"每个场景各配一份、互相漂移"，所以收到这张按 model_id 唯一的表。

★ 沿用 model_annotations / panel_templates 的「结构化键列 + data JSON 双轨」：
  键列用于索引与租户隔离，data(JSON) 存完整载荷 → 前端加字段零迁移。
"""
from sqlalchemy import (
    Column, String, Integer, Float, DateTime, JSON, ForeignKey, Index,
)
from sqlalchemy.sql import func

from app.database import Base


class ModelSpatialProfile(Base):
    """模型空间标定表（一个模型一条，唯一约束在 model_id）"""
    __tablename__ = "model_spatial_profiles"

    id = Column(Integer, primary_key=True, autoincrement=True)
    model_id = Column(
        String(36), ForeignKey("models_3d.id", ondelete="CASCADE"),
        nullable=False, unique=True, index=True,
    )
    tenant_id = Column(String(36), nullable=True, index=True)  # 随模型继承租户

    # —— 尺度与朝向（米制真值的两个必要量）——
    # 模型真实高度（米）。mpu 由它推导：mpu = real_height_meters / 包围盒 Y 向尺寸。
    # 必须用 Y（竖直）而不是最大轴：扁平宽景的最大轴是水平方向，用它会把相机放到屋顶上方。
    real_height_meters = Column(Float, nullable=True)
    # 朝向修正，欧拉角 [x, y, z]（弧度）。3DGS 训练结果的"上"不一定是 +Y，需显式标定。
    rotation = Column(JSON, nullable=True)

    # —— 遮挡代理：与模型外形吻合的隐形几何，只用于 CPU 射线判定 ——
    # 每项：{kind: box|plane|cyl, center:{u,v,w}, size:{u,v,w}, rotX?, rotY?, note?}
    # 用包围盒比例（0–1）表达，模型重训练/换尺度不用重标。
    occluders = Column(JSON, nullable=True)

    data = Column(JSON, nullable=True)  # 权威载荷：未来加地面高度/眼高/取景参数都零迁移

    version = Column(Integer, default=1, nullable=False)  # 编辑乐观锁
    created_by = Column(String(36), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_spatial_profile_active", "model_id", "deleted_at"),
    )

    def to_payload(self) -> dict:
        payload = dict(self.data or {}) if isinstance(self.data, dict) else {}
        payload.update({
            "modelId": self.model_id,
            "realHeightMeters": self.real_height_meters,
            "rotation": list(self.rotation) if isinstance(self.rotation, list) else None,
            "occluders": list(self.occluders or []),
            "version": self.version,
        })
        return payload

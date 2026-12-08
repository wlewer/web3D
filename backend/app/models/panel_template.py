"""
面板模板模型（panel_templates）

★ 为什么单独一张表：面板（2D 规范面板 / 3D 世界坐标展签）的"布局"必须能在后台被运营改，
  而卡片内容（标题、讲解稿、触发半径）属于标注，存在 model_annotations.data 里。
  两者分开后：改模板不用重标模型，重标模型不会丢模板。

★ 沿用 model_annotations 的「结构化键列 + data JSON 双轨」设计：
  键列（template_id/kind/skin/blocks/tenant_id/is_public/sort_order/version/deleted_at）
  用于索引、租户隔离、可见性、排序、乐观锁、软删；
  data(JSON) 存前端模板对象的完整载荷（未来给区块加 size/align/props 都零迁移）。
"""
from sqlalchemy import (
    Column, String, Integer, JSON, Boolean, DateTime, Index,
)
from sqlalchemy.sql import func

from app.database import Base


class PanelTemplate(Base):
    """面板模板表（2d / 3d / both 三种适用面）"""
    __tablename__ = "panel_templates"

    id = Column(Integer, primary_key=True, autoincrement=True)
    # 业务主键，前端按它引用（如 'doc' / 'hero' / 自定义 uuid）
    template_id = Column(String(64), nullable=False, unique=True, index=True)
    tenant_id = Column(String(36), nullable=True, index=True)  # None = 平台级

    name = Column(String(64), nullable=False)
    # 适用面：2d=平面规范面板，3d=世界坐标展签，both=同一份模板驱动两种渲染
    kind = Column(String(8), default="both", nullable=False)
    skin = Column(String(16), default="glass", nullable=False)
    # 有序区块键数组，顺序即布局顺序
    blocks = Column(JSON, nullable=False)
    data = Column(JSON, nullable=True)  # 权威载荷：区块属性、默认尺寸、贴墙参数等

    is_public = Column(Boolean, default=True, nullable=False)   # 跨租户可见
    is_builtin = Column(Boolean, default=False, nullable=False)  # 内置模板（seed 幂等维护）
    sort_order = Column(Integer, default=0, nullable=False)
    version = Column(Integer, default=1, nullable=False)         # 编辑乐观锁
    created_by = Column(String(36), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_panel_template_active", "deleted_at", "sort_order"),
    )

    def to_payload(self) -> dict:
        payload = dict(self.data or {}) if isinstance(self.data, dict) else {}
        payload.update({
            "id": self.template_id,
            "name": self.name,
            "kind": self.kind,
            "skin": self.skin,
            "blocks": list(self.blocks or []),
            "isPublic": bool(self.is_public),
            "isBuiltin": bool(self.is_builtin),
            "sortOrder": self.sort_order,
            "version": self.version,
        })
        # ★ 读写口径必须对称：_apply() 收的是嵌套 body.data（后台 PUT 就这么发），
        #   而返回只把 data 摊平到顶层 → 所有按 t.data 读的消费者
        #   （后台「面板管理」列表、编辑器 mergeServerTemplates 取 t.data?.size）
        #   永远读到空，运营在后台改的展板形状于是从来没生效过。
        #   顶层摊平仍保留，避免有代码在读 payload["size"] 时被这次修复打断。
        payload["data"] = dict(self.data or {}) if isinstance(self.data, dict) else {}
        return payload

"""
展厅场景编排模型（scenes / scene_instances / scene_annotations）
===============================================================

★ 设计依据：docs/02-设计文档/3DGS空间展厅-场景编排与标注编辑器规格-v1.0.md
  §5 SceneManifest v3（3D 锚定版）
  §6.1 三层坐标链：场景世界坐标 → 实例局部坐标 → 模型局部坐标
  §9  决策 D2（关系表） / D3（独立 scene_annotations 表）

★ 双轨范式（沿用 model_annotations 的成熟做法，2026-09-11）：
  结构化键列承担「索引 / 排序 / 过滤 / 统计 / 乐观锁 / 租户 / 软删」，
  同行的 `data` JSON 存前端完整对象作为**权威载荷**。
  → 前端后续给 SceneInstance / SceneInfo 加字段，后端零迁移。

★ 坐标铁律：所有锚点（hotspot.anchor / note.anchor）存**实例局部坐标**（米）。
  摆放矩阵一变，热点自动跟随，无需重标。这是「一条数据同时服务中栏空间视图
  与右栏独立模型视图」的根本原因，任何 2D 百分比坐标都会在前台相机运动后漂移。

★ 引用策略：对 models_3d 一律**软引用**（只存 id 字符串，不加 ForeignKey）。
  理由：模型删除是业务动作，不应级联炸掉已发布的展厅编排；且 SQLite 外键默认
  不开启、PG 会强制校验，加 FK 会造成双库行为分裂。
"""
from sqlalchemy import (
    Column, String, Integer, Float, DateTime, JSON, ForeignKey, Index,
)
from sqlalchemy.sql import func
import uuid

from app.database import Base


class Scene(Base):
    """展厅场景主表（一个房间底模 + N 个商品实例 = 一份可发布清单）"""
    __tablename__ = "scenes"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String(128), nullable=False, default="未命名展厅")
    # 前台友好标识（可选，用于 /showroom/{slug} 路由；为空则走 id）
    slug = Column(String(128), nullable=True, index=True)
    # draft 草稿 / published 已发布 / archived 归档
    status = Column(String(16), default="draft", nullable=False, index=True)

    tenant_id = Column(String(36), nullable=True, index=True)  # 多租户隔离
    created_by = Column(String(36), nullable=True, index=True)

    # —— 房间底模（场景级，全局唯一）——
    room_model_id = Column(String(36), nullable=True, index=True)  # 软引用 models_3d.id
    room = Column(JSON, nullable=True)  # RoomRef 完整对象：{model, transform, defaultCamera}

    # —— 巡航（中场漫游）配置 {enabled, intervalMs} ——
    cruise = Column(JSON, nullable=True)
    cover_url = Column(String(512), nullable=True)  # 场景封面（列表卡片）

    # —— 数据面板（ScenePanel[]：3D 空间锚定的活数据看板）——
    #   ★ 权威载荷；只存「绑定引用」（datasourceId/fields/...），绝不存帧数据 ——
    #   发布快照一旦背数据必然过期 + 体积爆炸（posterImage base64 是前车之鉴）。
    #   前台按面板 id 走匿名白名单代理端点取活帧（scenes.py /public/{id}/panel-frame）。
    panels = Column(JSON, nullable=True)

    # —— 发布快照（前台只读消费的冻结清单，与草稿解耦）——
    published_manifest = Column(JSON, nullable=True)
    published_at = Column(DateTime(timezone=True), nullable=True)
    # 匿名取帧令牌（数据源处理设计 v1.0 §5.1）：发布时生成，发布者随展厅链接分发；
    # NULL = 不校验（历史场景灰度兼容），一旦设置 panel-frame 必须携带匹配 token
    publish_token = Column(String(64), nullable=True)

    # —— 乐观锁：整集保存计数（前端带回 version，冲突返回 409）——
    version = Column(Integer, default=1, nullable=False)
    # —— 预留扩展（编辑器 UI 偏好、视图状态等，不参与业务校验）——
    data = Column(JSON, nullable=True)

    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)  # 软删
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_scene_owner_active", "created_by", "deleted_at"),
        Index("ix_scene_status_active", "status", "deleted_at"),
    )


class SceneInstance(Base):
    """场景内的商品实例（一次摆放 = 一行；sort_order 决定左栏序号 01…N）"""
    __tablename__ = "scene_instances"

    id = Column(Integer, primary_key=True, autoincrement=True)
    # 业务主键（前端生成，场景内唯一），软删/重建时据此匹配，避免重复行
    instance_id = Column(String(64), nullable=False, index=True)
    scene_id = Column(
        String(36), ForeignKey("scenes.id", ondelete="CASCADE"),
        nullable=False, index=True,
    )

    model_id = Column(String(36), nullable=True, index=True)  # 软引用 models_3d.id
    alias = Column(String(128), nullable=True)   # 场景内别名（左栏标题）
    category = Column(String(64), nullable=True, index=True)  # 顶栏筛选胶囊
    sort_order = Column(Integer, default=0, nullable=False)   # 左栏顺序 → 编号 01…N

    # —— 变换键列（便于空间统计/排序；权威仍在 data.transform）——
    pos_x = Column(Float, default=0.0)
    pos_y = Column(Float, default=0.0)
    pos_z = Column(Float, default=0.0)
    rotation_y = Column(Float, default=0.0)   # 欧拉旋转 Y 分量（度）；完整旋转存 data.transform.rotation
    scale = Column(Float, default=1.0)

    # —— 尺度校准（实高反推，规格 §6.2）——
    real_height_mm = Column(Float, nullable=True)   # 运营录入的实体真实高度
    model_height_m = Column(Float, nullable=True)   # 渲染器回填的模型原始高度（米）

    # —— 权威载荷：前端 SceneInstance 完整对象（model 快照 / transform / fit / info）——
    data = Column(JSON, nullable=False)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_scene_instance_order", "scene_id", "sort_order"),
    )


class SceneAnnotation(Base):
    """场景标注（kind 区分：hotspot 编号热点 / note 子标注）

    与 model_annotations 的区别：本表锚点挂**实例**（instance_id），
    随实例摆放矩阵变换；model_annotations 锚点挂模型本体，两者互不替代。
    """
    __tablename__ = "scene_annotations"

    id = Column(Integer, primary_key=True, autoincrement=True)
    # 业务主键（前端生成）；kind=hotspot 时每实例至多一条
    annotation_id = Column(String(64), nullable=False, index=True)
    scene_id = Column(
        String(36), ForeignKey("scenes.id", ondelete="CASCADE"),
        nullable=False, index=True,
    )
    instance_id = Column(String(64), nullable=True, index=True)  # 归属实例
    model_id = Column(String(36), nullable=True, index=True)     # 软引用（便于跨场景统计）

    kind = Column(String(16), default="hotspot", nullable=False, index=True)
    seq = Column(Integer, default=0, nullable=False)      # 编号（hotspot 用）
    title = Column(String(128), nullable=True)            # 名称（note 用，如「整体比例」）

    # —— 3D 锚点（实例局部坐标，米）——
    anchor_x = Column(Float, nullable=False, default=0.0)
    anchor_y = Column(Float, nullable=False, default=0.0)
    anchor_z = Column(Float, nullable=False, default=0.0)
    offset_along = Column(Float, nullable=True)  # 沿法线外移，防陷面

    data = Column(JSON, nullable=True)  # 预留扩展（图标、样式、富文本等）

    deleted_at = Column(DateTime(timezone=True), nullable=True, index=True)  # 软删
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_scene_annotation_scene_kind", "scene_id", "kind", "deleted_at"),
    )

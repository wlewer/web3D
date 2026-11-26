"""数字舞台任务队列（P2 视频驱动角色）。

状态机：queued → running → succeeded / failed；queued/running 可取消。
GPU 训练由外部 Worker 消费本表，本仓库不内置大模型推理。
"""
from sqlalchemy import Column, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.sql import func

from app.database import Base


class StageJob(Base):
    __tablename__ = "stage_jobs"

    id = Column(String(36), primary_key=True, comment="任务 UUID")
    user_id = Column(String(36), ForeignKey("users.id"), nullable=False, index=True)
    kind = Column(String(24), nullable=False, default="avatar", comment="avatar 视频角色")
    status = Column(
        String(16), nullable=False, default="queued", index=True,
        comment="queued/running/succeeded/failed/cancelled",
    )
    progress = Column(Integer, nullable=False, default=0, comment="0-100")
    stage = Column(String(32), nullable=True, comment="upload/mask/fit/train/export")
    input_url = Column(String(1024), nullable=True)
    output_url = Column(String(1024), nullable=True)
    error_code = Column(String(64), nullable=True, comment="稳定失败码，供前端与告警聚合")
    message = Column(Text, nullable=True)
    params_json = Column(Text, nullable=True, comment="任务参数 JSON（分辨率/时长/引擎…）")
    result_json = Column(Text, nullable=True, comment="产物元数据 JSON（等级/帧数/包路径…）")
    started_at = Column(DateTime(timezone=True), nullable=True)
    finished_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        Index("ix_stage_jobs_user_status", "user_id", "status"),
    )

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "user_id": self.user_id,
            "kind": self.kind,
            "status": self.status,
            "progress": self.progress,
            "stage": self.stage,
            "input_url": self.input_url,
            "output_url": self.output_url,
            "error_code": self.error_code,
            "message": self.message,
            "params_json": self.params_json,
            "result_json": self.result_json,
            "started_at": self.started_at.isoformat() if self.started_at else None,
            "finished_at": self.finished_at.isoformat() if self.finished_at else None,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }

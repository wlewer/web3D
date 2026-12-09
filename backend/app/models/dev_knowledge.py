"""开发经验与规范闭环的持久化模型。"""
from __future__ import annotations

import uuid

from sqlalchemy import (
    Boolean, Column, DateTime, Date, ForeignKey, Integer, JSON, String, Text,
    UniqueConstraint, Table, func, text,
)
from sqlalchemy.orm import relationship

from app.database import Base


class DevProject(Base):
    __tablename__ = "dev_projects"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    key = Column(String(80), nullable=False, unique=True, index=True)
    name = Column(String(160), nullable=False)
    description = Column(Text, nullable=False, default="")
    stages_json = Column(Text, nullable=True)
    status = Column(String(20), nullable=False, default="active", index=True)
    created_by = Column(String(100), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    tags = relationship("DevTag", back_populates="project", cascade="all, delete-orphan")
    items = relationship("DevItem", back_populates="project", cascade="all, delete-orphan")


class DevTag(Base):
    __tablename__ = "dev_tags"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_dev_tags_project_name"),)

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    project_id = Column(String(36), ForeignKey("dev_projects.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(60), nullable=False)
    color = Column(String(20), nullable=False, default="blue")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    project = relationship("DevProject", back_populates="tags")
    items = relationship("DevItem", secondary="dev_item_tags", back_populates="tags")


class DevItem(Base):
    __tablename__ = "dev_items"

    id = Column(String(36), nullable=False, unique=True, default=lambda: str(uuid.uuid4()))
    number = Column(Integer, primary_key=True, autoincrement=True, nullable=False)
    project_id = Column(String(36), ForeignKey("dev_projects.id", ondelete="CASCADE"), nullable=False, index=True)
    feature_key = Column(String(80), nullable=True, unique=True, index=True)
    title = Column(String(200), nullable=False)
    summary = Column(Text, nullable=False, default="")
    kind = Column(String(30), nullable=False, default="postmortem", index=True)
    priority = Column(String(5), nullable=False, default="P1", index=True)
    stage = Column(String(20), nullable=False, default="scope", index=True)
    owner = Column(String(100), nullable=False, default="")
    due_date = Column(Date, nullable=True)
    context = Column(Text, nullable=False, default="")
    acceptance_criteria = Column(Text, nullable=False, default="")
    failure_facts = Column(Text, nullable=False, default="")
    root_cause = Column(Text, nullable=False, default="")
    decision = Column(Text, nullable=False, default="")
    consequences = Column(Text, nullable=False, default="")
    verification_plan = Column(Text, nullable=False, default="")
    prevention_rule = Column(Text, nullable=False, default="")
    prevention_check = Column(Text, nullable=False, default="")
    reuse_count = Column(Integer, nullable=False, default=0)
    version = Column(Integer, nullable=False, default=1)
    created_by = Column(String(100), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    project = relationship("DevProject", back_populates="items")
    tags = relationship("DevTag", secondary="dev_item_tags", back_populates="items")
    attempts = relationship("DevAttempt", back_populates="item", cascade="all, delete-orphan", order_by="DevAttempt.sequence")
    evidence = relationship("DevEvidence", back_populates="item", cascade="all, delete-orphan", order_by="DevEvidence.created_at")
    relations = relationship("DevRelation", foreign_keys="DevRelation.item_id", back_populates="item", cascade="all, delete-orphan", order_by="DevRelation.created_at")
    comments = relationship("DevComment", back_populates="item", cascade="all, delete-orphan", order_by="DevComment.created_at")
    activities = relationship("DevActivity", back_populates="item", cascade="all, delete-orphan", order_by="DevActivity.created_at")

    @property
    def public_id(self) -> str:
        return f"KB-{self.number:04d}" if self.number is not None else "KB-PENDING"


class DevAttempt(Base):
    __tablename__ = "dev_attempts"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    item_id = Column(String(36), ForeignKey("dev_items.id", ondelete="CASCADE"), nullable=False, index=True)
    sequence = Column(Integer, nullable=False, default=1)
    approach = Column(Text, nullable=False)
    outcome = Column(String(20), nullable=False, default="failed")
    observation = Column(Text, nullable=False, default="")
    evidence_uri = Column(String(1000), nullable=False, default="")
    created_by = Column(String(100), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    item = relationship("DevItem", back_populates="attempts")


class DevEvidence(Base):
    __tablename__ = "dev_evidence"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    item_id = Column(String(36), ForeignKey("dev_items.id", ondelete="CASCADE"), nullable=False, index=True)
    title = Column(String(200), nullable=False)
    kind = Column(String(30), nullable=False, default="test")
    location = Column(String(1000), nullable=False, default="")
    summary = Column(Text, nullable=False, default="")
    result = Column(String(20), nullable=False, default="inconclusive", index=True)
    created_by = Column(String(100), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    item = relationship("DevItem", back_populates="evidence")


class DevRelation(Base):
    __tablename__ = "dev_relations"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    item_id = Column(String(36), ForeignKey("dev_items.id", ondelete="CASCADE"), nullable=False, index=True)
    target_item_id = Column(String(36), ForeignKey("dev_items.id", ondelete="CASCADE"), nullable=True, index=True)
    relation_type = Column(String(30), nullable=False, default="relates_to")
    target_type = Column(String(30), nullable=False, default="external")
    title = Column(String(200), nullable=False)
    url = Column(String(1000), nullable=False, default="")
    metadata_json = Column("metadata", JSON, nullable=False, default=dict)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    item = relationship("DevItem", foreign_keys=[item_id], back_populates="relations")
    target_item = relationship("DevItem", foreign_keys=[target_item_id])


class DevComment(Base):
    __tablename__ = "dev_comments"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    item_id = Column(String(36), ForeignKey("dev_items.id", ondelete="CASCADE"), nullable=False, index=True)
    content = Column(Text, nullable=False)
    created_by = Column(String(100), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    item = relationship("DevItem", back_populates="comments")


class DevActivity(Base):
    __tablename__ = "dev_activities"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    item_id = Column(String(36), ForeignKey("dev_items.id", ondelete="CASCADE"), nullable=False, index=True)
    event_type = Column(String(40), nullable=False)
    from_stage = Column(String(20), nullable=True)
    to_stage = Column(String(20), nullable=True)
    detail = Column(JSON, nullable=False, default=dict)
    actor = Column(String(100), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)

    item = relationship("DevItem", back_populates="activities")


class DevModelRun(Base):
    """A durable, model-centered training record.

    ``snapshot_json`` is synchronized from artifacts and is immutable from the
    UI. Notes and verdicts are editable so future agents can trace why a model
    changed without losing what was actually measured.
    """

    __tablename__ = "dev_model_runs"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    uid = Column(String(120), nullable=False, unique=True, index=True)
    family_key = Column(String(120), nullable=False, default="", index=True)
    version_label = Column(String(80), nullable=False, default="")
    capture_session_id = Column(String(36), nullable=True, index=True)
    import_uid = Column(String(40), nullable=True, index=True)
    parent_run_uid = Column(String(120), nullable=True, index=True)
    engine = Column(String(30), nullable=False, default="opensplat", index=True)
    task_type = Column(String(20), nullable=False, default="train", index=True)
    status = Column(String(20), nullable=False, default="unknown", index=True)
    source_method = Column(String(30), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), nullable=True, index=True)
    finished_at = Column(DateTime(timezone=True), nullable=True)
    duration_sec = Column(Integer, nullable=True)
    gaussians = Column(Integer, nullable=True)
    config_hash = Column(String(64), nullable=False, default="", server_default=text("''"))
    artifact_sha256 = Column(String(64), nullable=False, default="", server_default=text("''"))
    model_sha256 = Column(String(64), nullable=False, default="", server_default=text("''"))
    gate_status = Column(String(20), nullable=False, default="not_evaluated", server_default=text("'not_evaluated'"), index=True)
    gate_json = Column(JSON, nullable=False, default=dict, server_default=text("'{}'"))
    promotion_stage = Column(String(20), nullable=False, default="experimental", server_default=text("'experimental'"), index=True)
    is_baseline = Column(Boolean, nullable=True, default=False)
    promoted_by = Column(String(100), nullable=False, default="", server_default=text("''"))
    promoted_at = Column(DateTime(timezone=True), nullable=True)
    model_id = Column(String(36), nullable=True, index=True)
    snapshot_json = Column(JSON, nullable=False, default=dict)
    memory = Column(Text, nullable=False, default="")
    defects = Column(Text, nullable=False, default="")
    correction = Column(Text, nullable=False, default="")
    next_step = Column(Text, nullable=False, default="")
    verdict = Column(String(20), nullable=False, default="unrated", index=True)
    evidence_uri = Column(String(1000), nullable=False, default="")
    version = Column(Integer, nullable=False, default=1)
    created_by = Column(String(100), nullable=False, default="")
    updated_by = Column(String(100), nullable=False, default="")
    recorded_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


dev_item_tags = Table(
    "dev_item_tags",
    Base.metadata,
    Column("item_id", String(36), ForeignKey("dev_items.id", ondelete="CASCADE"), primary_key=True),
    Column("tag_id", String(36), ForeignKey("dev_tags.id", ondelete="CASCADE"), primary_key=True),
)

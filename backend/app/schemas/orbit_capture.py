"""
3D/4D 录制棚持久化 Schema（orbit_capture_profiles / orbit_capture_user_state）
================================================================================
请求/响应均 snake_case；前端 axios 会同步生成 camelCase。
所有 JSON 字段做体积上限，防止超大快照/海报拖垮数据库。
"""
from __future__ import annotations

import json
from typing import Any, Optional

from pydantic import BaseModel, Field, validator

MAX_SNAPSHOT_CHARS = 512_000
MAX_SUMMARY_CHARS = 64_000
MAX_STATE_CHARS = 768_000
MAX_LOCKS_CHARS = 128_000
MAX_POSTER_CHARS = 500_000
MAX_GALLERY_ITEMS = 8
MAX_GALLERY_ITEM_CHARS = 300_000
MAX_RUNS = 64


def _json_chars(v: Any) -> int:
    try:
        return len(json.dumps(v, ensure_ascii=False))
    except Exception:
        return 10**9


class OrbitProfileSave(BaseModel):
    """档案 upsert 载荷（按 created_by + model_key）"""

    model_key: str = Field(min_length=1, max_length=512)
    model_name: Optional[str] = Field(default=None, max_length=255)
    kind: Optional[str] = Field(default=None, max_length=16)
    hint: Optional[str] = Field(default=None, max_length=255)
    url: Optional[str] = None
    snapshot: dict[str, Any] = Field(default_factory=dict)
    snapshot_v: int = Field(default=1, ge=1, le=100)
    summary: dict[str, Any] = Field(default_factory=dict)
    runs: list[dict[str, Any]] = Field(default_factory=list, max_length=MAX_RUNS)
    frames: int = Field(default=0, ge=0, le=10_000_000)
    pass_rate: float = Field(default=0, ge=0, le=1)
    poster_data: Optional[str] = None
    gallery_data: Optional[list[str]] = None
    starred: Optional[bool] = None
    version: Optional[int] = Field(default=None, ge=1)

    @validator("snapshot")
    def _snapshot_size(cls, v):
        if _json_chars(v) > MAX_SNAPSHOT_CHARS:
            raise ValueError(f"snapshot 过大（上限 {MAX_SNAPSHOT_CHARS} 字符）")
        return v

    @validator("summary")
    def _summary_size(cls, v):
        if _json_chars(v) > MAX_SUMMARY_CHARS:
            raise ValueError(f"summary 过大（上限 {MAX_SUMMARY_CHARS} 字符）")
        return v

    @validator("poster_data")
    def _poster_size(cls, v):
        if v is not None and len(v) > MAX_POSTER_CHARS:
            raise ValueError(f"poster_data 过大（上限 {MAX_POSTER_CHARS} 字符）")
        return v

    @validator("gallery_data")
    def _gallery_size(cls, v):
        if v is None:
            return v
        if len(v) > MAX_GALLERY_ITEMS:
            raise ValueError(f"gallery_data 最多 {MAX_GALLERY_ITEMS} 张")
        if any(len(x) > MAX_GALLERY_ITEM_CHARS for x in v):
            raise ValueError(f"gallery_data 单张上限 {MAX_GALLERY_ITEM_CHARS} 字符")
        return v


class OrbitProfileOut(BaseModel):
    id: str
    model_key: str
    model_name: Optional[str] = None
    kind: Optional[str] = None
    hint: Optional[str] = None
    url: Optional[str] = None
    snapshot: dict[str, Any] = Field(default_factory=dict)
    snapshot_v: int = 1
    summary: dict[str, Any] = Field(default_factory=dict)
    runs: list[dict[str, Any]] = Field(default_factory=list)
    frames: int = 0
    pass_rate: float = 0
    poster_data: Optional[str] = None
    gallery_data: Optional[list[str]] = None
    starred: bool = False
    starred_at: Optional[str] = None
    version: int = 1
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class OrbitTombstoneOut(BaseModel):
    model_key: str
    deleted_at: Optional[str] = None


class OrbitStateSave(BaseModel):
    """用户级会话 + 锁（每用户一条）"""

    session: dict[str, Any] = Field(default_factory=dict)
    locks: dict[str, Any] = Field(default_factory=dict)
    client_saved_at: Optional[int] = Field(default=None, ge=0)
    version: Optional[int] = Field(default=None, ge=1)

    @validator("session")
    def _session_size(cls, v):
        if _json_chars(v) > MAX_STATE_CHARS:
            raise ValueError(f"session 过大（上限 {MAX_STATE_CHARS} 字符）")
        return v

    @validator("locks")
    def _locks_size(cls, v):
        if _json_chars(v) > MAX_LOCKS_CHARS:
            raise ValueError(f"locks 过大（上限 {MAX_LOCKS_CHARS} 字符）")
        return v


class OrbitStateOut(BaseModel):
    session: dict[str, Any] = Field(default_factory=dict)
    locks: dict[str, Any] = Field(default_factory=dict)
    client_saved_at: Optional[int] = None
    version: int = 1
    updated_at: Optional[str] = None


class OrbitStarIn(BaseModel):
    starred: bool

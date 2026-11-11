# -*- coding: utf-8 -*-
"""模板库 · 成套模板包 CRUD（海报 / 视频 / 展签 / 大屏）

为什么是 JSON 文件而不是新表
--------------------------
1. 模板包是**内容资产目录**，不是业务实体：没有并发写、没有按租户隔离的需求，
   一次写入一个 JSON 文件即可，省掉一次迁移与一套事务。
2. 项目纪律「零新业务表」优先；后续若要做版本/审核/权限，再迁移成表，接口形状不变。
3. 文件可随仓库版本化（便于回滚与 code review），路径：`backend/data/template-packs.json`。
   ★ 不放 static：避免被当作公开静态资源直接读走（写入用接口鉴权）。

数据结构（一条 pack）
------------------
{
  "id": "pack-xxxxxxxx",
  "kind": "poster" | "video" | "sign" | "screen",
  "name": "产品主视觉",
  "desc": "竖版主视觉 + 标题条",
  "assetUrl": "https://.../a.jpg",        # 海报=图片，视频=mp4/HLS，展签=可空（纯文字），大屏=index.html
  "thumbUrl": "https://.../thumb.jpg",    # 列表缩略图，可空（空则用 assetUrl）
  "size": {"w": 2.0, "h": 2.8},           # 米（落位默认尺寸）
  "text": "",                             # 展签正文母版
  "audioMode": "near",                    # 视频声音策略（near/muted/always）
  "enabled": true,
  "sort": 100,
  "updatedAt": "2026-11-08T12:00:00"
}

编辑器（3D空间编辑 → 组件库）与后台（模板库页签）读同一份数据：
  GET /api/v1/template-packs?kind=poster[&enabledOnly=true]
"""
from __future__ import annotations

import asyncio
import json
import os
import tempfile
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator

from app.dependencies import get_current_user  # noqa: E402
from app.models.user import User  # noqa: E402

# 读接口开放（编辑器/展厅都要用）；**写接口一律要求登录**，避免匿名改模板库
router = APIRouter(prefix="/template-packs", tags=["模板库·成套模板包"])

# backend/data/template-packs.json（目录不存在则创建）
# __file__ = backend/app/api/v1/template_packs.py → 上溯 4 层 = backend/
_BACKEND_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
_DATA_DIR = os.path.join(_BACKEND_ROOT, "data")
_DATA_FILE = os.path.join(_DATA_DIR, "template-packs.json")

# 同一进程内串行化读写，避免并发请求互相覆盖（uvicorn 单进程多协程）
_lock = asyncio.Lock()

# ★ 2026-11-10（用户："模型库里面缺少标签卡页签，编辑器里有，必须打通"）：
#   新增 card（屏幕空间标签卡）。编辑器组件库的 6 个内置标签卡会在首次读取时种进本文件，
#   后台「模板库 → 标签卡」即可增删改，编辑器读同一份清单（enabledOnly=true）。
PACK_KINDS = ("poster", "video", "sign", "screen", "card")

PackKind = Literal["poster", "video", "sign", "screen", "card"]


# --------------------------------------------------------------------------- #
# 模型
# --------------------------------------------------------------------------- #
class PackSize(BaseModel):
    w: float = Field(gt=0.01, le=200, description="宽（米）")
    h: float = Field(gt=0.01, le=200, description="高（米）")


class TemplatePackIn(BaseModel):
    kind: PackKind
    name: str = Field(min_length=1, max_length=60)
    desc: str = Field(default="", max_length=200)
    assetUrl: str = Field(default="", max_length=1000, description="海报图片/视频直链/大屏 index.html；展签可空")
    thumbUrl: str = Field(default="", max_length=1000)
    size: PackSize = PackSize(w=2.0, h=2.8)
    text: str = Field(default="", max_length=2000, description="展签正文母版")
    audioMode: Literal["near", "muted", "always"] = "near"
    enabled: bool = True
    sort: int = Field(default=100, ge=0, le=9999)
    # ★ 2026-11-09「按行业规范分型」：
    #   四类模板的**内容模型本来就不同**，不能用一套字段硬塞（海报是版式+主视觉，视频是源类型+播放策略，
    #   展签是参数行+牌面样式，大屏是分辨率+承载方式）。variant 定"子类型"，extra 装"该类专属字段"，
    #   自由 JSON ⇒ 新增字段零迁移；前端按 kind 渲染各自的编辑表单与预览。
    variant: str = Field(default="", max_length=32,
                         description="poster: portrait/landscape/square；video: vod/live/local；"
                                     "sign: plate/card/safety；screen: fhd/qhd")
    extra: Dict[str, Any] = Field(default_factory=dict,
                                  description="各类专属扩展（展签 rows[]、视频 loop/muted、海报 cta 等）")

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("名称不能为空")
        return v

    @field_validator("assetUrl", "thumbUrl")
    @classmethod
    def _check_url(cls, v: str) -> str:
        """只允许 http(s) 直链或站内 /app 路径 —— 防止 javascript:/data: 之类被塞进 <img src>。"""
        v = (v or "").strip()
        if not v:
            return ""
        low = v.lower()
        if low.startswith("http://") or low.startswith("https://") or v.startswith("/"):
            return v
        raise ValueError("地址必须是 http(s):// 或 / 开头的站内路径")


class TemplatePack(TemplatePackIn):
    id: str
    updatedAt: str


class PackListResponse(BaseModel):
    data: List[TemplatePack]
    total: int


# --------------------------------------------------------------------------- #
# 存储（原子写）
# --------------------------------------------------------------------------- #
def _now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _seed() -> List[Dict[str, Any]]:
    """首次运行写入一批可用默认包 —— 与编辑器内置兜底一一对应，避免空库。"""
    base = [
        # 海报
        dict(kind="poster", name="产品主视觉", desc="竖版主视觉 + 标题条", assetUrl="", size=dict(w=2.0, h=2.8), sort=10),
        dict(kind="poster", name="工艺流程图", desc="横版流程 5 步", assetUrl="", size=dict(w=3.8, h=2.4), sort=20),
        dict(kind="poster", name="拍照海报位", desc="复用实例 posterImage", assetUrl="", size=dict(w=2.0, h=2.8), sort=30),
        # 视频
        dict(kind="video", name="商品介绍视频", desc="近场自动出声", assetUrl="", size=dict(w=3.2, h=1.8), audioMode="near", sort=10),
        dict(kind="video", name="循环宣传片", desc="静音合规循环", assetUrl="", size=dict(w=4.8, h=2.7), audioMode="muted", sort=20),
        # 展签
        dict(kind="sign", name="设备参数铭牌", desc="标题 + 6 行参数", assetUrl="", size=dict(w=0.6, h=0.36),
             text="设备型号：\n额定功率：\n投运日期：", sort=10),
        dict(kind="sign", name="商品讲解卡", desc="卖点 3 条 + 价格位", assetUrl="", size=dict(w=0.6, h=0.28),
             text="卖点一：\n卖点二：\n售价：", sort=20),
        dict(kind="sign", name="安全告知牌", desc="警示条 + 告知正文", assetUrl="", size=dict(w=0.55, h=0.32),
             text="注意安全\n请勿靠近运行设备", sort=30),
    ]
    out: List[Dict[str, Any]] = []
    for i, b in enumerate(base):
        out.append({
            "id": f"pack-seed{i + 1:02d}",
            "kind": b["kind"],
            "name": b["name"],
            "desc": b.get("desc", ""),
            "assetUrl": b.get("assetUrl", ""),
            "thumbUrl": "",
            "size": b["size"],
            "text": b.get("text", ""),
            "audioMode": b.get("audioMode", "near"),
            "enabled": True,
            "sort": b.get("sort", 100),
            "updatedAt": _now(),
        })
    # 标签卡（2026-11-10 打通）：与编辑器内置 6 卡一致
    return out + _card_seed_rows()



# 各类的默认子类型（老数据缺 variant 时自愈；与前端 VARIANTS 首项一致）
_DEFAULT_VARIANT = {"poster": "portrait", "video": "vod", "sign": "plate", "screen": "fhd", "card": "entity"}


def _fill_defaults(row: Dict[str, Any]) -> Dict[str, Any]:
    """补全分型字段（自愈：老文件/手工改的文件缺 variant/extra 也能用）。"""
    kind = row.get("kind") or ""
    if not row.get("variant"):
        row["variant"] = _DEFAULT_VARIANT.get(kind, "")
    ex = row.get("extra")
    if not isinstance(ex, dict):
        ex = {}
    if kind == "poster":
        ex.setdefault("cta", "查看详情")
    elif kind == "video":
        ex.setdefault("loop", True)
        ex.setdefault("autoplay", True)
    elif kind == "sign":
        ex.setdefault("accent", "gold")
        ex.setdefault("rows", [])
        ex.setdefault("slots", [])
    elif kind == "screen":
        ex.setdefault("mode", "iframe")
    elif kind == "card":
        ex.setdefault("cardKind", row.get("variant") or "entity")
        # 标签卡是屏幕空间浮层（CSS 像素），落位尺寸以 sizePx 为准
        ex.setdefault("sizePx", {"w": 240, "h": 104})
        ex.setdefault("rows", [])
    row["extra"] = ex
    return row


# 标签卡种子（与编辑器 AssetLibrary.CARD_PACKS 一一对应；只在库里没有任何 card 时补一次）
_CARD_SEEDS = [
    dict(name="地块标签卡", desc="编号 · 规格 · 状态", variant="entity", sizePx={"w": 240, "h": 104},
         rows=[{"k": "编号", "v": "9-2 号场"}, {"k": "规格", "v": "8v8 / 9v9"}, {"k": "状态", "v": "开放"}]),
    dict(name="场地区域卡", desc="名称 · 用途 · 时段", variant="entity", sizePx={"w": 240, "h": 104},
         rows=[{"k": "名称", "v": "3 号天然场"}, {"k": "用途", "v": "训练 / 比赛"}, {"k": "时段", "v": "06:00–22:00"}]),
    dict(name="设备状态卡", desc="设备 · 状态 · 负责人", variant="entity", sizePx={"w": 220, "h": 96},
         rows=[{"k": "设备", "v": "3# 泵"}, {"k": "状态", "v": "运行中"}, {"k": "负责人", "v": "李明"}]),
    dict(name="巡检点位卡", desc="点位 · 频次 · 上次", variant="entity", sizePx={"w": 220, "h": 96},
         rows=[{"k": "点位", "v": "A2 配电柜"}, {"k": "频次", "v": "每班 1 次"}, {"k": "上次", "v": "08:20"}]),
    dict(name="展品说明卡", desc="展品 · 年代 · 材质", variant="entity", sizePx={"w": 240, "h": 104},
         rows=[{"k": "展品", "v": "青瓷梅瓶"}, {"k": "年代", "v": "南宋"}, {"k": "材质", "v": "龙泉窑青瓷"}]),
    dict(name="安全提示卡", desc="警示 · 正文可改", variant="alert", sizePx={"w": 240, "h": 96},
         text="请勿靠近运转设备"),
]


def _card_seed_rows() -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for i, c in enumerate(_CARD_SEEDS):
        out.append({
            "id": f"pack-card{i + 1:02d}",
            "kind": "card",
            "name": c["name"],
            "desc": c.get("desc", ""),
            "assetUrl": "",
            "thumbUrl": "",
            # 标签卡落位用 sizePx（米制 size 仅作占位：按 96dpi 粗略折算，便于通用校验通过）
            "size": {"w": round(c["sizePx"]["w"] / 1000, 3), "h": round(c["sizePx"]["h"] / 1000, 3)},
            "text": c.get("text", ""),
            "audioMode": "near",
            "enabled": True,
            "sort": 10 + i * 10,
            "variant": c["variant"],
            "extra": {"cardKind": c["variant"], "sizePx": c["sizePx"], "rows": c.get("rows", [])},
            "updatedAt": _now(),
        })
    return out

def _read_all_sync() -> List[Dict[str, Any]]:
    os.makedirs(_DATA_DIR, exist_ok=True)
    if not os.path.exists(_DATA_FILE):
        data = _seed()
        _write_all_sync(data)
        return data
    with open(_DATA_FILE, "r", encoding="utf-8") as f:
        raw = json.load(f)
    if not isinstance(raw, list):
        raise HTTPException(status_code=500, detail="模板库文件格式损坏（期望数组）")
    rows = [_fill_defaults(r) for r in raw]
    # ★ 标签卡自动补齐：老数据文件里没有 card 时种入 6 个内置卡（只发生一次，写入后即视为用户数据）
    if not any((r.get("kind") == "card") for r in rows):
        rows.extend(_card_seed_rows())
        _write_all_sync(rows)
    return rows


def _write_all_sync(rows: List[Dict[str, Any]]) -> None:
    os.makedirs(_DATA_DIR, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=_DATA_DIR, prefix=".packs-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(rows, f, ensure_ascii=False, indent=2)
        os.replace(tmp, _DATA_FILE)   # 原子替换：读者永远看到完整文件
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


# --------------------------------------------------------------------------- #
# 接口
# --------------------------------------------------------------------------- #
@router.get("", response_model=PackListResponse)
@router.get("/", response_model=PackListResponse, include_in_schema=False)
async def list_packs(
    kind: Optional[PackKind] = Query(None, description="poster | video | sign | screen | card"),
    enabledOnly: bool = Query(False, description="只要启用的（编辑器调用用）"),
):
    async with _lock:
        rows = _read_all_sync()
    if kind:
        rows = [r for r in rows if r.get("kind") == kind]
    if enabledOnly:
        rows = [r for r in rows if r.get("enabled", True)]
    rows.sort(key=lambda r: (r.get("sort", 100), r.get("name", "")))
    return {"data": rows, "total": len(rows)}


@router.post("", response_model=TemplatePack, status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=TemplatePack, status_code=status.HTTP_201_CREATED, include_in_schema=False)
async def create_pack(body: TemplatePackIn, current_user: User = Depends(get_current_user)):
    async with _lock:
        rows = _read_all_sync()
        row = body.model_dump()
        row["id"] = f"pack-{uuid.uuid4().hex[:8]}"
        row["updatedAt"] = _now()
        rows.append(row)
        _write_all_sync(rows)
    return row


@router.put("/{pack_id}", response_model=TemplatePack)
async def update_pack(pack_id: str, body: TemplatePackIn, current_user: User = Depends(get_current_user)):
    async with _lock:
        rows = _read_all_sync()
        idx = next((i for i, r in enumerate(rows) if r.get("id") == pack_id), -1)
        if idx < 0:
            raise HTTPException(status_code=404, detail=f"模板包不存在：{pack_id}")
        row = body.model_dump()
        row["id"] = pack_id
        row["updatedAt"] = _now()
        rows[idx] = row
        _write_all_sync(rows)
    return row


@router.delete("/{pack_id}")
async def delete_pack(pack_id: str, current_user: User = Depends(get_current_user)):
    async with _lock:
        rows = _read_all_sync()
        left = [r for r in rows if r.get("id") != pack_id]
        if len(left) == len(rows):
            raise HTTPException(status_code=404, detail=f"模板包不存在：{pack_id}")
        _write_all_sync(left)
    return {"ok": True, "deleted": pack_id}


@router.post("/{pack_id}/toggle", response_model=TemplatePack)
async def toggle_pack(pack_id: str, enabled: bool = Query(..., description="true=启用 / false=停用"),
                      current_user: User = Depends(get_current_user)):
    """启用/停用（编辑器只拉启用的包）。"""
    async with _lock:
        rows = _read_all_sync()
        hit = next((r for r in rows if r.get("id") == pack_id), None)
        if hit is None:
            raise HTTPException(status_code=404, detail=f"模板包不存在：{pack_id}")
        hit["enabled"] = enabled
        hit["updatedAt"] = _now()
        _write_all_sync(rows)
    return hit

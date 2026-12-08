"""
SuperSplat 模型下载任务模型
"""
from sqlalchemy import Column, String, DateTime, Integer, Float, JSON, Text
from sqlalchemy.sql import func
import uuid

from app.database import Base


class SuperSplatTask(Base):
    """
    SuperSplat 模型下载/转换任务表
    """
    __tablename__ = "supersplat_tasks"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    model_id = Column(String(64), nullable=False, index=True, comment="SuperSplat 模型ID")
    version = Column(Integer, default=1, comment="模型版本号")
    title = Column(String(256), nullable=True, comment="模型标题(用户自定义)")
    remark = Column(String(512), nullable=True, comment="备注")
    status = Column(
        String(20),
        nullable=False,
        default="pending",
        comment="任务状态: pending/downloading/converting/completed/failed",
    )
    progress = Column(Integer, default=0, comment="进度 0-100")
    message = Column(String(512), nullable=True, comment="状态描述")
    gaussian_count = Column(Integer, nullable=True, comment="高斯点数")
    compressed_size = Column(Float, nullable=True, comment="压缩包大小(MB)")
    ply_size = Column(Float, nullable=True, comment="PLY文件大小(MB)")
    meta_json = Column(JSON, nullable=True, comment="模型 meta.json 信息")
    file_list = Column(JSON, nullable=True, comment="已下载文件列表")
    output_dir = Column(String(512), nullable=True, comment="输出目录路径")
    ply_path = Column(String(512), nullable=True, comment="PLY文件路径")
    error_detail = Column(Text, nullable=True, comment="错误详情")
    cdn_used = Column(String(256), nullable=True, comment="实际使用的CDN地址")
    downloaded_files = Column(Integer, nullable=True, comment="成功下载的分片数")
    imported = Column(Integer, default=0, comment="是否已导入模型管理: 0=否, 1=是")
    imported_model_id = Column(String(36), nullable=True, comment="导入后在 Model3D 表中的记录ID")
    # ★ 来源平台（2026-10-12 多平台下载）：supersplat=原 SuperSplat CDN；explorerglobal=知天下。
    #   sync_schema 启动时自动补列；存量行 server_default='supersplat' 保持原行为。
    platform = Column(
        String(20),
        nullable=False,
        default="supersplat",
        server_default="supersplat",
        comment="来源平台: supersplat / explorerglobal",
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    def to_dict(self):
        # ★ 格式类型：meta_json 含 filenames 键 ⇒ LOD 八叉树格式（预览端据此前缀 lod-meta.json，
        #   否则硬拼 meta.json 会对 LOD 模型 404）
        #   ★ 2026-10-23 知天下 .sog 单文件任务：不写 meta_json/file_list（无分片），
        #     旧逻辑判 None ⇒ 前端拼 meta.json 404 ⇒ 预览黑屏。落盘探测 model.sog 存在 ⇒ 'sog'，
        #     前端据此直连 model.sog（引擎 SogBundleParser 原生支持）。
        from pathlib import Path as _Path
        # ★ 2026-11-21：把 SOG meta 版本一并下发。新版 SuperSplat 导出的是 meta version=3，
        #   当前预览引擎（vendor-engine SogParser）只认 ≤2 ⇒ 直接喂 meta.json 会在 iframe 内
        #   抛 "Cannot read properties of undefined (reading '0')" 并退回“打开文件”落地页
        #   （用户观感＝点了路径却出现文件夹）。前端据此提前给出明确提示，不再盲目加载。
        meta_version = None
        try:
            import json as _json
            for _name in ("meta.json", "lod-meta.json"):
                _p = _Path(self.output_dir or "") / _name
                if _p.is_file():
                    with open(_p, "r", encoding="utf-8") as _f:
                        meta_version = (_json.loads(_f.read(400000)) or {}).get("version")
                    break
        except Exception:  # noqa: BLE001 —— 读不到就不判版本，前端按旧行为走
            meta_version = None
        if isinstance(self.meta_json, dict) and "filenames" in self.meta_json:
            format_kind = "lod"
        elif self.meta_json:
            format_kind = "standard"
        elif self.output_dir and (_Path(self.output_dir) / "model.sog").exists():
            format_kind = "sog"
        else:
            format_kind = None
        return {
            "id": self.id,
            "model_id": self.model_id,
            "version": self.version,
            "title": self.title or self.model_id,
            "remark": self.remark,
            "status": self.status,
            "progress": self.progress,
            "message": self.message,
            "format_kind": format_kind,
            "meta_version": meta_version,
            "gaussian_count": self.gaussian_count,
            "compressed_size": self.compressed_size,
            "ply_size": self.ply_size,
            "file_list": self.file_list,
            "ply_path": self.ply_path,
            "error_detail": self.error_detail,
            "output_dir": self.output_dir,
            "downloaded_files": self.downloaded_files,
            "imported": bool(self.imported) if self.imported else False,
            "imported_model_id": self.imported_model_id,
            "cdn_used": self.cdn_used,
            "platform": self.platform or "supersplat",
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }

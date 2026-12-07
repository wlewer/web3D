"""web3D 侧宿主适配 —— 全仓**唯一**认识 web4d_plugin 的地方。

设计要点（对应 docs/4D接入3D最终方案-v1.0.md §4.4）：
  1. 只依赖两样：`web4d_plugin.register()` 与 `HostContext` 契约；
  2. 不 import web4d_plugin 的内部模块（store/router 等）—— 4D 内部怎么改都不影响这里；
  3. mount() 自带 try/except，插件任何异常都不许影响 web3D 启动；
  4. 鉴权/配额/审计全部复用 web3D 现有能力，4D 不另造一套。

目录约定（2026-12-07 用户定案：4D 模型素材与 3D 模型统一在仓库根 models/ 下）：
  素材真源       = <repo>/models/4DGS/          （submissions=用户作品 · models=示例库 · state=store）
  对外 URL       = /app/web4d-models/...        （本适配层直挂真源目录，自带 Range 206）
  引擎示例资产   = /app/web4d/models/...        （同样直挂真源，不经 Junction）
  播放器入口     = /app/web4d/                  （引擎包，render_engines 已登记 viewer_path）
  兼容别名       = backend/static/web4d-models  为指向真源的 Junction（仅文件系统层用，HTTP 层不可用：
                   Starlette /app 总挂载的 realpath 目录逃逸防护会把穿过 Junction 的路径判 404）
"""
from __future__ import annotations

import mimetypes
import os
import re
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

from loguru import logger
from starlette.responses import Response
from starlette.staticfiles import StaticFiles

# backend/app/plugins/web4d_adapter.py → parents[2] = backend/，parents[3] = 仓库根
_BACKEND = Path(__file__).resolve().parents[2]
_REPO = _BACKEND.parent
_STATIC = _BACKEND / "static"
# 4D 资产真源（2026-12-07 定案）：仓库根 models/4DGS；不存在时回退旧位置（Junction/旧目录）
_ASSETS_PHYSICAL = _REPO / "models" / "4DGS"
_ASSETS = _ASSETS_PHYSICAL if _ASSETS_PHYSICAL.is_dir() else (_STATIC / "web4d-models")

logger_ = logger


class _Web4DStaticFiles(StaticFiles):
    """4D 静态服务：与 main.py 的 FixedMimeStaticFiles 同款行为（MIME 修正 +
    Accept-Ranges + Range 206 大文件渐进采样）。独立实现的原因：
    FixedMimeStaticFiles 是 main.py 函数内的局部类无法 import；插件规则=只做加法，
    不改 main.py。挂载目录是真源物理路径（非 Junction），无 realpath 逃逸问题。"""

    @staticmethod
    def _guess_mime(fp: str) -> str:
        mt, _ = mimetypes.guess_type(fp)
        return mt or "application/octet-stream"

    @staticmethod
    def _cache_control(fp: str) -> str:
        ext = os.path.splitext(fp)[1].lower()
        if ext in (".ply", ".onnx", ".sog", ".splat", ".spz", ".ksplat", ".bin"):
            return "public, max-age=3600"          # 内容稳定的单文件高斯资产
        return "no-cache, must-revalidate"          # webp/json/html 等可原地覆盖的

    def file_response(self, *args, **kwargs) -> Response:
        resp = super().file_response(*args, **kwargs)
        fp = str(args[0]) if args else str(kwargs.get("full_path") or "")
        resp.headers["content-type"] = self._guess_mime(fp)
        resp.headers["Accept-Ranges"] = "bytes"
        resp.headers["Cache-Control"] = self._cache_control(fp)
        return resp

    async def get_response(self, path: str, scope: Any) -> Response:
        # Range 206：先试自实现，任何异常回退父类全量（与 main.py 同款兜底策略）
        try:
            if scope.get("method") == "GET":
                raw = next(
                    (v.decode("latin1") for k, v in scope.get("headers") or []
                     if k.decode("latin1").lower() == "range"), ""
                )
                m = re.match(r"bytes=(\d*)-(\d*)$", raw.strip())
                full_path = os.path.join(str(self.directory), path)
                if m and os.path.isfile(full_path):
                    size = os.path.getsize(full_path)
                    start = int(m.group(1) or 0)
                    end = min(int(m.group(2)) if m.group(2) else size - 1, size - 1)
                    if 0 <= start <= end < size:
                        import anyio

                        def _slice() -> bytes:
                            with open(full_path, "rb") as f:
                                f.seek(start)
                                return f.read(end - start + 1)

                        body = await anyio.to_thread.run_sync(_slice)
                        resp = Response(body, status_code=206)
                        resp.headers["Accept-Ranges"] = "bytes"
                        resp.headers["Cache-Control"] = self._cache_control(full_path)
                        resp.headers["Content-Range"] = f"bytes {start}-{end}/{size}"
                        resp.headers["Content-Length"] = str(len(body))
                        resp.headers["content-type"] = self._guess_mime(full_path)
                        return resp
        except Exception as e:  # noqa: BLE001 —— Range 分支异常回退全量
            logger_.warning("[web4d][static] Range 分支异常，回退全量: {}", e)
        return await super().get_response(path, scope)


class Web3DHost:
    """把 web3D 的能力适配成 web4d_plugin 的 HostContext。"""

    # ── 纯数据 ──────────────────────────────────────────────
    def mode(self) -> str:
        return "web3d"

    def storage_root(self) -> Path:
        """4D 侧约定：<assets>/state/submissions（index.json 落在这里）。"""
        return _ASSETS / "state" / "submissions"

    def previews_root(self) -> Path:
        return _ASSETS / "previews"

    def settings(self) -> Mapping[str, Any]:
        try:
            from app.config import settings as s
            max_total = int(getattr(s, "WEB4D_MAX_TOTAL", 0) or 0) or 4 * 1024 ** 3
            python_bin = str(getattr(s, "WEB4D_PYTHON", "") or "")
            tools_dir = getattr(s, "WEB4D_TOOLS_DIR", None)
            concurrency = int(getattr(s, "WEB4D_BUILD_CONCURRENCY", 0) or 0) or 2
        except Exception:            # noqa: BLE001 —— 配置缺失也不影响挂载
            max_total, python_bin, tools_dir, concurrency = 4 * 1024 ** 3, "", None, 2
        return {
            "max_total": max_total,
            "python": python_bin,          # 空 = 用当前解释器
            "concurrency": concurrency,
            "tools_dir": tools_dir,
            "asset_root": str(_ASSETS),    # 资产根（models/ 的等价物）
            "public_asset_base": "/app/web4d-models",
            "public_player_base": "/app/web4d",
        }

    def log(self) -> Any:
        return logger_

    # ── FastAPI 依赖：返回**已构造好的 callable** ────────────
    def admin_dependency(self) -> Callable[..., Any]:
        """复用 web3D 的 RBAC：非 admin 直接 403。"""
        from app.dependencies import require_role
        return require_role("admin")

    def principal_dependency(self) -> Callable[..., Any]:
        from app.dependencies import get_current_user
        return get_current_user

    # ── 副作用 ──────────────────────────────────────────────
    def tenant_of(self, principal: Any) -> Optional[str]:
        # web3D 的 User 模型带 tenant_id（多租户），无则 None（平台默认）
        return getattr(principal, "tenant_id", None) if principal is not None else None

    def audit(self, principal: Any, action: str, detail: dict) -> None:
        """落到 web3D 的审计流（loguru）。有 audit_log 表时可换成入库。"""
        try:
            who = getattr(principal, "username", None) or getattr(principal, "id", "-")
            logger_.info("[web4d][audit] who={} action={} detail={}", who, action, detail)
        except Exception:            # noqa: BLE001
            pass

    async def quota_check(self, principal: Any, nbytes: int) -> None:
        """4D 通道的配额。当前用 WEB4D_MAX_TOTAL 单值兜底；接 quota 服务时改这里。"""
        max_total = int(self.settings().get("max_total") or 0)
        if max_total > 0 and nbytes > max_total:
            from fastapi import HTTPException
            raise HTTPException(413, f"4D 上传超出单次上限：{nbytes} > {max_total}")

    # ── 配置（可选能力：给了就能被宿主统一管理）──────────────
    def config_get(self, key: str, default: dict | None = None) -> dict:
        """先读 web3D 的 settings key-value 表；缺失时回退 default。

        4D 的 wall-visibility 这类"运营可调"配置走这里，
        融入后自动出现在 web3D 的设置体系里（而不是散落成 JSON 文件）。
        """
        try:
            # 同步接口无法 await；这里只读一次 SQLite（表 gallery_layout_settings
            # 结构：id/key(unique)/value(JSON)/is_active/updated_at —— 无 created_at）
            import sqlite3
            db_path = _BACKEND / "web3d.db"
            if not db_path.is_file():
                return dict(default or {})
            con = sqlite3.connect(str(db_path), timeout=2.0)
            try:
                row = con.execute(
                    "select value from gallery_layout_settings where key=? and is_active=1",
                    (f"web4d.{key}",),
                ).fetchone()
            finally:
                con.close()
            if row and row[0]:
                import json as _json
                return _json.loads(row[0])
        except Exception:            # noqa: BLE001 —— 读不到就用默认值
            pass
        return dict(default or {})

    def config_set(self, key: str, value: dict) -> None:
        """写回 web3D 的 key/value 表（4D 配置统一在后台管理）。

        注意：gallery_layout_settings.key 有 **unique** 约束，且**没有 created_at 列**
        （只有 id / key / value / is_active / updated_at）→ 必须是 upsert，且只写这些列。
        """
        import json as _json
        import sqlite3
        import time
        import uuid

        db_path = _BACKEND / "web3d.db"
        con = sqlite3.connect(str(db_path), timeout=5.0)
        try:
            now = time.strftime("%Y-%m-%d %H:%M:%S")
            row = con.execute(
                "select id from gallery_layout_settings where key=?", (f"web4d.{key}",)
            ).fetchone()
            if row:
                con.execute(
                    "update gallery_layout_settings set value=?, is_active=1, updated_at=? where key=?",
                    (_json.dumps(value, ensure_ascii=False), now, f"web4d.{key}"),
                )
            else:
                con.execute(
                    "insert into gallery_layout_settings (id, key, value, is_active, updated_at) "
                    "values (?,?,?,1,?)",
                    (str(uuid.uuid4()), f"web4d.{key}",
                     _json.dumps(value, ensure_ascii=False), now),
                )
            con.commit()
        finally:
            con.close()


def mount(app) -> dict:
    """挂载 4D 插件。返回 register() 的状态；失败只记录，绝不抛出。"""
    # ── 静态挂载（先于 main.py 的 /app 总挂载注册 → 前缀优先命中）──
    # 2026-12-07 素材归口后，/app 总挂载（根=backend/static）的 realpath 逃逸防护
    # 会把穿过 Junction 的路径判 404 → 这里直挂真源物理目录，插件纯加法不改 main.py。
    try:
        if _ASSETS.is_dir():
            app.mount("/app/web4d-models", _Web4DStaticFiles(directory=str(_ASSETS)),
                      name="web4d-assets")
            demo = _ASSETS / "models"
            if demo.is_dir():
                # 引擎硬编码 URL 契约是 /models/4DGS/masters|container|sequences/…（assetUrl 不改）；
                # 物理已压平为 models/{masters,…}（无 4DGS 二级目录）→ 用更具体前缀把
                # URL 段 4DGS 映射到 models 根。注册顺序：具体前缀必须先于 /app/web4d/models。
                app.mount("/app/web4d/models/4DGS", _Web4DStaticFiles(directory=str(demo)),
                          name="web4d-demo-4dgs")
                app.mount("/app/web4d/models", _Web4DStaticFiles(directory=str(demo)),
                          name="web4d-demo")
            logger_.info("[web4d] 静态挂载完成 assets={} demo={}", _ASSETS, demo)
    except Exception as e:       # noqa: BLE001 —— 静态挂载失败不影响插件与主站
        logger_.warning("[web4d] 静态挂载失败（忽略）: {}", e)

    try:
        from web4d_plugin import register
    except Exception as e:           # noqa: BLE001 —— 包没装也不该拖垮主站
        logger_.warning("[web4d] web4d_plugin 不可用，跳过挂载: {}", e)
        return {"loaded": False, "error": f"{type(e).__name__}: {e}"}

    try:
        state = register(app, Web3DHost())
        if state.get("loaded"):
            logger_.info("[web4d] 已挂载 mode={} routes={} errors={}",
                         state.get("mode"), state.get("routes"), len(state.get("errors") or []))
        else:
            logger_.warning("[web4d] 挂载未完成: {}", state.get("errors"))
        return state
    except Exception as e:           # noqa: BLE001
        logger_.exception("[web4d] 挂载异常（已忽略，不影响主站）: {}", e)
        return {"loaded": False, "error": f"{type(e).__name__}: {e}"}

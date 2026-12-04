# -*- coding: utf-8 -*-
"""平台级健康巡检（后台自动化能力）——巡检 / 自愈 / 审计的唯一真源。

设计目标（对应"后台自动化功能"，不只是外部脚本）：
  1. **可插拔**：任何模块都可以用 `register_check(...)` 注册自己的检查项
     （项目功能 / 界面组件 / 插件都能接入），后台按 scope 分组展示。
  2. **自证**：检查器自身抛异常不会中断整体巡检，会变成一条 `checker_error`，
     避免"巡检脚本自己挂了却报健康"。
  3. **安全自愈**：只有标了 `fixable=True` 且实现在 `_FIXERS` 里的项才可能被修；
     修复前统一检查 `ctx.busy`（有 splat-transform 在跑）⇒ 一律只报告不动手。
  4. **全程审计**：每次决策（含 dry-run 的"将会做什么"）追加到 outputs/AUTO-MODE.md。

调用方：
  · 后台 API：app/api/v1/platform_health.py（/api/v1/system/health/*）
  · 命令行：scripts/ops_health_check.py（cron 每 15 分钟，先 dry-run）
"""
import asyncio
import copy
import json
import logging
import os
import shutil
import socket
import sqlite3
import subprocess
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]          # backend/app/services → 项目根
DB = ROOT / "backend" / "web3d.db"
CONVERTED = ROOT / "models" / "converted"
# 2026-11-13 根目录整洁：审计日志移入 outputs/（根目录只放"入口级"文件）
AUDIT = ROOT / "outputs" / "AUTO-MODE.md"
VIEWER_DIR = ROOT / "backend" / "static" / "supersplat-viewer26"
PORTS = [(8000, "backend"), (5173, "frontend")]

STALE_WARN_SEC = 15 * 60
STALE_FIX_SEC = 30 * 60
DISK_WARN_GB = 15.0

# ==================== 注册表（插件化入口） ====================
_CHECKS: dict[str, dict] = {}
# 检查结果 TTL 缓存：name -> (ts, raw_issues)
# ★ 仅对**源码静态扫描类**（route_shadow / unawaited_coroutine / api_contract / 依赖探测）
#   启用：它们与业务数据无关、源码在两次打开页面之间通常没变，每次全量重扫纯属浪费
#   （实测 route_shadow 1.6s + unawaited 0.89s + api_contract 0.37s ≈ 2.85s，占首屏 95%）。
#   真实性保障：命中缓存时每条 issue 带 `cached_age_s`，且 rep.cached_checks 列出被复用项；
#   `fix=True`（自修）永不读缓存，避免"修完还看到旧结论"。
_CHECK_CACHE: dict[str, tuple] = {}

# 进程探测缓存：PowerShell CIM 查询实测 0.5s/次，而"是否有建造进程"只需秒级新鲜度。
# 仅非 fix 模式复用（fix 时实时探测，避免繁忙判定过期导致误操作）。
_PROCS_CACHE = [0.0, []]   # [ts, procs]
_PROCS_TTL = 20.0
# 巡检项单项超时冷却（name → 超时时间戳）：超时后 10 分钟不再重跑，防线程堆积
_TIMEOUT_COOLDOWN: dict = {}

# ---- 源码内容签名（用于全量扫描的"未变更即复用"） ----
# 实测：901 个源文件、内容哈希 ~91ms；而三个源码扫描合计 ~2.86s、tsc ~12s。
# 与 ESLint --cache(metadata) / TS --incremental 同思路，但这里用**内容哈希**，避免 mtime 变更导致误失效。
_SIG_ROOTS = (ROOT / "backend" / "app", ROOT / "src" / "web-frontend" / "src")
_SIG_EXT = {".py", ".ts", ".tsx", ".js", ".jsx"}


def _src_signature() -> str:
    import hashlib
    h = hashlib.sha1()
    for r in _SIG_ROOTS:
        if not r.is_dir():
            continue
        for p in sorted(r.rglob("*")):
            if not p.is_file() or p.suffix not in _SIG_EXT:
                continue
            if "__pycache__" in p.parts or "node_modules" in p.parts:
                continue
            try:
                h.update(p.read_bytes())
            except Exception:  # noqa: BLE001 —— 读不到就跳过（下次签名变化会自然失效）
                continue
    return h.hexdigest()[:16]


def _procs_cached() -> list:
    ts, val = _PROCS_CACHE
    if (time.time() - ts) <= _PROCS_TTL:
        return list(val)
    v = _splat_procs()
    _PROCS_CACHE[0], _PROCS_CACHE[1] = time.time(), list(v)
    return v


SEVERITY_RANK = {"high": 0, "medium": 1, "low": 2}
SEVERITY_CN = {"high": "高", "medium": "中", "low": "低"}

# 域(scope) → 中文名：让"哪个功能模块"一眼可读，且供前端做"全局 / 按域"局部巡检选择。
SCOPE_CN = {
    "infra": "基础设施", "pipeline": "转换流水线", "frontend": "前端/界面",
    "backend": "后端", "media": "媒体", "core": "核心",
}


def status_color(counts: dict) -> str:
    """整体健康色（对齐 Elasticsearch / Kubernetes 的绿-黄-红语义）：
      red   = 存在 high（会直接影响运行，需立即处理）
      yellow= 无 high、但存在 medium（降级/需关注）
      green = 仅 low 或无问题（信息级，可择机处理）
    """
    if int(counts.get("high") or 0) > 0:
        return "red"
    if int(counts.get("medium") or 0) > 0:
        return "yellow"
    return "green"


def register_check(name: str, *, scope: str = "core", order: int = 100,
                   fixable: bool = False, title: str = "", only_deep: bool = False,
                   default_severity: str = "medium", description: str = "",
                   boundary: str = "", fixer: Optional[str] = None,
                   module: str = "", route: str = "", entry: str = "",
                   cache_ttl: float = 0, full_scan: bool = False, timeout_s: float = 0):
    """注册一个巡检项（插件化入口）。checker 签名：fn(ctx) -> list[dict]（可为 async）。

    返回的 dict 至少含：kind / severity(high|medium|low) / detail；
    可带 subject（任务id/组件名）、action（已执行的修复说明）。

    元数据（供后台「注册表」列表展示，做到"功能明确具体信息 + 边界说清"）：
      · default_severity：该项问题未显式给 severity 时的默认级别（high/medium/low）；
      · description     ：一句话说明"它在查什么、为什么重要"（人类可读）；
      · boundary        ：安全边界/不做什么（如"只报告、不自动改模型源文件"），
                          这是**安全设计**而非功能缺失，必须在界面写清；
      · fixer           ：可自修时对应的修复器名（出现在审计里，便于追溯）；
      · module          ：更细的功能模块归属（如"模型转换/碰撞""查看器/编辑器"）；
      · route           ：该问题对应的**后台功能模块界面路径**（如 /admin/settings/model-convert），
                          前端把"功能模块"列做成可点直达链接 → "具体在哪个界面"一目了然；
      · entry           ：注册入口/组件名（菜单 component_key 或模块标识），用于"按注册入口巡检"归类。
    """
    if default_severity not in SEVERITY_RANK:
        default_severity = "medium"

    def deco(fn):
        # ★ 插件契约校验（规则化，避免"代码模块无规则"）：不合规不抛（否则拖垮启动），
        #   而是记录到 _contract_errors，由 plugin_contract 自检项在巡检里**可见**。
        import re as _re
        errs = []
        if not _re.match(r"^[a-z][a-z0-9_]{2,40}$", name):
            errs.append("name 须匹配 ^[a-z][a-z0-9_]{2,40}$（小写+下划线，3~41 字符）")
        if fixable and not fixer:
            errs.append("fixable=True 但未声明 fixer 名（审计无法追溯修复器）")
        if not boundary:
            errs.append("缺少 boundary（安全边界说明：不做什么）")
        if not description:
            errs.append("缺少 description（查什么/为什么）")
        if name in _CHECKS:
            errs.append("检查项重名（覆盖了先前注册的同名项）")
        _CHECKS[name] = {"name": name, "scope": scope, "order": order,
                         "fixable": fixable, "title": title or name,
                         "only_deep": only_deep, "fn": fn,
                         "default_severity": default_severity,
                         "description": description, "boundary": boundary,
                         "fixer": fixer, "module": module, "route": route, "entry": entry,
                         "cache_ttl": cache_ttl,
                         "full_scan": bool(full_scan),
                         "timeout_s": float(timeout_s or 0),
                         "plugin_module": getattr(fn, "__module__", "") or "",
                         "_contract_errors": errs}
        return fn
    return deco


def registered() -> list:
    """给后台 UI/插件市场看的清单（含说明/边界/默认级别/是否可修/模块归属/界面路径/契约违规）。"""
    return [{"name": c["name"], "scope": c["scope"], "scope_cn": SCOPE_CN.get(c["scope"], c["scope"]),
             "module": c.get("module", ""), "route": c.get("route", ""), "entry": c.get("entry", ""),
             "title": c["title"],
             "fixable": c["fixable"], "only_deep": c["only_deep"],
             "default_severity": c.get("default_severity", "medium"),
             "description": c.get("description", ""),
             "boundary": c.get("boundary", ""),
             "fixer": c.get("fixer"),
             "plugin_module": c.get("plugin_module", ""),
             "contract_errors": c.get("_contract_errors", [])}
            for c in sorted(_CHECKS.values(), key=lambda x: (x["scope"], x["order"]))]


# ==================== 上下文与基础探测 ====================
@dataclass
class Ctx:
    deep: bool = False
    fix: bool = False
    procs: list = field(default_factory=list)
    ports: dict = field(default_factory=dict)
    rows: list = field(default_factory=list)
    # 本轮是否落库（预览/预热=False）：部分"只报一次"的检查只允许在可追溯的运行里消费事件
    persist: bool = True

    @property
    def busy(self) -> bool:
        return bool(self.procs)


def _port_ok(port: int, timeout: float = 1.5) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout):
            return True
    except OSError:
        return False


def _splat_procs() -> list:
    """当前在跑的 splat-transform 进程（LOD 组装 / 碰撞体素化）。"""
    out = []
    try:
        if os.name == "nt":
            r = subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | "
                 "Where-Object { $_.CommandLine -match 'splat-transform' } | "
                 "ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine)\" }"],
                capture_output=True, text=True, timeout=20)
            for line in (r.stdout or "").splitlines():
                if "|" in line:
                    pid, cmd = line.split("|", 1)
                    out.append({"pid": int(pid), "cmd": cmd[:160]})
    except Exception:  # noqa: BLE001
        pass
    return out


def _age_sec(ts_str) -> float:
    """DB 存 naive UTC → 与 utcnow 比较。"""
    if not ts_str:
        return 1e9
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M:%S.%f"):
        try:
            return (datetime.utcnow() - datetime.strptime(str(ts_str), fmt)).total_seconds()
        except Exception:  # noqa: BLE001
            continue
    return 1e9


def _db(ro: bool = True):
    if ro:
        return sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=5)
    return sqlite3.connect(str(DB), timeout=10)


def _active_rows() -> list:
    if not DB.is_file():
        return []
    try:
        c = _db(True)
        c.row_factory = sqlite3.Row
        rows = [dict(x) for x in c.execute(
            "select id, task_id, status, progress, message, model_id, file_name,"
            "       output_path, updated_at from convert_tasks"
            " where status in ('running','queued','partial','paused')"
            " order by updated_at desc limit 200")]
        c.close()
        return rows
    except Exception:  # noqa: BLE001
        return []


def _product_dir(row) -> Optional[Path]:
    stem = Path(str(row.get("file_name") or "")).stem
    if not stem or stem in ("碰撞体", "未知文件"):
        return None
    p = CONVERTED / stem
    return p if p.is_dir() else None


def _dir_size_mb(d: Path) -> float:
    tot = 0
    try:
        for p in d.iterdir():
            if p.name == "_lod_tmp":
                continue
            tot += (p.stat().st_size if p.is_file()
                    else sum(f.stat().st_size for f in p.rglob("*") if f.is_file()))
    except OSError:
        pass
    return tot / (1024 * 1024)


def _status_json(task_id: str) -> Path:
    return CONVERTED / task_id / "status.json"


def audit(lines: list) -> None:
    if not lines:
        return
    try:
        AUDIT.parent.mkdir(parents=True, exist_ok=True)
        new = not AUDIT.exists()
        with AUDIT.open("a", encoding="utf-8") as f:
            if new:
                f.write("# AUTO-MODE 自动决策审计\n\n"
                        "由平台巡检（后台 API / scripts/ops_health_check.py）追加。\n"
                        "每行 = 一次决策（级别｜scope｜subject｜动作｜证据）。\n\n")
            f.write(f"## {time.strftime('%Y-%m-%d %H:%M:%S')}\n")
            for ln in lines:
                f.write(f"- {ln}\n")
            f.write("\n")
    except Exception as _e:  # noqa: BLE001
        logger.warning(f"[health] AUTO-MODE 审计写入失败（本次决策没有留下审计记录）: {type(_e).__name__}: {_e}")


def audit_tail(n: int = 60) -> list:
    try:
        return AUDIT.read_text(encoding="utf-8", errors="replace").splitlines()[-n:]
    except Exception:  # noqa: BLE001
        return []


# ==================== 内置检查项 ====================
@register_check("services", scope="infra", order=10, fixable=True, title="服务端口存活",
                default_severity="high", fixer="start_service", module="系统服务/端口",
                route="", entry="系统服务/端口",
                description="检测后端(8000)/前端(5173)端口是否监听；掉线则站点不可用。",
                boundary="仅当无 splat-transform 建造进程时才自动拉起；有建造任务时只报告，"
                         "避免打断数小时的 LOD/碰撞。")
def check_services(ctx: Ctx) -> list:
    out = []
    for port, name in PORTS:
        if ctx.ports.get(name):
            continue
        if ctx.busy:
            out.append({"kind": "port_down", "severity": "high", "subject": name,
                        "detail": f"{name}:{port} 未监听，但存在建造进程 ⇒ 只报告（重启会打断任务）"})
            continue
        if ctx.fix:
            try:
                ok, act = _start_service(name)
            except Exception as e:  # noqa: BLE001
                out.append({"kind": "port_down", "severity": "high", "subject": name,
                            "detail": f"{name}:{port} 拉起失败：{e}", "fix_verified": False})
                continue
            # 修复成功（端口已确认监听）→ 降级为 medium（已恢复，留痕）；未确认 → 仍 high
            out.append({"kind": "port_down", "severity": "medium" if ok else "high", "subject": name,
                        "detail": f"{name}:{port} 未监听（无建造进程）",
                        "action": act, "fix_verified": ok})
            continue
        out.append({"kind": "port_down", "severity": "high", "subject": name,
                    "detail": f"{name}:{port} 未监听（无建造进程）", "action": "将拉起"})
    return out


@register_check("task_consistency", scope="pipeline", order=20, fixable=True,
                title="任务记录与进程一致性（僵尸/终态）",
                default_severity="high", fixer="fix_zombie / fix_terminal", module="模型转换 / 碰撞",
                route="/admin/settings/model-convert", entry="ModelConvertPage",
                description="核对 convert_tasks 心跳与实际建造进程：僵尸（已死仍 running）、"
                            "终态未写（产物已在但记录还 running）、隐形建造（有进程但无记录）。",
                boundary="只改任务记录的 status/progress（并同步 status.json）；"
                         "绝不删产物、不动模型源文件、不改 model_url。")
def check_task_consistency(ctx: Ctx) -> list:
    out = []
    # 孤儿任务：model_id 指向的模型已被删除（删模型未级联清理任务时会产生，永远停在 running）
    model_ids: Optional[set] = None
    try:
        _c = _db(True)
        try:
            model_ids = {r[0] for r in _c.execute("select id from models_3d")}
        finally:
            _c.close()
    except Exception:  # noqa: BLE001 —— 读不到就先不做孤儿判定，不能因此误报
        model_ids = None

    for r in ctx.rows:
        tid = r.get("task_id") or r.get("id")
        age = _age_sec(r.get("updated_at"))
        d = _product_dir(r)
        has_meta = bool(d and (d / "lod-meta.json").is_file())

        if model_ids is not None and r.get("model_id") and r.get("model_id") not in model_ids:
            it = {"kind": "orphan_task", "severity": "medium", "subject": tid,
                  "detail": f"{r.get('status')} {r.get('progress')}%：源模型已删除（孤儿任务记录，不代表真在建造）"}
            if ctx.fix:
                ok, act = _fix_orphan(r)
                it["action"] = act
                it["fix_verified"] = ok
            else:
                it["action"] = "将归档为 failed（源模型已删除）"
            out.append(it)
            continue

        # 终态不一致（先判，避免被僵尸规则误标）
        if (r.get("status") == "running" and int(r.get("progress") or 0) >= 90
                and has_meta and age > STALE_WARN_SEC):
            # ★ 2026-11-05：先只读校验产物是否真的完整（lod-meta 存在 ≠ 分块落齐）。
            #   不完整就绝不自动标 completed（防假绿），只如实报告等待人工。
            _ok_prod, _why = _lod_product_verified(d)
            if not _ok_prod:
                out.append({"kind": "terminal_product_incomplete", "severity": "medium",
                            "subject": tid,
                            "detail": f"记录仍 running/{r.get('progress')}% 且 lod-meta 已存在，但产物不完整"
                                      f"（{_why}）⇒ 不自动标完成，需人工排查/重建"})
                continue
            it = {"kind": "terminal_unwritten", "severity": "medium", "subject": tid,
                  "detail": f"lod-meta.json 已存在，记录仍 running/{r.get('progress')}%（界面假卡，"
                            f"{int(age / 60)} 分钟无心跳）"}
            if ctx.fix:
                ok, act = _fix_terminal(r)
                it["action"] = act
                it["fix_verified"] = ok
            else:
                it["action"] = "将补写 completed/100"
            out.append(it)
            continue

        # 僵尸（已死但记录还在跑）
        if r.get("status") in ("running", "partial") and age > STALE_FIX_SEC and not ctx.busy:
            it = {"kind": "zombie_record", "severity": "high", "subject": tid,
                  "detail": f"{r.get('status')} {r.get('progress')}% 但 {int(age / 60)} 分钟无心跳、无建造进程"}
            if ctx.fix:
                ok, act = _fix_zombie(r)
                it["action"] = act
                it["fix_verified"] = ok
            else:
                it["action"] = "将标 failed"
            out.append(it)
            continue

        if age > STALE_WARN_SEC:
            out.append({"kind": "stale_status", "severity": "low", "subject": tid,
                        "detail": f"记录已 {int(age / 60)} 分钟未更新"})

    # 隐形建造：有进程但记录里没有 running（被删行/未落库）——只报告
    if ctx.busy and not any(r.get("status") == "running" for r in ctx.rows):
        out.append({"kind": "invisible_build", "severity": "high", "subject": "splat-transform",
                    "detail": f"{len(ctx.procs)} 个建造进程在跑，但 DB 无 running 记录"
                              f"（页面看不到、机器在烧），需人工确认是否接管"})
    return out


@register_check("disk", scope="infra", order=30, title="磁盘余量",
                default_severity="high", module="磁盘/存储", route="", entry="系统存储",
                description="检测磁盘剩余空间；低于 15GB 告警（<10GB 会拖累 LOD/碰撞、写产物失败）。",
                boundary="只报告，不自动清理（清盘可能误删用户模型/产物，属不可逆操作）。")
def check_disk(ctx: Ctx) -> list:
    try:
        free = shutil.disk_usage(str(ROOT)).free / (1 << 30)
    except Exception:  # noqa: BLE001
        return []
    if free < DISK_WARN_GB:
        return [{"kind": "disk_low", "severity": "high" if free < 10 else "medium",
                 "subject": "D:", "detail": f"仅剩 {free:.1f}GB（<10GB 会拖累 LOD/碰撞）"}]
    return []


@register_check("lod_tmp", scope="pipeline", order=40, title="中间件占用",
                default_severity="low", module="LOD 中间件",
                route="/admin/settings/model-convert", entry="ModelConvertPage",
                description="统计各模型 _lod_tmp 中间件合计体积；keep_intermediates 缓存过大时提示。",
                boundary="只报告，不自动删除（中间件用于重建秒级复用，删除需人工择机）。")
def check_lod_tmp(ctx: Ctx) -> list:
    tot = 0
    try:
        if CONVERTED.is_dir():
            for t in CONVERTED.glob("*/_lod_tmp"):
                tot += sum(f.stat().st_size for f in t.rglob("*") if f.is_file())
    except Exception:  # noqa: BLE001
        return []
    if tot > 20 * (1 << 30):
        return [{"kind": "lod_tmp_large", "severity": "low", "subject": "_lod_tmp",
                 "detail": f"合计 {tot / (1 << 30):.1f}GB（keep_intermediates 缓存，可择机清理）"}]
    return []


@register_check("viewer_assets", scope="frontend", order=50, title="viewer 脚本引用完整性",
                default_severity="high", module="查看器 / 编辑器",
                route="/admin/templates", entry="supersplat-viewer26",
                description="核对 viewer index.html 里 <script src> 引用的 mod 文件是否都在盘上"
                            "（重命名/删除会导致白屏或功能静默消失，服务端却 200）。",
                boundary="只读比对文件存在性，不改任何前端文件。")
def check_viewer_assets(ctx: Ctx) -> list:
    """index.html 里 <script src=./mods/x.js> 引用的文件必须都在盘上。

    这是"界面组件"类最典型的静默故障：mod 被重命名/删除后 viewer 白屏或功能消失，
    但服务端 200、日志无报错。
    """
    try:
        html = (VIEWER_DIR / "index.html").read_text(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        return [{"kind": "viewer_manifest", "severity": "medium", "subject": "index.html",
                 "detail": "读不到 viewer index.html，无法核对脚本引用"}]
    import re as _re
    refs = _re.findall(r'src="\./(mods/[^"?]+)', html)
    missing = [r for r in refs if not (VIEWER_DIR / r).is_file()]
    out = []
    for m in missing[:10]:
        out.append({"kind": "viewer_asset_missing", "severity": "high", "subject": m,
                    "detail": f"index.html 引用了不存在的脚本：{m}（viewer 会白屏/功能缺失）"})
    return out


@register_check("router_mounts", scope="backend", order=60, title="路由挂载一致性",
                default_severity="high", module="后端路由", route="", entry="backend/main.py",
                description="静态核对 main.py：include_router(X.router) 但未 import X ⇒ 启动即失败的前置检查。",
                boundary="只读源码比对，不改代码（连启动都失败的项应由开发修复）。")
def check_router_mounts(ctx: Ctx) -> list:
    """main.py 里 include_router(X.router) 但没 import X ⇒ 启动期就该报错的前置检查。"""
    try:
        src = (ROOT / "backend" / "app" / "main.py").read_text(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        return []
    import re as _re
    used = set(_re.findall(r"include_router\(\s*([A-Za-z_][A-Za-z0-9_]*)\.", src))
    imported = set()
    for grp in _re.findall(r"from\s+app\.api\.v1\s+import\s+([^\n]+)", src):
        for part in grp.split(","):
            part = part.strip()
            if not part:
                continue
            # "mod as alias" ⇒ 以 alias 为准（include_router 用的是 alias）
            imported.add(part.split(" as ")[-1].strip())
    missing = sorted(u for u in used if u and u not in imported)
    return [{"kind": "router_import_missing", "severity": "high", "subject": m,
             "detail": f"main.py include_router({m}.router) 但未 import {m} ⇒ 启动即失败"}
            for m in missing]


@register_check("frontend_typecheck", scope="frontend", order=90, only_deep=True, cache_ttl=120, full_scan=True, timeout_s=300,
                title="前端类型检查（深度，慢）", default_severity="high", module="前端工程",
                route="", entry="web-frontend(tsc)",
                description="跑 tsc --noEmit 抓 TypeScript 类型错误（约 1~2 分钟，仅深度巡检执行）。",
                boundary="只读类型检查，不改代码。")
def check_frontend_typecheck(ctx: Ctx) -> list:
    """深度检查：跑 tsc --noEmit（约 1~2 分钟）。只在 deep=True 时执行。"""
    fe = ROOT / "src" / "web-frontend"
    if not (fe / "tsconfig.app.json").is_file():
        return []
    try:
        r = subprocess.run(["npx", "tsc", "--noEmit", "-p", "tsconfig.app.json"],
                           cwd=str(fe), capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=420, shell=(os.name == "nt"))
    except subprocess.TimeoutExpired:
        return [{"kind": "tsc_timeout", "severity": "medium", "subject": "frontend",
                 "detail": "tsc 超过 420s 未完成"}]
    if r.returncode != 0:
        errs = [ln for ln in (r.stdout or "").splitlines() if "error TS" in ln]
        return [{"kind": "tsc_error", "severity": "high", "subject": "frontend",
                 "detail": f"类型检查 {len(errs)} 处错误；首个：{errs[0][:200] if errs else '未知'}"}]
    return []


@register_check("plugin_contract", scope="core", order=5, title="插件契约合规",
                default_severity="medium", module="健康巡检 / 插件",
                description="校验所有已注册检查项是否符合插件契约（命名/边界/修复器/重名），"
                            "并报告插件目录里导入失败的模块（坏插件可见、不崩溃）。",
                boundary="只读校验注册表与加载日志；不改插件、不卸载任何检查项。")
def check_plugin_contract(ctx: Ctx) -> list:
    out = []
    for c in _CHECKS.values():
        for e in c.get("_contract_errors") or []:
            out.append({"kind": "plugin_contract_violation", "severity": "medium",
                        "subject": c["name"], "detail": f"契约不合规：{e}"})
    try:
        from app.services import health_plugins as _hp
        for mod, err in _hp.load_errors():
            out.append({"kind": "plugin_load_error", "severity": "high", "subject": mod,
                        "detail": f"插件导入失败（该检查项未生效）：{str(err)[:160]}"})
    except Exception:  # noqa: BLE001
        pass
    return out


# ==================== 巡检自身健康（防止"没巡检却显绿"） ====================
@register_check("data_source", scope="core", order=3, title="数据源可用性（巡检可信前提）",
                default_severity="high", module="健康巡检 / 数据源",
                route="/admin/settings/platform-health", entry="PlatformHealthPage",
                description="核对巡检所依赖的 web3d.db 是否存在、关键表是否可查询。"
                            "数据源不可达时，collision/lod/task 等依赖数据的检查会静默返回空，"
                            "使结果『看起来健康』——本项把这种『测不了却显绿』如实标高危。",
                boundary="只读探测（select count）；不建库、不改任何业务数据。")
def check_data_source(ctx: Ctx) -> list:
    if not DB.is_file():
        return [{"kind": "db_missing", "severity": "high", "subject": "web3d.db",
                 "detail": "web3d.db 不存在 ⇒ 依赖数据的检查无法核对，当前『健康』不可信"}]
    try:
        c = _db(True)
        try:
            for t in ("models_3d", "convert_tasks"):
                c.execute(f"select count(*) from {t}").fetchone()
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        return [{"kind": "db_unreachable", "severity": "high", "subject": "web3d.db",
                 "detail": f"web3d.db 关键表查询失败（{type(e).__name__}: {e}）"
                           f"⇒ 依赖数据的检查结果不可信"}]
    return []


def _auto_stale(last_auto: Optional[str], interval_min: int, now: Optional[datetime] = None,
                slack_min: int = 5) -> Optional[bool]:
    """★ 纯函数（可单测）：自动巡检是否已停摆。
    返回 True=停摆、False=正常、None=从未运行过（另判）。宽限 = 2×间隔 + slack。"""
    if not last_auto:
        return None
    now = now or datetime.now()
    try:
        dt = datetime.strptime(str(last_auto), "%Y-%m-%d %H:%M:%S")
    except Exception:  # noqa: BLE001
        return None
    age_min = (now - dt).total_seconds() / 60.0
    return age_min > max(1, int(interval_min)) * 2 + slack_min


@register_check("watchdog_freshness", scope="core", order=4, title="自动巡检心跳（死信开关）",
                default_severity="high", module="健康巡检 / 调度",
                route="/admin/settings/platform-health", entry="PlatformHealthPage",
                description="借鉴 Healthchecks.io 死信开关：自动巡检已启用但长时间未运行（调度器停摆/"
                            "服务重启后未恢复）时告警——否则『没人巡检』会被误当成『一直健康』。",
                boundary="只读检查历史与配置；不自动重启调度器（重启属运维动作，需人工确认）。")
def check_watchdog_freshness(ctx: Ctx) -> list:
    try:
        from app.services import health_store as hs
        st = hs.get_settings()
        if not st.get("enabled"):
            return []
        interval = int(st.get("interval_min") or 30)
        last = hs.last_auto_ts()
        stale = _auto_stale(last, interval)
        if stale is None:
            return [{"kind": "auto_never_run", "severity": "medium", "subject": "scheduler",
                     "detail": "已启用自动巡检但从未自动运行 ⇒ 调度器可能未启动，当前『绿色』不可信，"
                               "请检查后端调度器/配置是否生效"}]
        if stale:
            age = int((datetime.now() - datetime.strptime(last)).total_seconds() / 60)
            return [{"kind": "auto_stale", "severity": "high", "subject": "scheduler",
                     "detail": f"自动巡检已 {age} 分钟未运行（间隔 {interval} 分钟，宽限 "
                               f"{interval * 2 + 5}）⇒ 调度器停摆/重启后未恢复，"
                               f"当前健康状态可能已过期，不可信"}]
        return []
    except Exception:  # noqa: BLE001
        return []


# ==================== 修复实现（每个修复都必须"复核生效"才算完成，杜绝假修复） ====================
_PORT_BY_NAME = {name: port for port, name in PORTS}


def _tail_text(path: Path, limit: int = 500) -> str:
    """读日志文件尾部（用于"拉起失败时如实带回原因"，不吞掉 stderr）。"""
    try:
        raw = path.read_text(encoding="utf-8", errors="replace")
        return raw[-limit:].replace("\n", " ⏎ ")
    except Exception:  # noqa: BLE001
        return "(日志不可读)"


def _start_service(which: str, verify_sec: int = 20) -> tuple:
    """拉起服务并**轮询端口确认监听**，返回 (是否真正恢复, 真实说明)。

    ★ 真实性关键：旧实现 Popen 后立刻回"已拉起（pid）"，但 uvicorn 可能因端口占用/启动报错
      根本没监听 ⇒ 那是"假修复"。现在拉起后最多等 verify_sec 秒轮询端口，
      确认监听才算修复成功；否则如实报告"命令已发出但端口未监听，需人工排查"。

    ★ 2026-11-05（#98）：开修两处"自己也会造假"的地方——
      ① **先探端口**：已在监听就什么都不做。实测在 bat 重启窗口里端口刚被别的途径拉起时，
         本函数仍会 Popen 一个注定绑不上端口的重复进程，却因"轮询到端口通"而回 ok=True
         （假成功 + 多进程）。现在直接返回"已在监听，无需拉起"。
      ② **进程提前退出**：轮询期间若子进程已退出（端口占用/依赖缺失/参数错），立刻返回失败
         并带上日志尾部（以前会白等满 verify_sec 才报"未监听"，且看不到原因）。
    """
    port = _PORT_BY_NAME.get(which, 0)
    if port and _port_ok(port):
        return True, f"{which} 已在监听（端口 {port}），无需拉起"
    py = str(ROOT / ".venv312" / "Scripts" / "python.exe")
    flags = 0
    if os.name == "nt":
        flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    if which == "backend":
        log = ROOT / "backend" / "logs" / "uvicorn.out.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        f = open(log, "a", encoding="utf-8", errors="replace")
        p = subprocess.Popen([py, "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"],
                             cwd=str(ROOT / "backend"), stdout=f, stderr=subprocess.STDOUT,
                             creationflags=flags, close_fds=True)
    else:
        log = ROOT / "logs" / "vite.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        f = open(log, "a", encoding="utf-8", errors="replace")
        p = subprocess.Popen(["npm.cmd", "run", "dev"], cwd=str(ROOT), stdout=f, stderr=subprocess.STDOUT,
                             creationflags=flags, close_fds=True)
    try:                       # 子进程已继承句柄，父进程这点句柄可以关（防泄漏）
        f.close()
    except Exception as _e:  # noqa: BLE001
        logger.debug(f"[health] 启动服务后关闭日志句柄失败（仅句柄未关，不影响服务）: {type(_e).__name__}: {_e}")
    # 轮询确认真正监听；同时盯子进程是否已退出（端口占用/启动报错时不必白等满时长）
    waited, step = 0.0, 1.0
    while waited < verify_sec:
        time.sleep(step)
        waited += step
        if port and _port_ok(port):
            return True, f"{which} 已拉起并确认监听（pid={p.pid}，{waited:.0f}s）"
        rc = p.poll()
        if rc is not None:
            return False, (f"{which} 拉起后 {waited:.0f}s 内进程已退出（exit={rc}）⇒ 未确认修复，"
                           f"需人工排查。日志尾部：{_tail_text(log)}")
    return False, (f"{which} 拉起命令已发出（pid={p.pid}），但端口 {port} 在 {verify_sec}s 内未监听"
                   f" ⇒ 未确认修复成功，需人工排查（端口占用/启动报错）")


def _fix_orphan(row) -> tuple:
    """孤儿任务（源模型已删除）：归档为 failed，不再计入"转换中"，也不删记录（留痕）。"""
    tid = row.get("task_id") or row.get("id")
    c = _db(False)
    try:
        cur = c.execute(
            "update convert_tasks set status='failed', progress=0, message=?, updated_at=? "
            "where id=? or task_id=?",
            ("源模型已删除（孤儿记录），巡检已归档；不影响其它模型",
             datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"), row.get("id"), tid))
        c.commit()
        changed = cur.rowcount
    finally:
        c.close()
    if changed:
        return True, f"已归档孤儿任务 {tid}（源模型已删除）"
    return False, "未变更（记录可能已被清理）"


def _fix_zombie(row) -> tuple:
    tid = row.get("task_id") or row.get("id")
    age_min = int(_age_sec(row.get("updated_at")) / 60)
    msg = (f"巡检自动修正：任务超 {age_min} 分钟无心跳且无建造进程"
           f"（原 {row.get('status')} {row.get('progress')}%），判定失联")
    c = _db(False)
    try:
        cur = c.execute("update convert_tasks set status='failed', progress=0, message=?, updated_at=? "
                        "where id=? or task_id=?",
                        (msg, datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"), row.get("id"), tid))
        c.commit()
        changed = cur.rowcount
    finally:
        c.close()
    sj = _status_json(tid)
    if sj.is_file():
        try:
            d = json.loads(sj.read_text(encoding="utf-8"))
            d.update(status="failed", progress=0, message=msg,
                     updated_at=time.strftime("%Y-%m-%d %H:%M:%S"))
            sj.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        except Exception as e:  # noqa: BLE001
            # ★ status.json 没跟着改 ⇒ 重启时 _cleanup_orphan_tasks 仍视其为 running，
            #   会把已处理完的任务当"中断"重新排队（实测会白烧一整轮组装），必须留痕。
            logger.warning(f"[health] 写 {tid} 的 status.json(failed) 失败: {type(e).__name__}: {e}")
    # ★ 复核：回读确认状态真的变成 failed（rowcount>0 且 DB 现状为 failed）才算修复完成
    ok = changed > 0 and _row_status_now(tid, row.get("id")) == "failed"
    return ok, msg + (f"（已复核：记录状态=failed，影响 {changed} 行）" if ok
                      else f"（复核未通过：影响 {changed} 行 / 现状={_row_status_now(tid, row.get('id'))} ⇒ 未确认修复）")


def _lod_product_verified(d: Optional[Path]) -> tuple:
    """只读校验「分级 LOD 产物是否真的完成」——防 `_fix_terminal` 把半成品标成 completed（假绿）。

    ★ 2026-11-05（#81 开 fix 前加固）：原 `_fix_terminal` 只看 `lod-meta.json` 是否存在，
    而组装是"先写 lod-meta、再落各分块"——若在两者之间进程死掉/被杀，lod-meta 存在但分块
    缺一半，标 completed 就是**假绿**（前端拿到 404 分块 ⇒ 模型显示不全）。
    判据（只读、与生成侧产物同一把尺子）：
      · lod-meta.json 可解析，version/filenames 齐全；
      · filenames 引用的每个文件都在盘上（缺一个就说明组装没写完）。
    成本：O(文件数) 次 stat（实测 LOD 产物 300~2000 个文件，毫秒级）。
    """
    if d is None or not d.is_dir():
        return False, "产物目录不存在"
    js = d / "lod-meta.json"
    if not js.is_file():
        return False, "lod-meta.json 不存在"
    try:
        meta = json.loads(js.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        return False, f"lod-meta.json 无法解析（{type(e).__name__}）"
    names = meta.get("filenames")
    if not isinstance(names, list) or not names:
        return False, "lod-meta.json 缺 filenames（组装未写完）"
    missing = [n for n in names if not (d / str(n)).is_file()]
    if missing:
        return False, f"{len(missing)}/{len(names)} 个分块文件缺失（如 {missing[0]}）"
    return True, f"lod-meta + {len(names)} 个分块齐全"


def _fix_terminal(row) -> tuple:
    tid = row.get("task_id") or row.get("id")
    d = _product_dir(row)
    # ★ 先校验产物真的完整，再标 completed（否则宁可不修，也不能假绿）
    ok_prod, why = _lod_product_verified(d)
    if not ok_prod:
        return False, f"未修复：lod-meta 存在但产物未完整（{why}）⇒ 需人工确认，不自动标完成"
    size_mb = _dir_size_mb(d) if d else 0
    msg = f"分级 LOD 建造完成（{size_mb:.0f}MB），已原地升级为 lod-sog 流式"
    c = _db(False)
    try:
        cur = c.execute("update convert_tasks set status='completed', progress=100, message=?, updated_at=? "
                        "where id=? or task_id=?",
                        (msg, datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"), row.get("id"), tid))
        c.commit()
        changed = cur.rowcount
    finally:
        c.close()
    sj = _status_json(tid)
    if sj.is_file():
        try:
            dd = json.loads(sj.read_text(encoding="utf-8"))
            dd.update(status="completed", progress=100, message=msg,
                      updated_at=time.strftime("%Y-%m-%d %H:%M:%S"))
            sj.write_text(json.dumps(dd, ensure_ascii=False), encoding="utf-8")
        except Exception as e:  # noqa: BLE001
            # 同上：DB 已 completed 但 status.json 停在 running ⇒ 重启会被判孤儿重排
            logger.warning(f"[health] 写 {tid} 的 status.json(completed) 失败: {type(e).__name__}: {e}")
    ok = changed > 0 and _row_status_now(tid, row.get("id")) == "completed"
    return ok, msg + (f"（已复核：记录状态=completed，影响 {changed} 行）" if ok
                      else f"（复核未通过：影响 {changed} 行 / 现状={_row_status_now(tid, row.get('id'))}）")


def _row_status_now(task_id, row_id) -> Optional[str]:
    """回读 convert_tasks 当前状态，用于修复后复核（读不到返回 None）。
    ★ 用普通连接（非 mode=ro）：只读 URI 连接在 WAL 下可能看不到刚提交的那一笔，
      会把"已生效"误判成"未确认"（假阴性），这里用普通连接回读保证复核结论准确。"""
    try:
        c = sqlite3.connect(str(DB), timeout=10)
        c.row_factory = sqlite3.Row
        try:
            r = c.execute("select status from convert_tasks where id=? or task_id=?",
                          (row_id, task_id)).fetchone()
            return r["status"] if r else None
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return None


# ==================== 运行器 ====================
async def run_checks(*, deep: bool = False, fix: bool = False,
                     scope: Optional[str] = None, kinds: Optional[list] = None,
                     trigger: str = "manual", persist: bool = True,
                     full_scan: bool = False) -> dict:
    """执行检查项。绝不抛异常：单个检查器失败变成 checker_error。

    ★ 2026-11-10（扫描分级）：**默认只跑轻量检查，绝不跑全量扫描**。
      全量扫描（源码全树扫描 route_shadow / api_contract / unawaited_coroutine、tsc 类型检查）
      必须由显式开关触发：`full_scan=True`（deep=True 等价隐含全量）。

    trigger：manual(后台点击) | auto(调度器) | cli(命令行) —— 落库用于历史区分。
    persist：是否写入 health_runs（默认写；批量内部调用可关）。
    """
    full_scan = bool(full_scan or deep)
    _t0 = time.time()
    # ★ 2026-11-10（可用性关键修复）：巡检内部全是同步 CPU/IO 密集调用（源码扫描 / subprocess /
    #   DB 查询）。原来直接跑在事件循环里 ⇒ 巡检期间**全站接口被阻塞**（实测 /health 从 5ms 涨到 18.9s，
    #   用户体感就是"一点巡检全站卡"）。现全部下放线程池，事件循环保持响应。
    procs = await asyncio.to_thread(_splat_procs if fix else _procs_cached)
    ports: dict = {}
    for _port, _name in PORTS:
        ports[_name] = await asyncio.to_thread(_port_ok, _port)
    ctx = Ctx(deep=deep, fix=fix, procs=procs, ports=ports, persist=persist)
    ctx.rows = await asyncio.to_thread(_active_rows)
    # ★ 2026-11-06（#81 分阶段放开自愈）：settings.fix_plugins 为**白名单**（空=不限制）。
    #   自动巡检按"先只开 services"的策略跑时，task_consistency 等仍按 dry-run 出报告。
    _fix_allow = None
    if fix:
        try:
            from app.services import health_store as _hs
            _fix_allow = (_hs.get_settings() or {}).get("fix_plugins") or None
        except Exception as _e:  # noqa: BLE001 —— 读不到设置就按"不限制"，但如实记一行
            audit([f"[WARN] 读取 fix_plugins 失败（按不限制处理）：{type(_e).__name__}: {_e}"])

    selected = [c for c in sorted(_CHECKS.values(), key=lambda x: (x["scope"], x["order"]))
                if (not scope or c["scope"] == scope)
                and (not kinds or c["name"] in kinds)
                and (deep or not c["only_deep"])
                and (full_scan or not c.get("full_scan"))]
    # ★ 2026-11-23（闭环缺口实测：route_shadow 的高危 unverified 挂了 12 天无人闭环）：
    #   把「unverified 超过 24h」的检查项定向补跑一次——full_scan/only_deep 项在常规巡检里被跳过，
    #   不补跑就永远等不到 resolved。
    #   · 只补 non-only_deep（tsc 级分钟重活仍只在 deep 巡检跑，不拖慢常规轮次）
    #   · 尊重 scope/kinds 过滤；每轮最多补跑 3 项；报告 rescued_checks 如实披露
    rescued: list = []
    try:
        from app.services import health_state as _hstate_r
        _stale = set(_hstate_r.stale_unverified(24 * 3600))
    except Exception as _e:  # noqa: BLE001
        _stale = set()
        audit([f"[WARN] 读取未验证名单失败（本轮不补跑）：{type(_e).__name__}: {_e}"])
    if _stale:
        _names = {c["name"] for c in selected}
        for c in sorted(_CHECKS.values(), key=lambda x: (x["scope"], x["order"])):
            if len(rescued) >= 3:
                break
            if (c["name"] in _stale and c["name"] not in _names and not c["only_deep"]
                    and (not scope or c["scope"] == scope)
                    and (not kinds or c["name"] in kinds)):
                selected.append(c)
                rescued.append(c["name"])
    # 因未开全量而被跳过、且本轮也没补跑的检查项（如实披露；全量模式下为空）
    _ran_names = {c["name"] for c in selected}
    skipped_full = [] if full_scan else [
        c["name"] for c in sorted(_CHECKS.values(), key=lambda x: (x["scope"], x["order"]))
        if c.get("full_scan") and (not scope or c["scope"] == scope)
        and (not kinds or c["name"] in kinds) and c["name"] not in _ran_names]

    # 源码签名惰性计算：只在需要"全量扫描复用/写入"时算一次；未开全量则零成本
    _sig_holder = {"v": None}

    def _run_sig() -> str:
        if _sig_holder["v"] is None:
            _sig_holder["v"] = _src_signature()
        return _sig_holder["v"]

    issues, lines, ran = [], [], []
    timings: dict = {}
    cached_names: list = []
    for c in selected:
        _t_check = time.time()
        # 单项超时冷却：超时一次后 10 分钟内不再重复跑（避免线程堆积/反复拖慢巡检）
        _to_ts = _TIMEOUT_COOLDOWN.get(c["name"])
        if _to_ts and (time.time() - _to_ts) < 600:
            issues.append({"check": c["name"], "scope": c["scope"],
                           "scope_cn": SCOPE_CN.get(c["scope"], c["scope"]),
                           "module": c.get("module", ""), "route": c.get("route", ""),
                           "entry": c.get("entry", ""), "kind": "checker_timeout",
                           "severity": "low", "subject": c["name"], "severity_rank": 2,
                           "detail": f"上轮超时，冷却中（{int((time.time() - _to_ts) / 60)} 分钟前），"
                                     f"本轮跳过以免再次拖慢巡检"})
            timings[c["name"]] = 0
            continue
        ran.append(c["name"])
        _ctx = ctx
        if _fix_allow and c["name"] not in _fix_allow:
            from dataclasses import replace as _dc_replace
            _ctx = _dc_replace(ctx, fix=False)   # 只对该插件降级为 dry-run，其余共享同一份快照
        try:
            # ★ TTL 缓存 + 源码签名（仅静态扫描类；fix 模式永不读缓存）
            _ttl = float(c.get("cache_ttl") or 0)
            _age = None
            res = None
            if _ttl > 0 and not fix:
                _hit = _CHECK_CACHE.get(c["name"])
                if _hit:
                    _ts, _csig, _cres = _hit
                    _fresh = (time.time() - _ts) <= _ttl
                    _same_src = False
                    if c.get("full_scan"):
                        # 源码内容未变 ⇒ 即使超 TTL 也可安全复用（保留 1 小时兜底上限）
                        _same_src = (_csig is not None and _csig == _run_sig()
                                     and (time.time() - _ts) <= 3600)
                    if _fresh or _same_src:
                        res = copy.deepcopy(_cres)
                        _age = time.time() - _ts
                        cached_names.append(c["name"])
            if res is None:
                _timeout = float(c.get("timeout_s") or os.environ.get("HEALTH_CHECK_TIMEOUT_S", "20"))
                try:
                    if asyncio.iscoroutinefunction(c["fn"]):
                        res = await asyncio.wait_for(c["fn"](_ctx), timeout=_timeout)
                    else:
                        # 同步检查器下放线程：避免其 CPU/IO 占用事件循环（见上）
                        res = await asyncio.wait_for(asyncio.to_thread(c["fn"], _ctx), timeout=_timeout)
                        if asyncio.iscoroutine(res):
                            res = await asyncio.wait_for(res, timeout=_timeout)
                except asyncio.TimeoutError:
                    _TIMEOUT_COOLDOWN[c["name"]] = time.time()
                    raise
                if _ttl > 0 and not fix:
                    _CHECK_CACHE[c["name"]] = (
                        time.time(),
                        (_run_sig() if c.get("full_scan") else None),
                        copy.deepcopy(list(res or [])),
                    )
            for it in (res or []):
                it = dict(it)
                if _age is not None:
                    it["cached_age_s"] = int(_age)
                it.setdefault("severity", c.get("default_severity", "medium"))
                it["check"] = c["name"]
                it["scope"] = c["scope"]
                it["scope_cn"] = SCOPE_CN.get(c["scope"], c["scope"])
                it["module"] = c.get("module", "")
                it["route"] = c.get("route", "")
                it["entry"] = c.get("entry", "")
                it["fixable"] = bool(c["fixable"])
                it["severity_rank"] = SEVERITY_RANK.get(it.get("severity"), 1)
                issues.append(it)
                if it.get("action") or it["kind"] in ("zombie_record", "terminal_unwritten", "port_down"):
                    _tag = "DRY"
                    if fix and it.get("action"):
                        _tag = "FIX-OK" if it.get("fix_verified") else "FIX-FAIL"
                    lines.append(f"[{_tag}] "
                                 f"{it['scope']}/{it['kind']} {it.get('subject') or ''}："
                                 f"{it.get('action') or it.get('detail')}")
        except asyncio.TimeoutError:
            issues.append({"check": c["name"], "scope": c["scope"],
                           "scope_cn": SCOPE_CN.get(c["scope"], c["scope"]),
                           "module": c.get("module", ""), "route": c.get("route", ""),
                           "entry": c.get("entry", ""), "kind": "checker_timeout",
                           "severity": "medium", "subject": c["name"], "severity_rank": 1,
                           "detail": f"检查器超过 {os.environ.get('HEALTH_CHECK_TIMEOUT_S', '20')}s 未返回，"
                                     f"本轮跳过（10 分钟内不再重跑，避免拖慢巡检）"})
        except Exception as e:  # noqa: BLE001 —— 检查器自己坏了也要可见
            issues.append({"check": c["name"], "scope": c["scope"],
                           "scope_cn": SCOPE_CN.get(c["scope"], c["scope"]),
                           "module": c.get("module", ""), "route": c.get("route", ""),
                           "entry": c.get("entry", ""), "kind": "checker_error",
                           "severity": "medium", "subject": c["name"], "severity_rank": 1,
                           "detail": f"检查器异常：{type(e).__name__}: {e}"})
        finally:
            timings[c["name"]] = int((time.time() - _t_check) * 1000)

    # 级别优先：high → medium → low（同级按 scope/kind 稳定排序）
    issues.sort(key=lambda i: (i.get("severity_rank", 1), i.get("scope") or "", i.get("kind") or ""))

    # ★ v1.2 §3 规则层：静默（带到期）+ 根因抑制。只做标注——问题照常列出，不隐藏、不删除；
    #   被标注的条目不参与状态色计算（否则"静默"就等于自欺）。规则库坏了按"未静默"继续。
    rule_stats: dict = {}
    try:
        from app.services import health_silence as _hsilence
        rule_stats = _hsilence.apply_rules(issues)
    except Exception as _e:  # noqa: BLE001 —— 规则层绝不影响巡检
        logger.warning(f"[health] 静默/抑制规则应用失败（按未静默处理）: {type(_e).__name__}: {_e}")

    audit(lines)
    counts = {"total": len(issues),
              "high": sum(1 for i in issues if i.get("severity") == "high"),
              "medium": sum(1 for i in issues if i.get("severity") == "medium"),
              "low": sum(1 for i in issues if i.get("severity") == "low")}
    # 计入状态色的只有"未被静默、未被抑制"的问题（suppressed 单独披露，不藏）
    _eff = [i for i in issues if not (i.get("silenced") or i.get("inhibited_by"))]
    active_counts = {"total": len(_eff),
                     "high": sum(1 for i in _eff if i.get("severity") == "high"),
                     "medium": sum(1 for i in _eff if i.get("severity") == "medium"),
                     "low": sum(1 for i in _eff if i.get("severity") == "low")}
    counts["suppressed"] = counts["total"] - active_counts["total"]
    counts["silenced"] = sum(1 for i in issues if i.get("silenced"))
    counts["inhibited"] = sum(1 for i in issues if i.get("inhibited_by"))
    # ★ 修复真实性汇总：attempted=尝试修复数，verified=复核确认已生效数，unverified=命令已发但未确认。
    #   "最终完成修复"以 verified 为准，绝不用 attempted 冒充修好（避免假绿/摆设）。
    _att = [i for i in issues if i.get("fix_verified") is not None]
    fix_report = {"attempted": len(_att),
                  "verified": sum(1 for i in _att if i.get("fix_verified") is True),
                  "unverified": sum(1 for i in _att if i.get("fix_verified") is False)}
    rep = {
        "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
        "mode": "fix" if fix else "dry-run",
        "trigger": trigger,
        "deep": bool(deep),
        "checks_run": ran,
        "timings": timings,                  # 每项耗时 ms（回答"自动扫描会不会拖慢"）
        "issues": issues,
        "counts": counts,
        "active_counts": active_counts,      # 计入状态色的口径（排除静默/抑制）
        "rules": {                           # 规则层自证：本轮静默/抑制了多少、哪条根因
            "silenced": counts["silenced"],
            "inhibited": counts["inhibited"],
            "suppressed": counts["suppressed"],
            "expired_now": int(rule_stats.get("expired_now") or 0),
            "inhibit_rules": rule_stats.get("inhibit_rules") or {},
        },
        "status": status_color(active_counts),   # 状态色只按未被静默/抑制的问题算
        "healthy": active_counts["high"] == 0,
        "fixed_count": fix_report["verified"],   # ★ 只算"复核确认生效"，不把意图/未确认当已修
        "fix_report": fix_report,
        "duration_ms": int((time.time() - _t0) * 1000),
        "audit_lines": lines,
        "cached_checks": cached_names,   # 本轮复用 TTL 缓存的检查项（UI 可据此标注"缓存 Ns"）
        "full_scan": bool(full_scan),    # 本轮是否含全量扫描
        # ★ 2026-11-23：定向巡检（scope/kinds）不得把没选中的检查项打成"未验证"——
        #   否则做一次 kinds=dependency_cve 复核，全库活跃问题都会被翻成 unverified（状态抖动）。
        #   只有**全量**巡检（无 scope/kinds 过滤）才做"未跑的检查项降级为 unverified"。
        "targeted": bool(scope or kinds),
        "skipped_full": skipped_full,    # 未开全量而被跳过的检查项（如实披露）
        "rescued_checks": rescued,       # ★ 本轮为闭环而定向补跑的"超龄未验证"检查项
    }
    # 进程自证（只读）：供页面显示"后端已运行多久 / 第几次启动"，避免"偷偷重启还显示绿"
    try:
        from app.services import runtime_meta as _rt
        rep["runtime"] = _rt.info()
    except Exception:  # noqa: BLE001
        rep["runtime"] = {}

    if persist:
        # ★ 问题生命周期台账：本次出现的 new/ongoing，本次跑了但消失的→resolved
        #   （只对 checks_run 内的项判恢复，避免"局部/定向巡检"把没跑到的项误判为已恢复）。
        #   reconcile 会就地给 rep["issues"] 富化 lifecycle/first_seen/occurrences。
        try:
            from app.services import health_state as _hstate
            _hstate.reconcile(rep)
        except Exception as e:  # noqa: BLE001 —— 台账异常绝不影响巡检结果
            # 但必须留痕：台账一旦坏掉，"新/持续/已恢复"会静默停在旧数据上
            logger.warning(f"[health] 生命周期台账 reconcile 失败（本次台账未更新）: {type(e).__name__}: {e}")
        try:
            from app.services import health_store as _hs
            rep["run_id"] = _hs.save_run(rep, trigger_by=trigger, duration_ms=rep["duration_ms"])
        except Exception:  # noqa: BLE001
            rep["run_id"] = None
        # ★ 告警通知（跃迁/恢复/防抖）：仅在真实巡检落库后触发；发送不阻塞主流程、失败不影响巡检。
        try:
            from app.services import health_notify as _hnotify
            if rep.get("run_id") is not None:
                rep["notify_results"] = await asyncio.to_thread(_hnotify.maybe_notify, rep)
        except Exception:  # noqa: BLE001
            rep["notify_results"] = []
    return rep


# 自动加载业务侧插件检查项（缺失/异常不影响核心巡检）
try:  # noqa: SIM105
    from app.services import health_plugins as _health_plugins  # noqa: F401
except Exception:  # noqa: BLE001
    pass


# ==================== 预览结果（stale-while-revalidate） ====================
# ★ 2026-11-10（可用性）：页面打开时的"预览巡检"不再同步跑全量扫描。
#   返回最近一次结果（带 stale_age_s 披露新鲜度），超过 TTL 则**后台**刷新，请求立即返回。
#   目的：巡检再慢也不阻塞页面与其它接口（实测同步扫描会把 /health 从 5ms 拖到 18.9s）。
_PREVIEW: dict = {"ts": 0.0, "rep": None}
_PREVIEW_TTL = 30.0
_PREVIEW_TASK = None


async def _refresh_preview() -> None:
    global _PREVIEW_TASK
    try:
        rep = await run_checks(deep=False, persist=False, trigger="manual")
        _PREVIEW["ts"], _PREVIEW["rep"] = time.time(), rep
    except Exception:  # noqa: BLE001
        pass
    finally:
        _PREVIEW_TASK = None


async def get_preview(*, trigger: str = "manual", force: bool = False) -> dict:
    """取预览：有旧结果立即返回（披露 age）；过期则后台刷新；仅首次无结果才同步跑一次。

    force=True：**同步重跑并覆盖缓存**。只给"刚改完规则/配置，需要立刻看到效果"的显式操作使用
    （否则会出现"规则已解除、列表还挂着已静默标签"的假象）。
    """
    global _PREVIEW_TASK
    rep = _PREVIEW.get("rep")
    if rep is None or force:
        rep = await run_checks(deep=False, persist=False, trigger=trigger)
        _PREVIEW["ts"], _PREVIEW["rep"] = time.time(), rep
        return rep
    age = time.time() - float(_PREVIEW.get("ts") or 0)
    if age > _PREVIEW_TTL and _PREVIEW_TASK is None:
        _PREVIEW_TASK = asyncio.create_task(_refresh_preview())
    out = dict(rep)
    out["stale_age_s"] = int(age)
    return out


def format_report(rep: dict) -> str:
    """人类可读（CLI 用）。"""
    head = f"== 巡检 {rep['ts']}（{rep['mode']}{'·deep' if rep.get('deep') else ''}） =="
    lines = [head, f"检查项 {len(rep['checks_run'])} 个 ｜ 问题 {rep['counts']['total']} "
                   f"(high {rep['counts']['high']} / medium {rep['counts']['medium']} / low {rep['counts']['low']})"]
    if not rep["issues"]:
        lines.append("[OK] 无异常")
    for i in rep["issues"]:
        flag = {"high": "[HIGH]", "medium": "[WARN]", "low": "[INFO]"}.get(i.get("severity"), "[?]")
        extra = f" → {i['action']}" if i.get("action") else ""
        lines.append(f"{flag} [{i['scope']}/{i['kind']}] {i.get('subject') or ''} {i.get('detail') or ''}{extra}".strip())
    return "\n".join(lines)

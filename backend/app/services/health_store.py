# -*- coding: utf-8 -*-
"""健康巡检的持久化层（后台列表记录 + 自动调度配置的唯一真源）。

职责（与 app/services/platform_health.py 配套）：
  · health_runs  ：每次巡检一行（时间/触发方/模式/红绿黄状态/各级计数/耗时/issues 全量 JSON）
  · health_settings：手自一体配置（是否自动、是否自动修复、间隔分钟、禁用检查项）

为什么单独一层：巡检结果要能在后台「列表信息记录好」（历史可追溯、可统计趋势），
而配置要能被 API（页面开关）、scheduler（自动循环）、CLI 三方共用同一份真源。

存储选型：直接复用 web3d.db（sqlite3），与 platform_health._fix_* 的写库方式一致；
所有写操作短事务 + timeout，避免与业务侧 SQLAlchemy 连接长时间争锁。表结构幂等创建。
"""
import json
import logging
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

# 自动调度默认值（默认关闭 = 与今天行为一致，零影响；开启后才周期性巡检/自修）
DEFAULT_SETTINGS = {
    "enabled": False,       # 自动巡检总开关
    "auto_fix": False,      # 自动修复（仅对 fixable 项；有建造进程时服务类仍跳过）
    # ★ 2026-11-06（#81 分阶段放开）：允许自愈的**插件名白名单**；空列表 = 所有 fixable 都允许。
    #   为什么要它：目前只有 services（拉起掉线服务）和 task_consistency（改任务记录）会动手，
    #   两者爆炸半径差一个量级。用户口径是"先只开 services"，用白名单而不是改 fixable 标志，
    #   这样后台手动 /health/fix 仍可按需修任务记录，自动巡检却只碰服务。
    "fix_plugins": [],
    "interval_min": 30,     # 自动巡检间隔（分钟）
    "deep": False,          # 自动巡检是否含深度检查（tsc，慢）
    "scope": "",            # 自动巡检范围：''=全局；否则只跑该域(scope) —— 支持"局部针对"
    "disabled_checks": [],  # 禁用（不参与自动巡检）的检查项名
}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS health_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts             TEXT NOT NULL,
  trigger_by     TEXT DEFAULT 'manual',   -- manual | auto | cli
  mode           TEXT DEFAULT 'dry-run',  -- dry-run | fix
  deep           INTEGER DEFAULT 0,
  status         TEXT DEFAULT 'green',    -- green | yellow | red
  total          INTEGER DEFAULT 0,
  high           INTEGER DEFAULT 0,
  medium         INTEGER DEFAULT 0,
  low            INTEGER DEFAULT 0,
  fixed          INTEGER DEFAULT 0,
  duration_ms    INTEGER DEFAULT 0,
  scopes         TEXT DEFAULT '[]',       -- 本次覆盖的 scope 列表 JSON
  issues_json    TEXT DEFAULT '[]',       -- 全量问题 JSON（供详情回看）
  created_at     TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_health_runs_ts ON health_runs(ts);

CREATE TABLE IF NOT EXISTS health_settings (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  enabled         INTEGER DEFAULT 0,
  auto_fix        INTEGER DEFAULT 0,
  interval_min    INTEGER DEFAULT 30,
  deep            INTEGER DEFAULT 0,
  scope           TEXT DEFAULT '',
  disabled_checks TEXT DEFAULT '[]',
  fix_plugins     TEXT DEFAULT '[]',
  updated_at      TEXT
);
"""

_initialized = False


def _conn(ro: bool = False) -> sqlite3.Connection:
    if ro and DB.is_file():
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=8)
    else:
        c = sqlite3.connect(str(DB), timeout=10)
    c.row_factory = sqlite3.Row
    return c


def init() -> bool:
    """幂等建表 + 写入默认设置行。返回是否可用（DB 不存在则 False，不抛异常）。"""
    global _initialized
    if _initialized:
        return True
    if not DB.is_file():
        return False
    try:
        c = _conn()
        try:
            c.executescript(_SCHEMA)
            # 迁移：老库 health_settings 无 scope 列时补上（幂等，忽略"已存在"错误）
            try:
                cols = {r["name"] for r in c.execute("PRAGMA table_info(health_settings)")}
                if "scope" not in cols:
                    c.execute("ALTER TABLE health_settings ADD COLUMN scope TEXT DEFAULT ''")
                if "fix_plugins" not in cols:
                    c.execute("ALTER TABLE health_settings ADD COLUMN fix_plugins TEXT DEFAULT '[]'")
            except Exception as _e:  # noqa: BLE001
                # 只吞"列已存在"这一种预期情况；其它失败（表被锁、权限、库损坏）必须留痕，
                # 否则 scope 列缺失会让「巡检范围」设置静默不生效。行为不变：仍然不抛出。
                if "duplicate column name" not in str(_e).lower():
                    logger.warning(f"[health] health_settings 补 scope 列失败（巡检范围设置可能不生效）: "
                                   f"{type(_e).__name__}: {_e}")
            c.execute(
                "INSERT OR IGNORE INTO health_settings"
                "(id, enabled, auto_fix, interval_min, deep, scope, disabled_checks, updated_at)"
                " VALUES(1, 0, 0, 30, 0, '', '[]', ?)",
                (datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"),),
            )
            c.commit()
        finally:
            c.close()
        _initialized = True
        return True
    except Exception as _e:  # noqa: BLE001 —— 持久化不可用绝不能拖垮巡检本身
        # 但这里返回 False 会让 init() 的所有调用方（save_run/get_settings/set_settings）
        # **提前短路**，巡检历史与配置读写整体静默失效却毫无痕迹 ⇒ 必须留痕。
        logger.warning(f"[health] 巡检持久化层初始化失败（历史记录/配置读写本次不生效）: "
                       f"{type(_e).__name__}: {_e}")
        return False


def save_run(rep: dict, trigger_by: str = "manual", duration_ms: int = 0) -> Optional[int]:
    """把一次 run_checks 的结果落库，返回新行 id（失败返回 None，绝不抛）。"""
    if not init():
        return None
    counts = rep.get("counts") or {}
    scopes = sorted({i.get("scope") for i in (rep.get("issues") or []) if i.get("scope")})
    # ★ 2026-11-04（审核真实性）："已修"只记**复核确认生效**的数量，绝不用"有 action 的条数"冒充——
    #   后者会把 dry-run 的"将拉起/将标 failed"意图、以及 FIX-FAIL(命令发了但未确认生效)都算成已修，
    #   导致历史页在"只读"行或失败修复上显示"已修 N"，是在说谎。以 fix_report.verified 为准。
    _fr = rep.get("fix_report") or {}
    fixed = int(_fr.get("verified") or 0)
    try:
        c = _conn()
        try:
            cur = c.execute(
                "INSERT INTO health_runs(ts, trigger_by, mode, deep, status, total, high,"
                " medium, low, fixed, duration_ms, scopes, issues_json)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    rep.get("ts") or time.strftime("%Y-%m-%d %H:%M:%S"),
                    trigger_by, rep.get("mode") or "dry-run", 1 if rep.get("deep") else 0,
                    rep.get("status") or "green",
                    int(counts.get("total") or 0), int(counts.get("high") or 0),
                    int(counts.get("medium") or 0), int(counts.get("low") or 0),
                    fixed, int(duration_ms or 0),
                    json.dumps(scopes, ensure_ascii=False),
                    json.dumps(rep.get("issues") or [], ensure_ascii=False),
                ),
            )
            c.commit()
            # 只保留最近 500 条，防止无限增长
            c.execute("DELETE FROM health_runs WHERE id NOT IN "
                      "(SELECT id FROM health_runs ORDER BY id DESC LIMIT 500)")
            c.commit()
            return int(cur.lastrowid)
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return None


def list_runs(limit: int = 50) -> list:
    """运行历史（最新在前）。issues_json 摘要不展开，避免列表过大。"""
    if not init():
        return []
    n = max(1, min(int(limit or 50), 500))
    try:
        c = _conn(ro=True)
        try:
            rows = []
            for r in c.execute(
                "SELECT id, ts, trigger_by, mode, deep, status, total, high, medium, low,"
                " fixed, duration_ms, scopes FROM health_runs ORDER BY id DESC LIMIT ?", (n,)):
                d = dict(r)
                d["scopes"] = _safe_json(d.get("scopes"), [])
                rows.append(d)
            return rows
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def get_run(run_id: int) -> Optional[dict]:
    """单次运行详情（含全量 issues）。"""
    if not init():
        return None
    try:
        c = _conn(ro=True)
        try:
            r = c.execute("SELECT * FROM health_runs WHERE id=?", (int(run_id),)).fetchone()
            if not r:
                return None
            d = dict(r)
            d["scopes"] = _safe_json(d.get("scopes"), [])
            d["issues"] = _safe_json(d.get("issues_json"), [])
            d.pop("issues_json", None)
            return d
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return None


def get_settings() -> dict:
    """读取配置（缺失/DB 不可用 → 返回默认，保证调用方永远拿到完整字段）。"""
    out = dict(DEFAULT_SETTINGS)
    if not init():
        return out
    try:
        c = _conn(ro=True)
        try:
            r = c.execute("SELECT * FROM health_settings WHERE id=1").fetchone()
            if r:
                out["enabled"] = bool(r["enabled"])
                out["auto_fix"] = bool(r["auto_fix"])
                out["interval_min"] = int(r["interval_min"] or 30)
                out["deep"] = bool(r["deep"])
                out["scope"] = (r["scope"] or "") if "scope" in r.keys() else ""
                out["disabled_checks"] = _safe_json(r["disabled_checks"], [])
                out["fix_plugins"] = _safe_json(r["fix_plugins"], []) if "fix_plugins" in r.keys() else []
                out["updated_at"] = r["updated_at"]
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        # ★ 静默返回默认值会让"开关没生效/巡检没跑"完全看不出来 ⇒ 必须留痕（行为不变）
        logger.warning(f"[health] 读取 health_settings 失败，回退默认配置: {type(e).__name__}: {e}")
    return out


def set_settings(patch: dict) -> dict:
    """部分更新配置（只接受白名单字段），返回最新完整配置。"""
    if not init():
        return get_settings()
    cur = get_settings()
    enabled = bool(patch.get("enabled", cur["enabled"]))
    auto_fix = bool(patch.get("auto_fix", cur["auto_fix"]))
    try:
        interval = int(patch.get("interval_min", cur["interval_min"]))
    except (TypeError, ValueError):
        interval = cur["interval_min"]
    interval = max(1, min(interval, 24 * 60))
    deep = bool(patch.get("deep", cur["deep"]))
    scope = str(patch.get("scope", cur.get("scope", "")) or "")
    disabled = patch.get("disabled_checks", cur["disabled_checks"])
    if not isinstance(disabled, list):
        disabled = cur["disabled_checks"]
    disabled = [str(x) for x in disabled]
    fixp = patch.get("fix_plugins", cur.get("fix_plugins", []))
    if not isinstance(fixp, list):
        fixp = cur.get("fix_plugins", [])
    fixp = [str(x) for x in fixp]
    try:
        c = _conn()
        try:
            c.execute(
                "UPDATE health_settings SET enabled=?, auto_fix=?, interval_min=?, deep=?,"
                " scope=?, disabled_checks=?, fix_plugins=?, updated_at=? WHERE id=1",
                (1 if enabled else 0, 1 if auto_fix else 0, interval, 1 if deep else 0,
                 scope, json.dumps(disabled, ensure_ascii=False),
                 json.dumps(fixp, ensure_ascii=False),
                 datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")),
            )
            c.commit()
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        # ★ 保存失败却返回"读回来的值" ⇒ 界面显示成功、实际没落库（开关/自动修复会骗人）
        logger.error(f"[health] 保存 health_settings 失败（本次改动未落库）: {type(e).__name__}: {e}")
    return get_settings()


def last_auto_ts() -> Optional[str]:
    """最近一次自动巡检的时间（scheduler 用来判断是否到点）。"""
    if not init():
        return None
    try:
        c = _conn(ro=True)
        try:
            r = c.execute("SELECT ts FROM health_runs WHERE trigger_by='auto'"
                          " ORDER BY id DESC LIMIT 1").fetchone()
            return r["ts"] if r else None
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return None


def _safe_json(raw, default):
    try:
        v = json.loads(raw) if isinstance(raw, str) else raw
        return v if isinstance(v, type(default)) else default
    except Exception:  # noqa: BLE001
        return default

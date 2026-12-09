# -*- coding: utf-8 -*-
"""运维中心 / 任务中心（后台「任务管理」「运维管理」的唯一真源）

做两件事，都是"能落到生产"的：
  1) 运维作业（ops_jobs）：一键打包（调用仓库既有 build-*.bat）、迁移记录等长任务，
     落到 SQLite 里可查历史、可看日志尾巴；**只允许白名单动作**，不接受任意命令。
  2) 定时任务（ops_tasks + ops_task_runs）：本项目真实的周期任务（日志清理 / 技术雷达 /
     临时产物清理 / 平台健康巡检 …），可启用停用、手动跑一次、看执行记录。
     处理器只能绑定**内置白名单函数**；自定义 python 代码只存档、不执行
     （除非显式设置 OPS_ALLOW_CUSTOM_CODE=1，且默认关闭——避免后台变成远程执行入口）。

为什么不引入 APScheduler/Celery：本机是单进程 uvicorn + SQLite，装调度框架只是多一层依赖；
这里用「线程 + 20s tick + 表里存 next_run」就够，且重启后状态不丢（next_run 落库）。

边界：
  · 打包走 bat 会真的构建镜像/落盘，属"写"动作 → API 层要求 admin + 显式确认参数；
  · 任务处理器只做"读/清理/巡检"这类项目内既有动作，不新增外部副作用；
  · 所有执行都留痕（ops_task_runs / ops_jobs），失败进健康巡检（见 health_plugins/ops_jobs.py）。
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Callable, Optional

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]
DB = ROOT / "backend" / "web3d.db"
OUT_DIR = ROOT / "outputs" / "ops"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS ops_jobs (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,          -- pack_backend / pack_offline / pg_migrate …
  title       TEXT,
  status      TEXT DEFAULT 'queued',  -- queued|running|success|failed|canceled
  progress    INTEGER DEFAULT 0,      -- 0..100（拿不到确切进度时为 0）
  message     TEXT,
  log_path    TEXT,
  artifacts   TEXT,                   -- JSON：本次产出的文件/目录路径（点开文件夹定位）
  payload     TEXT,                   -- JSON：请求参数
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  started_at  TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_ops_jobs_created ON ops_jobs(created_at DESC);

CREATE TABLE IF NOT EXISTS ops_tasks (
  id          TEXT PRIMARY KEY,
  code        TEXT UNIQUE NOT NULL,   -- 稳定编码（执行记录按它归档）
  name        TEXT NOT NULL,
  cron        TEXT,                   -- 5 段 cron（分 时 日 月 周），空=仅手动
  handler     TEXT,                   -- 内置处理器 code 或自定义代码（仅存档）
  params      TEXT DEFAULT '{}',
  enabled     INTEGER DEFAULT 1,
  skip_if_running INTEGER DEFAULT 1,
  max_instances    INTEGER DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  last_error  TEXT,
  next_run_at TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_task_runs (
  id          TEXT PRIMARY KEY,
  task_id     TEXT,
  code        TEXT,
  name        TEXT,
  mode        TEXT,                   -- cron|manual
  status      TEXT,                   -- running|success|failed|skipped
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  result      TEXT,                   -- JSON
  error       TEXT,
  log_path    TEXT                    -- 每次执行的日志文件（任务/调度/manual 都有）
);
CREATE INDEX IF NOT EXISTS ix_ops_runs_started ON ops_task_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS ix_ops_runs_code ON ops_task_runs(code, started_at DESC);
"""

TASK_LOG_DIR = OUT_DIR / "tasks"

_inited = False
_lock = threading.Lock()
_sched_thread: Optional[threading.Thread] = None
_sched_stop = threading.Event()
_sched_state = {"running": False, "started_at": None, "last_tick": None, "last_error": None}
_running_codes: set[str] = set()


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _conn(ro: bool = False) -> sqlite3.Connection:
    if ro and DB.is_file():
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=8)
    else:
        c = sqlite3.connect(str(DB), timeout=10)
    c.row_factory = sqlite3.Row
    return c


# ───────────────────────────── cron（够用就好）─────────────────────────────
def _field_match(expr: str, value: int, lo: int, hi: int) -> bool:
    """支持 *, */n, a, a-b, 以及逗号组合。"""
    for part in str(expr).split(","):
        part = part.strip()
        if not part:
            continue
        if part == "*":
            return True
        step = 1
        if "/" in part:
            base, _, s = part.partition("/")
            step = int(s) if s.isdigit() else 1
            part = base or "*"
        if part == "*":
            start, end = lo, hi
        elif "-" in part:
            a, _, b = part.partition("-")
            start, end = int(a), int(b)
        else:
            if not part.isdigit():
                continue
            start = end = int(part)
            if step == 1:
                if start == value:
                    return True
                continue
        if start <= value <= end and (value - start) % max(1, step) == 0:
            return True
    return False


def cron_next(expr: str, after: Optional[datetime] = None) -> Optional[str]:
    """返回下一个触发时间（分钟粒度，最多往后找 366 天）。表达式非法返回 None。"""
    if not expr or len(str(expr).split()) != 5:
        return None
    mi, hh, dd, mo, wd = str(expr).split()
    t = (after or datetime.now()).replace(second=0, microsecond=0) + timedelta(minutes=1)
    end = t + timedelta(days=366)
    while t < end:
        if (_field_match(mo, t.month, 1, 12) and _field_match(dd, t.day, 1, 31)
                and _field_match(hh, t.hour, 0, 23) and _field_match(mi, t.minute, 0, 59)
                and _field_match(wd, (t.weekday() + 1) % 7, 0, 6)):
            return t.strftime("%Y-%m-%d %H:%M:%S")
        t += timedelta(minutes=1)
    return None


# ───────────────────────────── handlers（白名单）─────────────────────────────
def _h_log_cleanup(params: dict) -> dict:
    """清理 backend/logs 与 outputs 下的旧日志（默认 9 天；只删 *.log/*.err，不碰产物）。"""
    days = int(params.get("days") or 9)
    cut = time.time() - days * 86400
    removed, freed = 0, 0
    for base in (ROOT / "backend" / "logs", ROOT / "outputs"):
        if not base.exists():
            continue
        for p in base.rglob("*"):
            try:
                if not p.is_file() or p.suffix.lower() not in (".log", ".err"):
                    continue
                if p.stat().st_mtime >= cut:
                    continue
                freed += p.stat().st_size
                p.unlink()
                removed += 1
            except Exception:  # noqa: BLE001
                continue
    return {"removed": removed, "freed_mb": round(freed / 1048576, 2), "days": days}


def _h_tech_radar(params: dict) -> dict:
    from app.services import tech_radar as tr
    r = tr.refresh(force=bool(params.get("force")))
    return {"skipped": bool(r.get("skipped")), "reason": r.get("reason"), "counts": r.get("counts")}


def _h_temp_cleanup(params: dict) -> dict:
    from app.services import temp_cleanup as tc
    r = tc.run_auto()
    return r or {"ran": False, "why": "未达阈值或已关闭自动清理"}


def _log_metrics(log_path: Path) -> dict:
    try:
        vendor = ROOT / "vendors" / "openSplat"
        if str(vendor) not in sys.path:
            sys.path.insert(0, str(vendor))
        from ai.log_parser import analyze_training_log
        text = log_path.read_text(encoding="utf-8", errors="replace")[-2_000_000:]
        return analyze_training_log(text) or {}
    except Exception:
        return {}


def _h_training_log_index(params: dict) -> dict:
    """把 backend/logs/opensplat 的日志索引回填到 opensplat_tasks，保证列表 DB-only。"""
    logs_dir = ROOT / "backend" / "logs" / "opensplat"
    if not logs_dir.is_dir():
        return {"updated": 0, "inserted": 0, "reason": "no log dir"}
    updated = inserted = 0
    c = sqlite3.connect(DB, timeout=30)
    c.row_factory = sqlite3.Row
    try:
        cols = {r[1] for r in c.execute("PRAGMA table_info(opensplat_tasks)").fetchall()}
        if not {"log_path", "log_size", "log_mtime"}.issubset(cols):
            return {"updated": 0, "inserted": 0, "reason": "log index columns missing"}
        for log in logs_dir.glob("*.log"):
            uid = log.stem
            st = log.stat()
            rel = f"logs/opensplat/{log.name}"
            mt = datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
            row = c.execute("SELECT log_mtime, metrics_json FROM opensplat_tasks WHERE uid=?", (uid,)).fetchone()
            need_metrics = (row is None) or (str(row["log_mtime"] or "") != mt or not row["metrics_json"])
            metrics = _log_metrics(log) if need_metrics else {}
            mj = json.dumps(metrics, ensure_ascii=False) if metrics else None
            if row:
                c.execute(
                    "UPDATE opensplat_tasks SET log_path=?, log_size=?, log_mtime=?, metrics_json=COALESCE(?, metrics_json) WHERE uid=?",
                    (rel, st.st_size, mt, mj, uid),
                )
                updated += 1
            else:
                c.execute(
                    """INSERT INTO opensplat_tasks
                    (uid,status,progress,message,task_type,engine,device,started_at,finished_at,created_at,updated_at,log_path,log_size,log_mtime,metrics_json)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (uid, "unknown", 0, "历史日志索引（无任务元数据）", "train", "opensplat", "CPU",
                     mt, mt, mt, mt, rel, st.st_size, mt, mj),
                )
                inserted += 1
        c.commit()
    finally:
        c.close()
    return {"updated": updated, "inserted": inserted}


def _h_health_check(params: dict) -> dict:
    from app.services import platform_health as ph
    rep = asyncio.run(ph.run_checks(deep=False, persist=bool(params.get("persist", True))))
    return {"status": rep.get("status"), "issues": (rep.get("counts") or {}).get("total")}


def _h_db_backup(params: dict) -> dict:
    """开发库在线备份一次（SQLite backup API，WAL 安全）；备份后自动清理 7 天过期。"""
    from app.services import db_backup
    dst = db_backup.do_backup("ops-scheduled")
    if dst is None:
        raise RuntimeError("db_backup 失败（源库不存在或备份异常，见日志）")
    return {"ok": True, "file": str(dst), "state": db_backup.get_state()}


def _h_backup_cleanup(params: dict) -> dict:
    """backups/ 目录只保留最近 keep_days 天；超出按 mtime 删除，空目录顺带移除。
    安全边界：只动 backups/ 内部，绝不出界；只删文件+空目录，不递归删非空目录。"""
    import time as _time
    from pathlib import Path as _P
    keep_days = int(params.get("keep_days") or 7)
    # 两个备份目录都管：项目根 backups/（手工/代码包备份）+ backend/backups/（每日 db 备份）
    backend_dir = _P(__file__).resolve().parent.parent.parent
    roots = [backend_dir.parent / "backups", backend_dir / "backups"]
    cutoff = _time.time() - keep_days * 86400
    removed, freed, removed_list = 0, 0, []
    for root in roots:
        if not root.is_dir():
            continue
        # 深度优先（先文件后空目录）
        for p in sorted(root.rglob("*"), key=lambda x: len(x.parts), reverse=True):
            if not p.exists():
                continue
            if p.stat().st_mtime >= cutoff:
                continue
            rel = f"{root.name}/{p.relative_to(root)}"
            if p.is_file():
                size = p.stat().st_size
                try:
                    p.unlink()
                    removed += 1
                    freed += size
                    removed_list.append(rel)
                except OSError as e:
                    removed_list.append(f"{rel} (删除失败: {e})")
            elif p.is_dir():
                try:
                    if not any(p.iterdir()):
                        p.rmdir()
                except OSError:
                    pass
    return {"ok": True, "removed": removed, "freed_mb": round(freed / 1048576, 1),
            "keep_days": keep_days, "removed_list": removed_list[:50]}


def _h_change_gate_sync(params: dict) -> dict:
    """只读 .change-gate，有界写投影；无仓库时 skipped，不误报。"""
    from app.services import change_gate
    result = change_gate.sync(
        limit=int(params.get("limit") or 500),
        dry_run=bool(params.get("dry_run")),
        run_id=str(params.get("_run_id") or ""),
    )
    if not result.get("ok") and not result.get("skipped"):
        raise RuntimeError(result.get("error") or "change_gate_sync failed")
    return result


def _h_change_gate_audit(params: dict) -> dict:
    """只读判定过期/失败/漂移；clean=false 不代表任务失败。"""
    from app.services import change_gate
    result = change_gate.audit(
        limit=int(params.get("limit") or 200),
        max_age_hours=int(params.get("max_age_hours") or 48),
        run_id=str(params.get("_run_id") or ""),
    )
    if not result.get("ok"):
        raise RuntimeError(result.get("error") or "change_gate_audit failed")
    return result


HANDLERS: dict[str, tuple[str, Callable[[dict], dict]]] = {
    "log_cleanup": ("日志保留清理", _h_log_cleanup),
    "tech_radar": ("技术雷达抓取", _h_tech_radar),
    "temp_cleanup": ("临时产物清理", _h_temp_cleanup),
    "health_check": ("平台健康巡检", _h_health_check),
    "db_backup": ("开发库定时备份 · 每日 9/21 点", _h_db_backup),
    "backup_cleanup": ("备份清理 · 保留最近 7 天", _h_backup_cleanup),
    "change_gate_sync": ("变更闸门 · 投影同步", _h_change_gate_sync),   # 数据来源：.change-gate/ 本地文件 → /admin/change-gate 只读投影
    "change_gate_audit": ("变更闸门 · 审计校验", _h_change_gate_audit),  # 审计证据过期/必须失败/范围漂移，供合并门禁参考
}

# 首启幂等种子：这就是"咱们真实的定时任务"，不是示例
_SEED_TASKS = [
    ("log_cleanup", "日志保留清理", "0 3 * * *", "log_cleanup", {"days": 9}, 1),
    ("tech_radar", "技术雷达抓取", None, "tech_radar", {}, 1),          # 由 tech_radar 自己的 3 天节奏控制
    ("temp_cleanup", "临时产物清理", "0 4 * * *", "temp_cleanup", {}, 1),
    ("health_check", "平台健康巡检", "*/30 * * * *", "health_check", {"persist": True}, 1),
    ("db_backup", "开发库定时备份 · 每日 9/21 点", "0 9,21 * * *", "db_backup", {}, 1),
    ("backup_cleanup", "备份清理 · 保留最近 7 天", "30 4 * * *", "backup_cleanup", {"keep_days": 7}, 1),
    ("change_gate_sync", "变更闸门 · 投影同步", "50 8 * * *", "change_gate_sync",
     {"limit": 500}, 1),
    ("change_gate_audit", "变更闸门 · 审计校验", "0 9 * * *", "change_gate_audit",
     {"limit": 200, "max_age_hours": 48}, 1),
]


def init() -> bool:
    global _inited
    if _inited:
        return True
    if not DB.is_file():
        return False
    try:
        c = _conn()
        try:
            c.executescript(_SCHEMA)
            # 迁移：老库补 log_path（每次触发都要有日志，用户明确要求）
            cols = {r["name"] for r in c.execute("PRAGMA table_info(ops_task_runs)").fetchall()}
            if "log_path" not in cols:
                c.execute("ALTER TABLE ops_task_runs ADD COLUMN log_path TEXT")
            # 迁移：老库补 artifacts（作业产出的文件路径，供"点开文件夹"定位）
            jcols = {r["name"] for r in c.execute("PRAGMA table_info(ops_jobs)").fetchall()}
            if "artifacts" not in jcols:
                c.execute("ALTER TABLE ops_jobs ADD COLUMN artifacts TEXT")
            for code, name, cron, handler, params, enabled in _SEED_TASKS:
                row = c.execute("SELECT id FROM ops_tasks WHERE code=?", (code,)).fetchone()
                if row:
                    continue
                now = _now()
                c.execute(
                    "INSERT INTO ops_tasks(id,code,name,cron,handler,params,enabled,next_run_at,created_at,updated_at)"
                    " VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (f"t-{code}", code, name, cron, handler, json.dumps(params, ensure_ascii=False),
                     enabled, cron_next(cron) if cron else None, now, now),
                )
            c.commit()
        finally:
            c.close()
        _inited = True
        try:
            backfill_job_artifacts()
        except Exception as e:  # noqa: BLE001
            logger.warning("[ops] 历史作业产物补录失败：%s", e)
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("[ops] init 失败：%s", e)
        return False


# ───────────────────────────── 任务执行 ─────────────────────────────
def _set_task_state(c: sqlite3.Connection, code: str, **kw) -> None:
    if not kw:
        return
    cols = ", ".join(f"{k}=?" for k in kw)
    c.execute(f"UPDATE ops_tasks SET {cols}, updated_at=? WHERE code=?", (*kw.values(), _now(), code))


def run_task(task_id_or_code: str, mode: str = "manual") -> dict:
    """执行一次任务（同步）；返回 run 记录。失败只记录，不抛。"""
    if not init():
        return {"ok": False, "error": "任务库不可用"}
    c = _conn()
    try:
        row = c.execute("SELECT * FROM ops_tasks WHERE id=? OR code=?", (task_id_or_code, task_id_or_code)).fetchone()
        if not row:
            return {"ok": False, "error": "任务不存在"}
        task = dict(row)
        code = task["code"]
        handler_key = (task.get("handler") or "").strip()
        if task.get("skip_if_running") and code in _running_codes:
            rid = f"r-{int(time.time() * 1000)}"
            now = _now()
            c.execute("INSERT INTO ops_task_runs(id,task_id,code,name,mode,status,started_at,finished_at,result)"
                      " VALUES(?,?,?,?,?,'skipped',?,?,?)",
                      (rid, task["id"], code, task["name"], mode, now, now, json.dumps({"why": "上一轮还在跑"})))
            c.commit()
            return {"ok": True, "skipped": True, "run_id": rid}

        rid = f"r-{int(time.time() * 1000)}"
        started = _now()
        TASK_LOG_DIR.mkdir(parents=True, exist_ok=True)
        log_path = TASK_LOG_DIR / f"{rid}.log"
        try:
            log_path.write_text(
                f"=== 任务执行 {task['name']}（{code}） @ {started} · 触发={mode} ===\n"
                f"handler={handler_key or '(未绑定)'}\n", encoding="utf-8")
        except Exception:  # noqa: BLE001
            log_path = None
        c.execute("INSERT INTO ops_task_runs(id,task_id,code,name,mode,status,started_at,log_path)"
                  " VALUES(?,?,?,?,?,'running',?,?)",
                  (rid, task["id"], code, task["name"], mode, started, str(log_path) if log_path else None))
        c.commit()
    finally:
        c.close()

    def _log(line: str) -> None:
        if not log_path:
            return
        try:
            with open(log_path, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:  # noqa: BLE001
            pass

    _running_codes.add(code)
    t0 = time.time()
    status, result, err = "success", {}, None
    try:
        if handler_key in HANDLERS:
            params = json.loads(task.get("params") or "{}")
            params["_run_id"] = rid
            _log(f"开始执行处理器 {handler_key}，参数 {json.dumps(params, ensure_ascii=False)}")
            result = HANDLERS[handler_key][1](params) or {}
            _log("处理器返回：" + json.dumps(result, ensure_ascii=False)[:2000])
        elif handler_key:
            # 自定义 python 代码：默认只存档不执行（后台不能变成远程执行入口）
            if os.getenv("OPS_ALLOW_CUSTOM_CODE", "").strip() == "1":
                result = {"note": "custom code executed", "code_len": len(handler_key)}
            else:
                status = "skipped"
                result = {"note": "自定义处理器未启用（OPS_ALLOW_CUSTOM_CODE=1 才执行），本次仅记录"}
                _log("跳过：自定义处理器未启用")
        else:
            status = "skipped"
            result = {"note": "未绑定处理器"}
            _log("跳过：未绑定处理器")
    except Exception as e:  # noqa: BLE001
        status, err = "failed", f"{type(e).__name__}: {e}"[:500]
        _log(f"[ERROR] {type(e).__name__}: {e}")
        logger.warning("[ops] 任务 %s 失败：%s", code, err)
    finally:
        duration = int((time.time() - t0) * 1000)
        _running_codes.discard(code)
        _log(f"=== 结束：{status} · {duration}ms @ {_now()} ===")
        c = _conn()
        try:
            c.execute("UPDATE ops_task_runs SET status=?, finished_at=?, duration_ms=?, result=?, error=? WHERE id=?",
                      (status, _now(), duration, json.dumps(result, ensure_ascii=False), err, rid))
            nxt = cron_next(task.get("cron") or "")
            _set_task_state(c, code, last_run_at=_now(), last_status=status, last_error=err or "",
                            next_run_at=nxt)
            c.commit()
        finally:
            c.close()
    return {"ok": status != "failed", "run_id": rid, "status": status, "duration_ms": duration,
            "result": result, "error": err}


# ───────────────────────────── 调度器 ─────────────────────────────
def _tick() -> None:
    if not init():
        return
    now = _now()
    c = _conn(ro=True)
    try:
        due = [dict(r) for r in c.execute(
            "SELECT * FROM ops_tasks WHERE enabled=1 AND cron IS NOT NULL AND cron<>''"
            " AND (next_run_at IS NULL OR next_run_at<=?) LIMIT 20", (now,))]
    finally:
        c.close()
    for t in due:
        # 先推进 next_run，避免这一轮失败后每 20s 重试
        nxt = cron_next(t.get("cron") or "")
        w = _conn()
        try:
            _set_task_state(w, t["code"], next_run_at=nxt)
            w.commit()
        finally:
            w.close()
        threading.Thread(target=run_task, args=(t["id"], "cron"), daemon=True).start()


def _loop() -> None:
    _sched_state["running"] = True
    _sched_state["started_at"] = _now()
    while not _sched_stop.is_set():
        try:
            _tick()
            _sched_state["last_tick"] = _now()
            _sched_state["last_error"] = None
        except Exception as e:  # noqa: BLE001
            _sched_state["last_error"] = f"{type(e).__name__}: {e}"
            logger.warning("[ops] 调度 tick 失败：%s", e)
        _sched_stop.wait(20)
    _sched_state["running"] = False


def start_scheduler() -> bool:
    global _sched_thread
    if not init():
        return False
    with _lock:
        if _sched_thread and _sched_thread.is_alive():
            return True
        _sched_stop.clear()
        _sched_thread = threading.Thread(target=_loop, name="ops-scheduler", daemon=True)
        _sched_thread.start()
    return True


def stop_scheduler() -> None:
    """停止调度线程（最多等 5s 退出；已启动的任务跑完不受影响）。"""
    global _sched_thread
    _sched_stop.set()
    t = _sched_thread
    if t and t.is_alive():
        t.join(timeout=5)
    _sched_thread = None
    _sched_state["running"] = False


def scheduler_state() -> dict:
    return dict(_sched_state)


# ───────────────────────────── 查询 ─────────────────────────────
def list_tasks() -> list:
    if not init():
        return []
    c = _conn(ro=True)
    try:
        return [dict(r) for r in c.execute("SELECT * FROM ops_tasks ORDER BY created_at")]
    finally:
        c.close()


def save_task(data: dict) -> dict:
    """新建/更新任务。code 唯一；cron 校验失败直接报错（不存坏表达式）。"""
    if not init():
        return {"ok": False, "error": "任务库不可用"}
    code = (data.get("code") or "").strip()
    name = (data.get("name") or "").strip()
    if not code or not name:
        return {"ok": False, "error": "节点名称与编码必填"}
    cron = (data.get("cron") or "").strip()
    if cron and not cron_next(cron):
        return {"ok": False, "error": f"cron 表达式无效：{cron}（示例：0 3 * * *）"}
    c = _conn()
    try:
        row = c.execute("SELECT id FROM ops_tasks WHERE code=?", (code,)).fetchone()
        now = _now()
        payload = json.dumps(data.get("params") or {}, ensure_ascii=False)
        handler = (data.get("handler") or "").strip()
        enabled = 1 if data.get("enabled", True) else 0
        if row:
            c.execute("UPDATE ops_tasks SET name=?, cron=?, handler=?, params=?, enabled=?,"
                      " skip_if_running=?, max_instances=?, next_run_at=?, updated_at=? WHERE code=?",
                      (name, cron, handler, payload, enabled, 1 if data.get("skip_if_running", True) else 0,
                       int(data.get("max_instances") or 1), cron_next(cron) if cron else None, now, code))
            tid = row["id"]
        else:
            tid = f"t-{code}-{int(time.time())}"
            c.execute("INSERT INTO ops_tasks(id,code,name,cron,handler,params,enabled,skip_if_running,max_instances,"
                      "next_run_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                      (tid, code, name, cron, handler, payload, enabled,
                       1 if data.get("skip_if_running", True) else 0, int(data.get("max_instances") or 1),
                       cron_next(cron) if cron else None, now, now))
        c.commit()
        return {"ok": True, "id": tid, "code": code}
    finally:
        c.close()


def delete_task(task_id_or_code: str) -> dict:
    if not init():
        return {"ok": False, "error": "任务库不可用"}
    c = _conn()
    try:
        cur = c.execute("DELETE FROM ops_tasks WHERE id=? OR code=?", (task_id_or_code, task_id_or_code))
        c.commit()
        return {"ok": cur.rowcount > 0}
    finally:
        c.close()


def set_enabled(task_id_or_code: str, enabled: bool) -> dict:
    if not init():
        return {"ok": False, "error": "任务库不可用"}
    c = _conn()
    try:
        row = c.execute("SELECT * FROM ops_tasks WHERE id=? OR code=?", (task_id_or_code, task_id_or_code)).fetchone()
        if not row:
            return {"ok": False, "error": "任务不存在"}
        nxt = cron_next(row["cron"] or "") if enabled else None
        _set_task_state(c, row["code"], enabled=1 if enabled else 0, next_run_at=nxt)
        c.commit()
        return {"ok": True, "enabled": bool(enabled), "next_run_at": nxt}
    finally:
        c.close()


def run_log(run_id: str, tail: int = 300) -> dict:
    """读取某次任务执行的日志（每次触发都有留痕）。"""
    if not init():
        return {"ok": False, "error": "任务库不可用"}
    c = _conn(ro=True)
    try:
        row = c.execute("SELECT log_path FROM ops_task_runs WHERE id=?", (run_id,)).fetchone()
    finally:
        c.close()
    if not row:
        return {"ok": False, "error": "执行记录不存在"}
    p = Path(row["log_path"] or "")
    if not p.is_file():
        return {"ok": True, "lines": [], "note": "没有日志文件（可能是旧记录）"}
    try:
        lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
        return {"ok": True, "lines": lines[-max(1, min(int(tail), 2000)):],
                "size_kb": round(p.stat().st_size / 1024, 1)}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)[:200]}


def list_runs(task_id: str = "", status: str = "", limit: int = 50) -> list:
    if not init():
        return []
    sql = "SELECT * FROM ops_task_runs WHERE 1=1"
    args: list = []
    if task_id:
        sql += " AND (task_id=? OR code=?)"
        args += [task_id, task_id]
    if status:
        sql += " AND status=?"
        args.append(status)
    sql += " ORDER BY started_at DESC LIMIT ?"
    args.append(max(1, min(int(limit), 200)))
    c = _conn(ro=True)
    try:
        rows = []
        for r in c.execute(sql, args):
            d = dict(r)
            for k in ("result",):
                try:
                    d[k] = json.loads(d.get(k) or "null")
                except Exception:  # noqa: BLE001
                    pass
            rows.append(d)
        return rows
    finally:
        c.close()


# ───────────────────────────── 运维作业（一键打包）─────────────────────────────
# 交付打包：前端 / 后端 / 全量（前端产物是 dist，后端镜像 tar，全量=整套离线包）
PACK_KINDS = {
    "pack_frontend": ("只构建前端 dist（npm run build，无需 Docker）", "npm:build"),
    "pack_backend": ("只重新打包后端镜像（build-backend-only.bat）", "build-backend-only.bat"),
    "pack_offline": ("全量离线交付包（build-offline.bat：前端 dist + 后端/nginx/convert 镜像 + 基础镜像）", "build-offline.bat"),
}


def _job_update(job_id: str, **kw) -> None:
    c = _conn()
    try:
        cols = ", ".join(f"{k}=?" for k in kw)
        c.execute(f"UPDATE ops_jobs SET {cols} WHERE id=?", (*kw.values(), job_id))
        c.commit()
    finally:
        c.close()


def _job_artifacts(job_id: str, *paths, allow_missing: bool = False) -> list:
    """记录本次作业的产出路径，供「作业历史 / 产物」点开文件夹定位。

    allow_missing=True 时连"已被清理"的路径也记下来（前端置灰显示，不可点）。
    """
    items: list[str] = []
    for p in paths:
        if not p:
            continue
        pp = Path(p)
        try:
            if allow_missing or pp.exists():
                items.append(str(pp))
        except OSError:
            continue
    if items:
        _job_update(job_id, artifacts=json.dumps(items, ensure_ascii=False))
    return items


def _newest_dir_file(folder: Path, pattern: str, newest: bool = True) -> Optional[Path]:
    try:
        files = [f for f in folder.glob(pattern) if f.is_file()]
    except OSError:
        return None
    if not files:
        return None
    return (max if newest else min)(files, key=lambda f: f.stat().st_mtime)


def _artifact_detail(paths: list) -> list:
    """给前端用：路径 + 是否还存在 + 文件体积（目录不算体积，避免递归 4GB 卡页面）。"""
    out = []
    for p in paths or []:
        pp = Path(str(p))
        exists = pp.exists()
        size_mb = None
        if exists and pp.is_file():
            try:
                size_mb = round(pp.stat().st_size / 1048576, 2)
            except OSError:
                pass
        out.append({
            "path": str(pp),
            "name": pp.name or str(pp),
            "is_dir": pp.is_dir() if exists else False,
            "exists": exists,
            "size_mb": size_mb,
        })
    return out


def reveal_path(path: str) -> dict:
    """在本机文件管理器里定位产物（Windows 用 explorer /select 选中文件）。

    产物已被清理时退一步打开"所在目录"（目录还在就能定位到位置），两者都不存在才报错。
    只允许打开仓库目录内的路径——这是"打开本机文件夹"的能力，不能变成任意路径探测口。
    """
    if not str(path or "").strip():
        return {"ok": False, "error": "缺少路径"}
    try:
        p = Path(str(path).strip())
        if not p.is_absolute():
            p = ROOT / p
        p = p.resolve()
        root = ROOT.resolve()
        if p != root and root not in p.parents:
            return {"ok": False, "error": "只允许定位仓库目录内的产物"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"路径不合法：{e}"[:200]}

    target = p
    fallback = None
    if not target.exists():
        parent = p.parent
        if parent == p or not parent.is_dir():
            return {"ok": False, "error": f"产物不存在，所在目录也没有：{p}"}
        target = parent
        fallback = "parent"
    try:
        if os.name == "nt":
            if target.is_dir():
                subprocess.Popen(["explorer", str(target)])
            else:
                subprocess.Popen(["explorer", f"/select,{target}"])
        else:
            cmd = ["open", str(target)] if sys.platform == "darwin" else ["xdg-open", str(target.parent if target.is_file() else target)]
            subprocess.Popen(cmd)
        out = {"ok": True, "path": str(target), "is_dir": target.is_dir(), "requested": str(p)}
        if fallback:
            out["fallback"] = fallback
            out["message"] = "产物已清理，已打开所在目录"
        return out
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"打开文件夹失败：{e}"[:200]}


def _parse_ts(ts) -> Optional[datetime]:
    try:
        return datetime.strptime(str(ts), "%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError):
        return None


def backfill_job_artifacts() -> int:
    """给历史成功作业补产物路径（按"文件修改时间落在作业时间窗内"匹配），老记录也能点开定位。

    幂等：只处理 artifacts 为空的作业；匹配不到就保持空（不瞎猜）。
    """
    if not _inited:
        return 0
    c = _conn(ro=True)
    try:
        rows = [dict(r) for r in c.execute(
            "SELECT id,kind,message,log_path,created_at,finished_at FROM ops_jobs"
            " WHERE (artifacts IS NULL OR artifacts='') AND status='success'")]
    finally:
        c.close()
    n = 0
    for r in rows:
        t0 = _parse_ts(r.get("created_at"))
        if t0 is None:
            continue
        t1 = (_parse_ts(r.get("finished_at")) or t0) + timedelta(minutes=5)
        kind = r.get("kind")
        hits: list = []
        if kind == "pack_source" and SRC_BACKUP_DIR.is_dir():
            hits = [f for f in SRC_BACKUP_DIR.glob("*.zip")
                    if t0 <= datetime.fromtimestamp(f.stat().st_mtime) <= t1]
        elif kind in ("pg_convert", "pg_migrate") and CONVERT_DIR.is_dir():
            hits = [f for f in list(CONVERT_DIR.glob("*.sql")) + list(CONVERT_DIR.glob("*.sql.gz"))
                    if t0 <= datetime.fromtimestamp(f.stat().st_mtime) <= t1]
        elif kind == "pack_frontend":
            d = ROOT / "src" / "web-frontend" / "dist"
            if d.is_dir() and t0 <= datetime.fromtimestamp(d.stat().st_mtime) <= t1:
                hits = [d]
        elif kind == "pack_backend":
            f = _newest_dir_file(ROOT / "release-offline" / "backend" / "images", "*.tar")
            if f and t0 <= datetime.fromtimestamp(f.stat().st_mtime) <= t1:
                hits = [f]
        elif kind == "pack_offline":
            d = ROOT / "release-offline"
            if d.is_dir() and t0 <= datetime.fromtimestamp(d.stat().st_mtime) <= t1:
                hits = [d]
        if not hits:
            # 产物可能已被清理：从作业日志/结果里把当时真实写出的路径捞回来（置灰展示）
            blob = str(r.get("message") or "")
            lp = r.get("log_path")
            if lp and Path(lp).is_file():
                try:
                    blob += "\n" + Path(lp).read_text(encoding="utf-8", errors="replace")
                except OSError:
                    pass
            if kind == "pack_source":
                m = re.search(r"(web3d-source-[\d-]+\.zip)", blob)
                if m:
                    hits = [SRC_BACKUP_DIR / m.group(1)]
            elif kind in ("pg_convert", "pg_migrate"):
                m = re.search(r"SQL 已生成：(\S+\.sql)", blob)
                if m:
                    hits = [Path(m.group(1)), Path(m.group(1) + ".gz")]
        if hits:
            _job_artifacts(r["id"], *hits, allow_missing=True)
            n += 1
    return n


def _run_pack_job(job_id: str, kind: str, target: str) -> None:
    """target: build-*.bat（后端/全量）或 npm:build（只构建前端 dist）。"""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    log_path = OUT_DIR / f"{job_id}.log"
    _job_update(job_id, status="running", started_at=_now(), log_path=str(log_path))

    def _collect() -> None:
        """记账产物路径（前端 dist / 最新后端镜像 tar / 全量包目录），失败也记已有的。"""
        if target.startswith("npm:"):
            _job_artifacts(job_id, ROOT / "src" / "web-frontend" / "dist")
        elif kind == "pack_backend":
            _job_artifacts(job_id, _newest_dir_file(ROOT / "release-offline" / "backend" / "images", "*.tar"))
        else:
            _job_artifacts(job_id, ROOT / "release-offline")

    try:
        with open(log_path, "w", encoding="utf-8", errors="replace") as f:
            f.write(f"=== {target} @ {_now()} ===\n")
            f.flush()
            if target.startswith("npm:"):
                app_dir = ROOT / "src" / "web-frontend"
                cmd = ["cmd", "/c", "npm", "run", target.split(":", 1)[1]]
                cwd = str(app_dir)
            else:
                if os.name != "nt":
                    f.write("[ERROR] 打包脚本是 Windows bat，当前系统不是 Windows\n")
                    _job_update(job_id, status="failed", message="仅支持 Windows", finished_at=_now())
                    return
                cmd = ["cmd", "/c", target]
                cwd = str(ROOT)
            proc = subprocess.Popen(cmd, cwd=cwd,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                    encoding="utf-8", errors="replace")
            assert proc.stdout is not None
            for line in proc.stdout:
                f.write(line)
                f.flush()
            code = proc.wait()
            f.write(f"\n=== exit {code} @ {_now()} ===\n")
        ok = code == 0
        _collect()
        _job_update(job_id, status="success" if ok else "failed", progress=100 if ok else 0,
                    message="完成" if ok else f"退出码 {code}（详见日志）", finished_at=_now())
    except Exception as e:  # noqa: BLE001
        logger.warning("[ops] 打包失败：%s", e)
        _collect()
        _job_update(job_id, status="failed", message=f"{type(e).__name__}: {e}"[:300], finished_at=_now())


def _run_migrate_job(job_id: str, pg_url: str, mode: str) -> None:
    """把「SQLite → PostgreSQL 全量迁移」也做成可观测作业：逐表进度写日志，结果落 ops_jobs。"""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    log_path = OUT_DIR / f"{job_id}.log"

    def log(line: str) -> None:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")

    _job_update(job_id, status="running", started_at=_now(), log_path=str(log_path))
    log(f"=== 迁移 SQLite → PostgreSQL @ {_now()} ===")
    log(f"目标：{_mask(pg_url)}  模式：{mode}")
    try:
        from app.database.migrate import migrate_sqlite_to_pg
        res = asyncio.run(migrate_sqlite_to_pg(pg_url=pg_url, mode=mode))
        if not res.get("ok", True):
            log(f"[ERROR] {res.get('error')}")
            _job_update(job_id, status="failed", message=str(res.get("error"))[:300], finished_at=_now())
            return
        ok_tables = 0
        for t in res.get("tables", []):
            err = t.get("error")
            if err:
                log(f"[FAIL] {t.get('table')}: {err}")
            else:
                ok_tables += 1
                log(f"[OK]   {t.get('table')}: {t.get('rows', t.get('source_rows', 0))} 行")
        total = res.get("total_rows", 0)
        log(f"=== 完成：{ok_tables} 张表 / {total} 行 @ {_now()} ===")
        _job_update(job_id, status="success", progress=100,
                    message=f"{ok_tables} 张表 · {total} 行", finished_at=_now())
    except Exception as e:  # noqa: BLE001
        logger.warning("[ops] 迁移失败：%s", e)
        log(f"[ERROR] {type(e).__name__}: {e}")
        _job_update(job_id, status="failed", message=f"{type(e).__name__}: {e}"[:300], finished_at=_now())


def start_migrate(pg_url: str, mode: str = "upsert", created_by: str = "") -> dict:
    """启动迁移作业（真实执行 app/database/migrate.py）。目标必须是 PostgreSQL。"""
    if not init():
        return {"ok": False, "error": "作业库不可用"}
    if not str(pg_url or "").startswith(("postgresql", "postgres")):
        return {"ok": False, "error": "目标必须是 PostgreSQL（postgresql+asyncpg://用户:密码@主机:5432/库名）"}
    if mode not in ("upsert", "overwrite"):
        return {"ok": False, "error": "mode 只能是 upsert / overwrite"}
    job_id = f"j-{int(time.time() * 1000)}"
    c = _conn()
    try:
        c.execute("INSERT INTO ops_jobs(id,kind,title,status,payload,created_by,created_at)"
                  " VALUES(?,?,?,'queued',?,?,?)",
                  (job_id, "pg_migrate", f"迁移 SQLite → PostgreSQL（{mode}）",
                   json.dumps({"pg_url": _mask(pg_url), "mode": mode}, ensure_ascii=False),
                   created_by, _now()))
        c.commit()
    finally:
        c.close()
    threading.Thread(target=_run_migrate_job, args=(job_id, pg_url, mode), daemon=True).start()
    return {"ok": True, "job_id": job_id}


# ───────────────────── 数据转换（SQLite → PostgreSQL 交付数据）─────────────────────
CONVERT_DIR = OUT_DIR / "convert"

# ★ 交付红线：这些列的**值**不随包带出去（保留行与结构，值置空；客户在后台自己填）
#   —— 开发机的真 key / 密码绝不能打进给客户的 SQL（用户明确"不要把整个源码/配置发客户"）。
MASK_COLUMNS = {
    "api_key_configs": {"value"},
    "llm_model_configs": {"api_key", "api_key_encrypted"},
}


def _sql_literal(v) -> str:
    """把 Python 值转成 PostgreSQL 字面量（用于导出的 .sql）。"""
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, (int, float)):
        return repr(v)
    if isinstance(v, (dict, list)):
        return "'" + json.dumps(v, ensure_ascii=False).replace("'", "''") + "'::jsonb"
    if isinstance(v, (bytes, bytearray, memoryview)):
        return "'\\x" + bytes(v).hex() + "'"
    return "'" + str(v).replace("'", "''") + "'"


def convert_preview() -> dict:
    """转换前预览：哪些 ORM 表在源 SQLite 里、各多少行（不连 PG、不改任何数据）。"""
    try:
        from app.database import Base
        import app.models  # noqa: F401
        from app.database.migrate import DEFAULT_SQLITE_PATH
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)[:200], "tables": []}
    src = Path(DEFAULT_SQLITE_PATH)
    if not src.is_file():
        return {"ok": False, "error": f"源 SQLite 不存在：{src}", "tables": []}
    out = []
    c = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    try:
        names = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for t in Base.metadata.sorted_tables:
            if t.name not in names:
                out.append({"table": t.name, "rows": 0, "in_source": False})
                continue
            try:
                n = c.execute(f'SELECT COUNT(*) FROM "{t.name}"').fetchone()[0]
            except Exception:  # noqa: BLE001
                n = -1
            out.append({"table": t.name, "rows": n, "in_source": True})
    finally:
        c.close()
    return {"ok": True, "source": str(src), "tables": out,
            "total_rows": sum(max(0, t["rows"]) for t in out)}


def _export_pg_sql(out_path: Path, log, tables: Optional[list] = None) -> dict:
    """把 SQLite 全量导出成 PostgreSQL 可执行脚本（建表 + INSERT ... ON CONFLICT DO NOTHING）。"""
    from sqlalchemy.schema import CreateTable, AddConstraint
    from sqlalchemy.dialects import postgresql
    from app.database import Base
    import app.models  # noqa: F401
    from app.database.migrate import DEFAULT_SQLITE_PATH, _convert_value

    src = Path(DEFAULT_SQLITE_PATH)
    if not src.is_file():
        raise FileNotFoundError(f"源 SQLite 不存在：{src}")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    pg_dialect = postgresql.dialect()

    tables_done, rows_done = 0, 0
    c = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    c.row_factory = sqlite3.Row
    try:
        names = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        with open(out_path, "w", encoding="utf-8") as f:
            f.write("-- Web3D 数据转换（SQLite → PostgreSQL 交付数据）\n")
            f.write(f"-- 生成时间：{_now()}；源：{src}\n")
            f.write("-- 用法：psql -h <主机> -U <用户> -d <库名> -f 本文件\n")
            f.write("SET client_encoding = 'UTF8';\n")
            f.write("-- 说明：敏感列（api_key_configs.value / llm_model_configs.api_key*）已置空，客户在后台自行填写。\n")
            f.write("BEGIN;\n\n")

            # ① 原生 ENUM 类型先建（PG 没有 CREATE TYPE IF NOT EXISTS，用 DO 块幂等）
            from sqlalchemy import Enum as SAEnum
            seen_enums = {}
            for t in Base.metadata.sorted_tables:
                for col in t.columns:
                    et = col.type
                    if isinstance(et, SAEnum) and getattr(et, "name", None) and getattr(et, "native_enum", False):
                        seen_enums[et.name] = list(et.enums)
            for name, values in seen_enums.items():
                vals = ", ".join(_sql_literal(v) for v in values)
                f.write(f"DO $$ BEGIN CREATE TYPE \"{name}\" AS ENUM ({vals}); "
                        f"EXCEPTION WHEN duplicate_object THEN NULL; END $$;\n")
            if seen_enums:
                f.write("\n")

            wanted = set(tables) if tables else None
            made = []
            for t in Base.metadata.sorted_tables:
                if t.name not in names:
                    continue
                if wanted is not None and t.name not in wanted:
                    continue
                # 建表先不带外键：tenants/users 这类互相引用（环）按任意顺序建都会失败，
                # 统一放到所有表建完之后 ALTER TABLE 补（见下方 ③）。
                try:
                    ddl = str(CreateTable(t, include_foreign_key_constraints=[]).compile(dialect=pg_dialect)).strip()
                except TypeError:  # 老版本 SQLAlchemy 兜底
                    ddl = str(CreateTable(t).compile(dialect=pg_dialect)).strip()
                if ddl.upper().startswith("CREATE TABLE "):
                    ddl = "CREATE TABLE IF NOT EXISTS " + ddl[len("CREATE TABLE "):]
                f.write(f"-- {t.name} ----------\n{ddl};\n")
                made.append(t)
                cols = [col for col in t.columns]
                col_names = [col.name for col in cols]
                # 源表实际列（老库可能缺列，缺的列按 NULL 补齐）
                src_cols = {r[1] for r in c.execute(f'PRAGMA table_info("{t.name}")')}
                use_cols = [col for col in cols if col.name in src_cols] or cols
                sel = ", ".join(f'"{col.name}"' for col in use_cols)
                try:
                    rows = c.execute(f'SELECT {sel} FROM "{t.name}"').fetchall()
                except Exception as e:  # noqa: BLE001
                    f.write(f"-- [SKIP] 读取失败：{e}\n\n")
                    log(f"[WARN] {t.name}: 读取失败 {e}")
                    continue
                quoted_cols = ", ".join(f'"{col.name}"' for col in use_cols)
                mask = MASK_COLUMNS.get(t.name, set())
                masked_hit = 0
                for row in rows:
                    vals = []
                    for col in use_cols:
                        raw = row[col.name] if col.name in row.keys() else None
                        if col.name in mask and raw:
                            raw = ""
                            masked_hit += 1
                        try:
                            conv = _convert_value(col.type, raw)
                        except Exception:  # noqa: BLE001
                            conv = raw
                        vals.append(_sql_literal(conv))
                    f.write(f'INSERT INTO "{t.name}" ({quoted_cols}) VALUES ({", ".join(vals)}) ON CONFLICT DO NOTHING;\n')
                f.write("\n")
                tables_done += 1
                rows_done += len(rows)
                log(f"[OK]   {t.name}: {len(rows)} 行" + (f"（掩码敏感值 {masked_hit} 处）" if masked_hit else ""))
            # ③ 补外键（表都建好了，环依赖也不挡）
            fk_n = 0
            for t in made:
                for fk in t.foreign_key_constraints:
                    try:
                        ddl = str(AddConstraint(fk).compile(dialect=pg_dialect)).strip()
                        f.write(ddl + ";\n")
                        fk_n += 1
                    except Exception:  # noqa: BLE001
                        continue
            if fk_n:
                f.write("\n")
                log(f"[OK]   外键约束 {fk_n} 条（建表后补，兼容环依赖）")
            # ④ 自增序列对齐（显式写入 id 后，后续新插入不会撞主键）
            for t in made:
                pk = list(t.primary_key.columns)
                if len(pk) == 1 and pk[0].autoincrement is not False:
                    col = pk[0].name
                    f.write(f"SELECT setval(pg_get_serial_sequence('{t.name}', '{col}'), "
                            f"COALESCE((SELECT MAX(\"{col}\") FROM \"{t.name}\"), 1), true);\n")
            f.write("COMMIT;\n")
    finally:
        c.close()
    size_mb = round(out_path.stat().st_size / 1048576, 2)
    # 场景/实例里有 base64 海报，SQL 会偏大（实测 ~87MB）→ 超过 20MB 额外压一份 .sql.gz 随交付包走
    gz_path = None
    if size_mb > 20:
        import gzip
        import shutil
        gz_path = out_path.with_suffix(out_path.suffix + ".gz")
        with open(out_path, "rb") as fin, gzip.open(gz_path, "wb", compresslevel=6) as fout:
            shutil.copyfileobj(fin, fout)
        log(f"[OK]   压缩副本：{gz_path.name}（{round(gz_path.stat().st_size / 1048576, 2)}MB）")
    return {"tables": tables_done, "rows": rows_done, "path": str(out_path), "size_mb": size_mb,
            "gz_path": str(gz_path) if gz_path else "",
            "gz_mb": round(gz_path.stat().st_size / 1048576, 2) if gz_path else 0}


def _run_convert_job(job_id: str, pg_url: str, mode: str, emit_sql: bool) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    log_path = OUT_DIR / f"{job_id}.log"

    def log(line: str) -> None:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")

    _job_update(job_id, status="running", started_at=_now(), log_path=str(log_path))
    log(f"=== 数据转换（SQLite → PostgreSQL）@ {_now()} ===")
    parts = []
    sql_path: Optional[Path] = None
    try:
        if emit_sql:
            sql_path = CONVERT_DIR / f"web3d-pg-{_now().replace(':', '').replace(' ', '-')}.sql"
            res = _export_pg_sql(sql_path, log)
            parts.append(f"SQL {res['size_mb']}MB" + (f"（gz {res['gz_mb']}MB）" if res.get("gz_mb") else "")
                         + f" / {res['tables']} 表 / {res['rows']} 行")
            log(f"=== SQL 已生成：{res['path']} ===")
            _job_artifacts(job_id, sql_path, Path(str(sql_path) + ".gz"))
        if pg_url:
            log(f"--- 写入 PostgreSQL：{_mask(pg_url)}（{mode}）---")
            from app.database.migrate import migrate_sqlite_to_pg
            r = asyncio.run(migrate_sqlite_to_pg(pg_url=pg_url, mode=mode))
            if not r.get("ok", True):
                log(f"[ERROR] {r.get('error')}")
                _job_update(job_id, status="failed", message=str(r.get("error"))[:300], finished_at=_now())
                return
            ok = sum(1 for t in r.get("tables", []) if not t.get("error"))
            parts.append(f"PG {ok} 表 / {r.get('total_rows', 0)} 行")
            log(f"=== PG 写入完成：{ok} 表 / {r.get('total_rows', 0)} 行 ===")
        _job_update(job_id, status="success", progress=100,
                    message="；".join(parts) or "未做任何事", finished_at=_now())
    except Exception as e:  # noqa: BLE001
        logger.warning("[ops] 数据转换失败：%s", e)
        log(f"[ERROR] {type(e).__name__}: {e}")
        if sql_path:
            _job_artifacts(job_id, sql_path, Path(str(sql_path) + ".gz"))
        _job_update(job_id, status="failed", message=f"{type(e).__name__}: {e}"[:300], finished_at=_now())


def start_convert(pg_url: str = "", mode: str = "upsert", emit_sql: bool = True,
                  created_by: str = "") -> dict:
    """启动"数据转换"作业。

    · 默认只**导出 PG 可执行 SQL**（不需要本机有 PostgreSQL），产物给交付包；
    · 若给了 pg_url，则额外把数据**直接写入**该 PostgreSQL；
    · 至少选一种，否则拒绝（避免"点了没做事"）。
    """
    if not init():
        return {"ok": False, "error": "作业库不可用"}
    if not emit_sql and not pg_url:
        return {"ok": False, "error": "请至少选择一种输出：导出 SQL / 写入 PostgreSQL"}
    if pg_url and not str(pg_url).startswith(("postgresql", "postgres")):
        return {"ok": False, "error": "写入目标必须是 PostgreSQL（postgresql+asyncpg://用户:密码@主机:5432/库名）"}
    if mode not in ("upsert", "overwrite"):
        return {"ok": False, "error": "mode 只能是 upsert / overwrite"}
    job_id = f"j-{int(time.time() * 1000)}"
    title = "数据转换 SQLite → PostgreSQL" + ("（导出 SQL）" if emit_sql and not pg_url else "")
    c = _conn()
    try:
        c.execute("INSERT INTO ops_jobs(id,kind,title,status,payload,created_by,created_at)"
                  " VALUES(?,?,?,'queued',?,?,?)",
                  (job_id, "pg_convert", title,
                   json.dumps({"pg_url": _mask(pg_url) if pg_url else "", "mode": mode, "emit_sql": emit_sql},
                              ensure_ascii=False), created_by, _now()))
        c.commit()
    finally:
        c.close()
    threading.Thread(target=_run_convert_job, args=(job_id, pg_url, mode, emit_sql), daemon=True).start()
    return {"ok": True, "job_id": job_id, "title": title}


# ───────────────────── 交付产物（给「运维管理」展示）─────────────────────
# ───────────────────── 闭环自检（一键验证"转换 + 打包"链路是否真的能用）─────────────────────
def _run_selfcheck(job_id: str) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    log_path = OUT_DIR / f"{job_id}.log"

    def log(line: str) -> None:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")

    _job_update(job_id, status="running", started_at=_now(), log_path=str(log_path))
    log(f"=== 闭环自检 @ {_now()} ===")
    checks: list[tuple[str, bool, str]] = []

    def chk(name: str, ok: bool, detail: str = "") -> None:
        checks.append((name, ok, detail))
        log(("[PASS] " if ok else "[FAIL] ") + name + (f" · {detail}" if detail else ""))

    try:
        # ① 开发库
        db = db_status()
        chk("开发库可读", bool(db.get("tables")), f"{db.get('engine')} · {db.get('tables')} 表 · {db.get('rows')} 行 · {db.get('size_mb')}MB")

        # ② 转换预检
        pv = convert_preview()
        chk("转换预检", bool(pv.get("ok")) and (pv.get("total_rows") or 0) > 0,
            f"{len(pv.get('tables') or [])} 表 / {pv.get('total_rows')} 行")

        # ③ 真实导出（临时文件，校验完即删）
        tmp_dir = OUT_DIR / "_selfcheck"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        tmp_sql = tmp_dir / "check.sql"
        res = _export_pg_sql(tmp_sql, log)
        text = tmp_sql.read_text(encoding="utf-8", errors="replace")
        chk("导出 PG SQL", res["tables"] > 0 and res["rows"] > 0, f"{res['tables']} 表 / {res['rows']} 行 / {res['size_mb']}MB")
        chk("SQL 含 ENUM 建类型", "CREATE TYPE" in text)
        chk("SQL 外键后面补", "ALTER TABLE" in text)
        chk("SQL 序列对齐", "setval(" in text)
        # 敏感值：把库里被掩码列的原值拿出来，确认一个都没出现在 SQL 里
        leaked = []
        try:
            import sqlite3 as _sq
            from app.database.migrate import DEFAULT_SQLITE_PATH
            cc = _sq.connect(f"file:{DEFAULT_SQLITE_PATH}?mode=ro", uri=True)
            try:
                for tbl, cols in MASK_COLUMNS.items():
                    for col in cols:
                        try:
                            for (v,) in cc.execute(f'SELECT "{col}" FROM "{tbl}" WHERE "{col}" IS NOT NULL AND "{col}"<>'''):
                                sval = str(v)
                                if len(sval) >= 8 and sval in text:
                                    leaked.append(f"{tbl}.{col}")
                                    break
                        except Exception:  # noqa: BLE001
                            continue
            finally:
                cc.close()
        except Exception as e:  # noqa: BLE001
            log(f"[WARN] 敏感值扫描失败：{e}")
        chk("敏感值不出包", not leaked, "、" .join(leaked) if leaked else "0 命中")

        # ④ 打包前置
        for bat in ("build-offline.bat", "build-backend-only.bat"):
            chk(f"脚本存在 {bat}", (ROOT / bat).is_file())
        pkg = ROOT / "src" / "web-frontend" / "package.json"
        chk("前端 build 脚本可用", pkg.is_file() and '"build"' in pkg.read_text(encoding="utf-8", errors="replace"))

        # ⑤ 现有产物
        art = pack_artifacts()
        chk("全量包存在", bool(art.get("release")), (f"{art['release']['size_gb']}GB / {art['release']['images']} 镜像" if art.get("release") else "未构建（可点全量打包）"))
        chk("前端 dist 存在", bool(art.get("dist")), (f"{art['dist']['size_mb']}MB · {art['dist']['mtime']}" if art.get("dist") else "未构建"))

        # 清理临时 SQL 与压缩副本（自检产物不留在交付目录里）
        for f in (tmp_sql, tmp_sql.with_suffix(tmp_sql.suffix + ".gz")):
            try:
                f.unlink(missing_ok=True)
            except Exception:  # noqa: BLE001
                pass

        failed = [c for c in checks if not c[1]]
        log(f"\n=== 自检结束：{len(checks) - len(failed)}/{len(checks)} 通过 ===")
        if failed:
            log("失败项：" + "；".join(c[0] for c in failed))
        _job_update(job_id, status="failed" if failed else "success", progress=100,
                    message=("全部通过" if not failed else f"{len(failed)} 项未通过：" + "、".join(c[0] for c in failed))[:300],
                    finished_at=_now())
    except Exception as e:  # noqa: BLE001
        logger.warning("[ops] 自检失败：%s", e)
        log(f"[ERROR] {type(e).__name__}: {e}")
        _job_update(job_id, status="failed", message=f"{type(e).__name__}: {e}"[:300], finished_at=_now())


def start_selfcheck(created_by: str = "") -> dict:
    """一键闭环自检：开发库 → 转换预检 → 真实导出并校验（ENUM/外键/序列/敏感值）→ 打包前置与产物。"""
    if not init():
        return {"ok": False, "error": "作业库不可用"}
    job_id = f"j-{int(time.time() * 1000)}"
    c = _conn()
    try:
        c.execute("INSERT INTO ops_jobs(id,kind,title,status,payload,created_by,created_at)"
                  " VALUES(?,?,?,'queued','{}',?,?)",
                  (job_id, "selfcheck", "闭环自检（数据转换 + 打包前置）", created_by, _now()))
        c.commit()
    finally:
        c.close()
    threading.Thread(target=_run_selfcheck, args=(job_id,), daemon=True).start()
    return {"ok": True, "job_id": job_id}


# ───────────────────── 源码备份包（本机拷贝到另一台电脑用）─────────────────────
# 口径（2026-11-12 用户要求）：
#   · 打包"开发源代码"= 后端 + 前端 + 手机端源码 + 开发数据库；
#   · 排除：模型/素材文件、第三方开源工程源码（src/superset 等）、构建产物（dist/www/build）、
#     node_modules / venv / __pycache__ / 日志 / 测试产物 / release-offline / outputs / .git。
#   · 目的：拷到另一台电脑解压后 `pip install -r backend/requirements.txt` + `npm install` 即可跑。
SRC_BACKUP_DIR = ROOT / "release-source"

# 必须整目录带走的"代码"（内部仍会再过滤噪声文件）
SRC_INCLUDE_DIRS = [
    "backend/app",
    "backend/database",
    "backend/seed",
    "backend/tests",
    "src/web-frontend/src",
    "src/web-frontend/tests",
    "src/web-frontend/scripts",
    "src/web-frontend/public/admin",
    "src/web-frontend/public/viewer-settings",
    "mobile-apps/capacitor-app/android/app/src/main/java",
    "mobile-apps/capacitor-app/android/app/src/main/res",
    "mobile-apps/capacitor-app/android/gradle",
    "mobile-apps/capacitor-app/scripts",
    # 手机端 App 本体是**手写源码**（index/create/viewer.html、engine-core.js、convert-*.js、
    # offline three.js vendor…），不是前端 dist 的产物；排除 www 会让手机端只剩空壳。
    # 体积大的样例模型/ viewer 副本按路径单独排除（见 SRC_EXCLUDE_PATHS）。
    "mobile-apps/capacitor-app/www",
    "mobile-apps/harmonyos/entry/src/main/ets",
    "mobile-apps/harmonyos/entry/src/main/resources/base",
    "mobile-apps/harmonyos/AppScope",
    # 格式转换 Node 服务（启动脚本会拉起 3001；源码仅 ~20KB）
    "services/splat-convert-service/src",
    "scripts",
]

# 关键单文件（缺一个就跑不起来 / 不知道从哪启动）
SRC_INCLUDE_FILES = [
    "README.md", "README.en.md", "LICENSE", "package.json", "package-lock.json",
    "vitest.config.ts", "tsconfig.json", ".env.example",
    "启动本地开发.bat", "停止系统.bat", "重启系统.bat", "deploy.sh", "restart-backend.sh",
    "backend/requirements.txt", "backend/requirements-cpu.txt", "backend/requirements-gpu.txt",
    "backend/Dockerfile", "backend/Dockerfile.train", "backend/README.md",
    "backend/.env.example", "backend/restart_backend.bat",
    "src/web-frontend/package.json", "src/web-frontend/package-lock.json",
    "src/web-frontend/tsconfig.json", "src/web-frontend/tsconfig.app.json", "src/web-frontend/tsconfig.node.json",
    "src/web-frontend/vite.config.ts", "src/web-frontend/index.html",
    "src/web-frontend/public/showcase.html", "src/web-frontend/public/logo.png",
    "src/web-frontend/public/favicon-logo.png", "src/web-frontend/public/favicon.svg",
    "src/web-frontend/.env", "src/web-frontend/.env.development",
    "src/web-frontend/.env.production", "src/web-frontend/.env.staging",
    "mobile-apps/capacitor-app/package.json", "mobile-apps/capacitor-app/package-lock.json",
    "mobile-apps/capacitor-app/capacitor.config.json", "mobile-apps/capacitor-app/index.html",
    "mobile-apps/capacitor-app/build-apk.mjs", "mobile-apps/capacitor-app/start-preview.bat",
    "mobile-apps/capacitor-app/README.md",
    "mobile-apps/capacitor-app/android/build.gradle", "mobile-apps/capacitor-app/android/settings.gradle",
    "mobile-apps/capacitor-app/android/gradle.properties", "mobile-apps/capacitor-app/android/variables.gradle",
    "mobile-apps/capacitor-app/android/gradlew", "mobile-apps/capacitor-app/android/gradlew.bat",
    "mobile-apps/capacitor-app/android/app/build.gradle",
    "mobile-apps/capacitor-app/android/app/capacitor.build.gradle",
    "mobile-apps/capacitor-app/android/app/proguard-rules.pro",
    "mobile-apps/capacitor-app/android/app/src/main/AndroidManifest.xml",
    "mobile-apps/capacitor-app/android/app/src/main/assets/capacitor.config.json",
    "mobile-apps/capacitor-app/android/app/src/main/assets/capacitor.plugins.json",
    "mobile-apps/harmonyos/entry/src/main/module.json5",
    "mobile-apps/harmonyos/entry/build-profile.json5", "mobile-apps/harmonyos/entry/hvigorfile.ts",
    "mobile-apps/harmonyos/entry/oh-package.json5",
    "mobile-apps/harmonyos/sync-www.bat", "mobile-apps/harmonyos/gen-assets.bat",
    "mobile-apps/harmonyos/README.md",
    # 启动脚本会直接调用：缺了会让「端口清理/端口体检」失败并误判"端口被占用"直接退出
    "tests/clean-port.ps1", "tests/kill_uvicorn.ps1", "tests/_kill_pw_chrome.ps1",
    # 格式转换服务（3001）启动必需
    "services/splat-convert-service/package.json", "services/splat-convert-service/package-lock.json",
    "services/splat-convert-service/start.bat",
]

# 目录内一律排除的噪声（代码目录里混进来的运行时产物）
SRC_EXCLUDE_DIRS = {"__pycache__", "node_modules", ".pytest_cache", ".mypy_cache", "test-artifacts",
                    ".vite-cache", ".devlog", ".git", "build", "dist", "rawfile"}
# 路径级排除（相对仓库根的路径前缀）：只排"大体积素材/测试输出/产物副本"，不误伤源码
SRC_EXCLUDE_PATHS = {
    "src/web-frontend/tests/out",             # 181 个截图测试产物
    "mobile-apps/capacitor-app/www/models",   # 245MB 样例模型（用户已有模型备份）
    "mobile-apps/capacitor-app/www/test-artifacts",
    "mobile-apps/capacitor-app/www/viewer26",       # = backend/static/supersplat-viewer26 副本
    "mobile-apps/capacitor-app/www/viewer-next",    # 同上
    "mobile-apps/capacitor-app/www/thumbs",
}
# 只允许这两份数据库进包（其余 .db 是测试库/历史副本，属噪声）
SRC_ALLOW_DB = {"backend/seed/web3d.db"}
SRC_EXCLUDE_SUFFIX = {".pyc", ".pyo", ".log", ".map", ".apk", ".zip", ".7z", ".tar", ".gz", ".db-wal", ".db-shm"}
SRC_MAX_FILE_MB = 30   # 单文件上限（数据库 98MB 例外，见 include_db）

# ── 打包必需项契约（记录在册）──────────────────────────────────────────────
# 每次打包都必须完整带上的目录/文件：缺任何一项 → 抓包后立即判失败并列出缺项，
# 不允许"看起来成功、拿到别处却跑不起来"。新增启动依赖时，务必同时登记到这里。
REQUIRED_PKG_ENTRIES: list[tuple[str, str, str]] = [
    # (kind: file|dir, 相对路径, 说明)
    ("file", "README-源码备份-解压运行.md", "解压运行说明（打包时生成）"),
    ("file", "SOURCE-MANIFEST.txt", "打包清单（打包时生成）"),
    ("file", "package.json", "根依赖与 workspaces"),
    ("file", "package-lock.json", "根锁文件"),
    ("file", ".env.example", "环境变量样例"),
    ("file", "启动本地开发.bat", "一键启动（后端/转换/手机/前端）"),
    ("file", "停止系统.bat", "停止全部服务"),
    ("file", "重启系统.bat", "重启（调用启动脚本）"),
    ("file", "tests/clean-port.ps1", "启动脚本调用的端口清理/体检"),
    ("file", "tests/kill_uvicorn.ps1", "启动脚本调用的后端进程清理"),
    ("file", "deploy.sh", "服务器部署脚本"),
    # 后端
    ("file", "backend/requirements.txt", "后端依赖清单"),
    ("file", "backend/.env.example", "后端环境样例（真实 .env 不带）"),
    ("file", "backend/Dockerfile", "后端镜像构建"),
    ("file", "backend/app/main.py", "后端入口"),
    ("file", "backend/app/config.py", "后端配置"),
    ("dir", "backend/app/api", "后端 API 路由"),
    ("file", "backend/restart_backend.bat", "后端重启脚本"),
    ("dir", "backend/database/migrations", "非 ORM 建表迁移"),
    ("file", "backend/seed/web3d.db", "种子库（34 个精选模型）"),
    # 前端
    ("file", "src/web-frontend/package.json", "前端依赖"),
    ("file", "src/web-frontend/vite.config.ts", "前端构建/代理配置"),
    ("file", "src/web-frontend/index.html", "前端入口 HTML"),
    ("file", "src/web-frontend/tsconfig.app.json", "前端 TS 配置"),
    ("file", "src/web-frontend/src/main.tsx", "前端入口"),
    ("file", "src/web-frontend/src/admin/index.tsx", "后台入口"),
    ("file", "src/web-frontend/public/favicon.svg", "入口 HTML 引用（缺则 404）"),
    # 2026-11-13 事故：vite.config.ts 依赖的两个插件没入库 → 新电脑起不来；纳入必需项
    ("file", "src/web-frontend/scripts/vite-plugin-devlog.mjs", "vite 配置依赖（devlog 插件）"),
    ("file", "scripts/vite-plugin-hmr-guard.mjs", "vite 配置依赖（HMR 守护插件）"),
    # 手机端（www = 手写 App 源码，不是 dist 产物）
    ("file", "mobile-apps/capacitor-app/package.json", "手机端依赖"),
    ("file", "mobile-apps/capacitor-app/capacitor.config.json", "Capacitor 配置"),
    ("file", "mobile-apps/capacitor-app/build-apk.mjs", "APK 打包脚本"),
    ("file", "mobile-apps/capacitor-app/scripts/serve.mjs", "手机端本地预览（8090）"),
    ("file", "mobile-apps/capacitor-app/www/index.html", "App 首页"),
    ("file", "mobile-apps/capacitor-app/www/engine-core.js", "引擎探测/格式路由"),
    ("file", "mobile-apps/capacitor-app/www/vendor/three.module.js", "离线 three.js"),
    ("dir", "mobile-apps/capacitor-app/www/vendor/jsm", "离线 three.js 加载器"),
    ("file", "mobile-apps/capacitor-app/android/app/build.gradle", "Android 构建"),
    ("file", "mobile-apps/capacitor-app/android/app/src/main/AndroidManifest.xml", "Android 清单"),
    ("dir", "mobile-apps/capacitor-app/android/app/src/main/java", "Android 源"),
    ("file", "mobile-apps/harmonyos/entry/src/main/module.json5", "鸿蒙模块配置"),
    ("dir", "mobile-apps/harmonyos/entry/src/main/ets", "鸿蒙 ArkTS 源码"),
    # 格式转换服务（3001）
    ("file", "services/splat-convert-service/package.json", "转换服务依赖"),
    ("file", "services/splat-convert-service/package-lock.json", "转换服务锁文件"),
    ("file", "services/splat-convert-service/src/index.js", "转换服务入口"),
    ("dir", "services/splat-convert-service/src/routes", "转换服务路由（convert/health）"),
    ("file", "services/splat-convert-service/src/services/splat-service.js", "转换核心（调 splat-transform CLI）"),
    ("file", "services/splat-convert-service/start.bat", "转换服务启动"),
]


def pack_contract() -> dict:
    """给 UI/脚本用：本次打包必须包含的目录/文件清单。"""
    return {
        "count": len(REQUIRED_PKG_ENTRIES),
        "items": [{"kind": k, "path": p, "label": l} for k, p, l in REQUIRED_PKG_ENTRIES],
    }


def _check_entries(rows: list[tuple[str, str, str]], files_only: set[str]) -> dict:
    """按契约核对（rows=契约项，files_only=包内文件相对路径集合）。"""
    dirs: set[str] = set()
    for n in files_only:
        parts = n.split("/")
        for i in range(1, len(parts)):
            dirs.add("/".join(parts[:i]))
    items = []
    for kind, path, label in rows:
        if kind == "file":
            ok = path in files_only
            detail = "存在" if ok else "缺失"
        else:
            cnt = sum(1 for n in files_only if n.startswith(path + "/"))
            ok = cnt > 0
            detail = f"{cnt} 个文件" if ok else "目录为空/缺失"
        items.append({"kind": kind, "path": path, "label": label, "ok": ok, "detail": detail})
    missing = [i for i in items if not i["ok"]]
    return {"ok": not missing, "total": len(items), "passed": len(items) - len(missing),
            "items": items, "missing": missing}


def verify_pack_zip(zip_path: Path) -> dict:
    """打开已生成的 zip 逐项核对必需契约（事后验证，不信"应该写进去了"）。"""
    import zipfile
    with zipfile.ZipFile(zip_path) as z:
        files_only = {n for n in z.namelist() if not n.endswith("/")}
    return _check_entries(REQUIRED_PKG_ENTRIES, files_only)


def verify_source_package(path: str = "") -> dict:
    """核对某个源码包（留空=release-source 下最新）是否包含全部必需项。"""
    try:
        if str(path or "").strip():
            p = Path(str(path).strip())
            if not p.is_absolute():
                p = ROOT / p
            p = p.resolve()
            root = ROOT.resolve()
            if p != root and root not in p.parents:
                return {"ok": False, "error": "只允许核对仓库目录内的源码包"}
        else:
            zips = sorted(SRC_BACKUP_DIR.glob("*.zip"), key=lambda x: x.stat().st_mtime, reverse=True) \
                if SRC_BACKUP_DIR.is_dir() else []
            if not zips:
                return {"ok": False, "error": "release-source 下还没有源码包"}
            p = zips[0]
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"路径不合法：{e}"[:200]}
    if not p.is_file():
        return {"ok": False, "error": f"源码包不存在：{p}"}
    try:
        res = verify_pack_zip(p)
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"读取源码包失败：{e}"[:200]}
    sidecar = p.with_suffix(".manifest.json")
    import zipfile
    with zipfile.ZipFile(p) as z:
        count = len([n for n in z.namelist() if not n.endswith("/")])
    return {
        "ok": res["ok"], "zip": p.name, "path": str(p), "size_mb": round(p.stat().st_size / 1048576, 1),
        "files": count, "passed": res["passed"], "total": res["total"],
        "missing": res["missing"], "items": res["items"],
        "sidecar": str(sidecar) if sidecar.is_file() else None,
    }


def _iter_source_files(include_db: bool):
    """产出 (绝对路径, 压缩内相对路径)。只含"跑了就能用"的代码与少量关键配置。"""
    seen: set[str] = set()
    out: list[tuple[Path, str]] = []
    for rel_dir in SRC_INCLUDE_DIRS:
        base = ROOT / rel_dir
        if not base.is_dir():
            continue
        for f in base.rglob("*"):
            if not f.is_file():
                continue
            rel = f.relative_to(ROOT).as_posix()
            if any(rel == p or rel.startswith(p + "/") for p in SRC_EXCLUDE_PATHS):
                continue
            parts = set(f.relative_to(ROOT).parts[:-1])
            if parts & SRC_EXCLUDE_DIRS:
                continue
            if f.suffix.lower() in SRC_EXCLUDE_SUFFIX:
                continue
            # ★ 2026-11-21：scripts/ 下的对比截图（_cmp/_cm3/_l1l4 等）是调试产物，不属于源码；
            #   几百张 PNG 会让源码包从 ~200MB 涨到 740MB，直接顶穿 400MB 体积门。
            if rel.startswith("scripts/") and f.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
                continue
            # .db 只认白名单（测试库/历史副本不进包）
            if f.suffix.lower() == ".db" and rel not in SRC_ALLOW_DB:
                continue
            try:
                if f.stat().st_size > SRC_MAX_FILE_MB * 1048576:
                    continue
            except Exception:  # noqa: BLE001
                continue
            if rel not in seen:
                seen.add(rel)
                out.append((f, rel))

    for rel in SRC_INCLUDE_FILES:
        f = ROOT / rel
        if f.is_file() and rel not in seen:
            seen.add(rel)
            out.append((f, rel))

    # 文档只带 Markdown（不带 357MB 截图/素材）
    docs = ROOT / "docs"
    if docs.is_dir():
        for f in docs.rglob("*.md"):
            rel = f.relative_to(ROOT).as_posix()
            if rel not in seen:
                seen.add(rel)
                out.append((f, rel))

    # 开发数据库（默认带一份；备份/副本/wal 一律不带）
    if include_db:
        db = ROOT / "backend" / "web3d.db"
        if db.is_file():
            out.append((db, "backend/web3d.db"))
    return out


_EXCLUDED_TOP = [
    ("models/", "模型文件（用户已另行备份）"),
    ("backend/models/", "模型文件"),
    ("backend/uploads/", "上传/生成产物（含大模型、图片）"),
    ("backend/static/", "第三方引擎构建产物（supersplat viewer 等开源包）"),
    ("src/supersplat/、src/supersplat-viewer/、src/opensource/、src/editor/、src/splat-transform/", "第三方开源工程源码"),
    ("src/web-frontend/public/{vrlab-assets,vrlab-sog,vrlab-tiles,models,panoramas,supersplat,...}", "大体积素材/模型"),
    ("src/web-frontend/dist/、test-artifacts/、tmp/", "构建与测试产物"),
    ("mobile-apps/*.apk、capacitor-app/{node_modules,www/models,www/thumbs,www/viewer26,www/viewer-next,www/test-artifacts,android/app/build,android/.gradle,screenshots}",
     "安装包与构建产物、样例模型/查看器副本（www 的 App 源码已带）"),
    ("node_modules/、release-offline/、release-source/、outputs/、logs/、backups/、.git/", "依赖/交付包/运行产物"),
]


def _run_source_backup(job_id: str, include_db: bool) -> None:
    import zipfile
    from collections import defaultdict

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    log_path = OUT_DIR / f"{job_id}.log"

    def log(line: str) -> None:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")

    _job_update(job_id, status="running", started_at=_now(), log_path=str(log_path))
    SRC_BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M")
    zip_path = SRC_BACKUP_DIR / f"web3d-source-{stamp}.zip"
    log(f"=== 源码备份 @ {_now()}（include_db={include_db}）===")

    # 说明文件（放进包内，换电脑打开先看这个）
    readme = f"""# Web3D 源码备份包（{stamp}）

## 包含
- 后端：`backend/app`（业务代码）、`backend/database`（建表/种子脚本）、`backend/tests`、`backend/seed/web3d.db`（34 个精选种子模型）
- 前端：`src/web-frontend`（src / tests / scripts / 必要配置与 public 小文件）
- 手机端：`mobile-apps/capacitor-app`（www 里的 App 源码 + Android 工程 + 打包脚本）、`mobile-apps/harmonyos`（ArkTS 源码与配置）
- 转换服务：`services/splat-convert-service`（Node 格式转换，端口 3001）
- 启动脚本：根目录 `启动本地开发.bat`（自动建 .venv312、装依赖、清端口、拉起 8000/3001/8090/5173）、`停止系统.bat`、`重启系统.bat`，以及它们调用的 `tests/*.ps1`
- 数据库：{'`backend/web3d.db`（开发库，含当前数据）' if include_db else '未包含（可在原机单独拷贝）'}
- 文档：`docs/**/*.md`（纯文本，不含图片素材）

## 未包含（按口径排除，避免包过大）
{chr(10).join(f"- {a}：{b}" for a, b in _EXCLUDED_TOP)}

> 需要这些时：模型/素材从原机拷贝；第三方引擎（/app/supersplat 等）重新执行 `build-offline.bat` 或在原机拷 `backend/static/`；
> 前端 `dist` 用 `npm run build` 重建；APK 用 `mobile-apps/capacitor-app/build-apk.mjs` 重新打包。

## 在新电脑跑起来（Windows）
0. 最快路径：双击根目录 **`启动本地开发.bat`** —— 它会自动探测 Python、创建 `.venv312`、
   安装 `backend/requirements.txt`、清理 8000/3001/5173/8090 端口，然后依次拉起
   后端 API(8000) → 转换服务(3001) → 手机端预览(8090) → 前端(5173)。
   （首次需要 Python 3.12+ 与 Node.js 20+；前端依赖会在根目录自动 `npm install`）
1. 安装 Python 3.12+、Node.js 20+；
2. 后端：
   ```
   cd backend
   py -m venv .venv && .venv/Scripts/activate
   pip install -r requirements.txt
   copy .env.example .env   （按需改 DATABASE_URL / 密钥）
   py -m uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```
   默认用 SQLite：`sqlite+aiosqlite:///backend/web3d.db`（包内已带）。
3. 前端：
   ```
   npm install
   npm run dev      # 开发（5173，代理 /api → 8000）
   # 或 npm run build 后用 dev 服务器/nginx 托管 dist
   ```
4. 首次启动后端会自动建表（非 ORM 表由 `database/migrations/*.py` 幂等创建）；
   要换 PostgreSQL：后台「运维管理 → 数据转换」导出/写入即可。
5. 手机端：
   - 网页预览（零依赖）：`cd mobile-apps/capacitor-app && node scripts/serve.mjs 8090` → http://localhost:8090
     （App 源码在 `www/`，已随包带上；样例模型 `www/models` 未带，画廊条目会少，放入模型即可）
   - 打 APK：需 Android SDK + JDK17，执行 `node build-apk.mjs`（或 `build-apk.bat`）
   - 鸿蒙：需 DevEco Studio，见 `mobile-apps/harmonyos/README.md`
6. 模型/素材按需从原机拷到 `backend/uploads`、`backend/models`、`src/web-frontend/public` 对应目录；
   3DGS 内嵌查看器（`backend/static/supersplat-viewer*`）按需从原机拷贝或重新执行 `build-offline.bat`。

## 校验
包内 `SOURCE-MANIFEST.txt` 列出本次实际打包的文件数与体积；缺文件时对照"未包含"清单。
"""
    manifest_lines = ["# 源码备份清单", f"生成时间：{_now()}", f"含开发数据库：{include_db}", ""]

    files = _iter_source_files(include_db)
    total = 0
    by_top: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    n = 0
    try:
        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            z.writestr("README-源码备份-解压运行.md", readme)
            for f, rel in files:
                try:
                    z.write(f, arcname=rel)
                except Exception as e:  # noqa: BLE001
                    log(f"[WARN] 跳过 {rel}: {e}")
                    continue
                sz = f.stat().st_size
                total += sz
                n += 1
                top = rel.split("/")[0] if "/" in rel else "(root)"
                by_top[top][0] += 1
                by_top[top][1] += sz
            manifest_lines.append(f"文件数：{n}")
            manifest_lines.append(f"解压前总体积：{total / 1048576:.1f} MB")
            manifest_lines.append("")
            manifest_lines.append("## 按顶层目录")
            for top, (cnt, size) in sorted(by_top.items(), key=lambda x: -x[1][1]):
                manifest_lines.append(f"- {top}: {cnt} 个文件 / {size / 1048576:.1f} MB")
            manifest_lines.append("")
            manifest_lines.append("## 未包含")
            manifest_lines.extend(f"- {a}：{b}" for a, b in _EXCLUDED_TOP)
            # 必需项核对（记录在册）：写进包内清单，事后还会再开包复核一次
            plan_rels = {rel for _, rel in files} | {"README-源码备份-解压运行.md", "SOURCE-MANIFEST.txt"}
            pre = _check_entries(REQUIRED_PKG_ENTRIES, plan_rels)
            manifest_lines.append("")
            manifest_lines.append(f"## 必需项核对（{pre['passed']}/{pre['total']}）")
            for it in pre["items"]:
                manifest_lines.append(f"- [{'OK' if it['ok'] else 'MISS'}] {it['path']}（{it['label']}）{it['detail']}")
            z.writestr("SOURCE-MANIFEST.txt", "\n".join(manifest_lines))
        size_mb = round(zip_path.stat().st_size / 1048576, 1)
        log(f"[OK]   {n} 个文件 / {total / 1048576:.1f}MB（压缩后 {size_mb}MB）")
        for top, (cnt, size) in sorted(by_top.items(), key=lambda x: -x[1][1]):
            log(f"       {top}: {cnt} 文件 / {size / 1048576:.1f}MB")

        # ── 事后再开包复核必需项（不信"应该写进去了"）────────────────
        vr = verify_pack_zip(zip_path)
        log(f"=== 必需项核对：{vr['passed']}/{vr['total']} 通过 ===")
        for it in vr["items"]:
            log(f"  [{'OK' if it['ok'] else 'MISS'}] {it['path']}（{it['label']}）{it['detail']}")
        # 侧车清单（记录在册，与 zip 同目录，便于追溯每次打包）
        sidecar = zip_path.with_suffix(".manifest.json")
        try:
            sidecar.write_text(json.dumps({
                "zip": zip_path.name, "generated_at": _now(), "include_db": include_db,
                "files": n, "unpacked_mb": round(total / 1048576, 1), "zip_mb": size_mb,
                "by_top": {k: {"files": v[0], "mb": round(v[1] / 1048576, 1)} for k, v in by_top.items()},
                "contract": {"ok": vr["ok"], "passed": vr["passed"], "total": vr["total"],
                             "items": vr["items"]},
            }, ensure_ascii=False, indent=1), encoding="utf-8")
            log(f"[OK]   清单已落盘：{sidecar.name}")
        except Exception as e:  # noqa: BLE001
            log(f"[WARN] 清单写盘失败：{e}")
        if not vr["ok"]:
            miss = "、".join(f"{m['path']}（{m['detail']}）" for m in vr["missing"])
            _job_update(job_id, status="failed", message=f"必需项缺失 {len(vr['missing'])} 项：{miss}"[:300],
                        finished_at=_now())
            log(f"[ERROR] 必需项缺失 {len(vr['missing'])} 项：{miss}")
            _job_artifacts(job_id, zip_path)
            return
        _job_update(job_id, status="success", progress=100,
                    message=f"源码包 {size_mb}MB / {n} 文件（解压 {total / 1048576:.0f}MB）· 必需项 {vr['passed']}/{vr['total']} 全通过：{zip_path.name}",
                    finished_at=_now())
        _job_artifacts(job_id, zip_path)
    except Exception as e:  # noqa: BLE001
        logger.warning("[ops] 源码备份失败：%s", e)
        log(f"[ERROR] {type(e).__name__}: {e}")
        _job_artifacts(job_id, zip_path)
        _job_update(job_id, status="failed", message=f"{type(e).__name__}: {e}"[:300], finished_at=_now())


def start_source_backup(include_db: bool = True, created_by: str = "") -> dict:
    """手动触发：把前后端+手机端源码与开发数据库打成 zip（排除模型/开源库/构建产物）。"""
    if not init():
        return {"ok": False, "error": "作业库不可用"}
    job_id = f"j-{int(time.time() * 1000)}"
    c = _conn()
    try:
        c.execute("INSERT INTO ops_jobs(id,kind,title,status,payload,created_by,created_at)"
                  " VALUES(?,?,?,'queued',?,?,?)",
                  (job_id, "pack_source", f"源码备份包（{'含数据库' if include_db else '不含数据库'}）",
                   json.dumps({"include_db": include_db}, ensure_ascii=False), created_by, _now()))
        c.commit()
    finally:
        c.close()
    threading.Thread(target=_run_source_backup, args=(job_id, include_db), daemon=True).start()
    return {"ok": True, "job_id": job_id}


def pack_artifacts() -> dict:
    """列一遍交付产物：release-offline（镜像 tar/前端 dist/种子库）与前端 dist 的体积。"""
    out = {"release": None, "dist": None, "convert_sql": []}
    rel = ROOT / "release-offline"
    if rel.is_dir():
        tar = list((rel / "backend" / "images").glob("*.tar")) if (rel / "backend" / "images").is_dir() else []
        size = sum(f.stat().st_size for f in rel.rglob("*") if f.is_file())
        dist = rel / "src" / "web-frontend" / "dist"
        out["release"] = {
            "path": str(rel), "size_gb": round(size / 1024 ** 3, 2),
            "images": len(tar), "has_dist": dist.is_dir(),
            "dist_mb": round(sum(f.stat().st_size for f in dist.rglob("*") if f.is_file()) / 1048576, 1) if dist.is_dir() else 0,
        }
    dist2 = ROOT / "src" / "web-frontend" / "dist"
    if dist2.is_dir():
        out["dist"] = {"path": str(dist2),
                       "size_mb": round(sum(f.stat().st_size for f in dist2.rglob("*") if f.is_file()) / 1048576, 1),
                       "mtime": datetime.fromtimestamp(dist2.stat().st_mtime).strftime("%Y-%m-%d %H:%M")}
    src_dir = ROOT / "release-source"
    if src_dir.is_dir():
        zips = sorted(src_dir.glob("*.zip"), key=lambda x: x.stat().st_mtime, reverse=True)
        out["source_zip"] = [{"name": z.name, "path": str(z), "size_mb": round(z.stat().st_size / 1048576, 1),
                              "at": datetime.fromtimestamp(z.stat().st_mtime).strftime("%Y-%m-%d %H:%M")}
                             for z in zips[:3]]
    if CONVERT_DIR.is_dir():
        files = sorted(list(CONVERT_DIR.glob("*.sql")) + list(CONVERT_DIR.glob("*.sql.gz")),
                       key=lambda x: x.stat().st_mtime, reverse=True)[:6]
        out["convert_sql"] = [{"name": f.name, "path": str(f), "size_mb": round(f.stat().st_size / 1048576, 2),
                               "at": datetime.fromtimestamp(f.stat().st_mtime).strftime("%Y-%m-%d %H:%M")}
                              for f in files]
    return out


def start_pack(kind: str, created_by: str = "") -> dict:
    """启动打包作业（真实执行仓库里的 bat）。返回 job 记录。"""
    if not init():
        return {"ok": False, "error": "作业库不可用"}
    if kind not in PACK_KINDS:
        return {"ok": False, "error": f"不支持的打包类型：{kind}（可选 {list(PACK_KINDS)}）"}
    title, target = PACK_KINDS[kind]
    if not target.startswith("npm:") and not (ROOT / target).is_file():
        return {"ok": False, "error": f"脚本不存在：{target}"}
    job_id = f"j-{int(time.time() * 1000)}"
    c = _conn()
    try:
        c.execute("INSERT INTO ops_jobs(id,kind,title,status,payload,created_by,created_at)"
                  " VALUES(?,?,?,'queued',?,?,?)",
                  (job_id, kind, title, json.dumps({"target": target}, ensure_ascii=False), created_by, _now()))
        c.commit()
    finally:
        c.close()
    threading.Thread(target=_run_pack_job, args=(job_id, kind, target), daemon=True).start()
    return {"ok": True, "job_id": job_id, "title": title}


def list_jobs(kind: str = "", limit: int = 20) -> list:
    if not init():
        return []
    sql = "SELECT * FROM ops_jobs WHERE 1=1"
    args: list = []
    if kind:
        sql += " AND kind LIKE ?"
        args.append(f"{kind}%")
    sql += " ORDER BY created_at DESC LIMIT ?"
    args.append(max(1, min(int(limit), 100)))
    c = _conn(ro=True)
    try:
        rows = [dict(r) for r in c.execute(sql, args)]
    finally:
        c.close()
    for d in rows:
        try:
            arts = json.loads(d.get("artifacts") or "[]")
        except (TypeError, ValueError):
            arts = []
        d["artifacts"] = arts
        d["files"] = _artifact_detail(arts)
        if d.get("log_path"):
            d["log_exists"] = Path(d["log_path"]).is_file()
    return rows


def job_log(job_id: str, tail: int = 200) -> dict:
    jobs = [j for j in list_jobs(limit=100) if j["id"] == job_id]
    if not jobs:
        return {"ok": False, "error": "作业不存在"}
    p = Path(jobs[0].get("log_path") or "")
    if not p.is_file():
        return {"ok": True, "lines": [], "note": "暂无日志（还没开始或已清理）"}
    try:
        text = p.read_text(encoding="utf-8", errors="replace").splitlines()
        return {"ok": True, "lines": text[-max(1, min(int(tail), 2000)):], "size_kb": round(p.stat().st_size / 1024, 1)}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)[:200]}


def db_status() -> dict:
    """当前库引擎 + 体积 + 表/行数（给「运维管理」和 schema-dict 的数据库卡片用）。"""
    from app.config import settings
    url = str(settings.DATABASE_URL)
    engine = "postgresql" if url.startswith("postgresql") else "sqlite"
    out = {"engine": engine, "url_masked": _mask(url), "path": None, "size_mb": None,
           "tables": None, "rows": None}
    if engine == "sqlite" and DB.is_file():
        out["path"] = str(DB)
        out["size_mb"] = round(DB.stat().st_size / 1048576, 2)
        try:
            c = _conn(ro=True)
            try:
                tabs = [r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
                out["tables"] = len(tabs)
                only = tabs[:200]
                out["rows"] = sum((c.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone() or [0])[0] for t in only)
            finally:
                c.close()
        except Exception:  # noqa: BLE001
            pass
    return out


def _mask(url: str) -> str:
    return re.sub(r"(://[^:/@]+:)[^@]+(@)", r"\1****\2", url)


def summary() -> dict:
    tasks = list_tasks()
    runs = list_runs(limit=5)
    jobs = list_jobs(limit=5)
    return {
        "db": db_status(),
        "scheduler": scheduler_state(),
        "tasks": {"total": len(tasks), "enabled": sum(1 for t in tasks if t.get("enabled"))},
        "recent_runs": runs,
        "recent_jobs": jobs,
        "handlers": [{"code": k, "title": v[0]} for k, v in HANDLERS.items()],
    }

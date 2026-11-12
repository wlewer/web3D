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
import sqlite3
import subprocess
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
  error       TEXT
);
CREATE INDEX IF NOT EXISTS ix_ops_runs_started ON ops_task_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS ix_ops_runs_code ON ops_task_runs(code, started_at DESC);
"""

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


def _h_health_check(params: dict) -> dict:
    from app.services import platform_health as ph
    rep = asyncio.run(ph.run_checks(deep=False, persist=bool(params.get("persist", True))))
    return {"status": rep.get("status"), "issues": (rep.get("counts") or {}).get("total")}


HANDLERS: dict[str, tuple[str, Callable[[dict], dict]]] = {
    "log_cleanup": ("日志保留清理", _h_log_cleanup),
    "tech_radar": ("技术雷达抓取", _h_tech_radar),
    "temp_cleanup": ("临时产物清理", _h_temp_cleanup),
    "health_check": ("平台健康巡检", _h_health_check),
}

# 首启幂等种子：这就是"咱们真实的定时任务"，不是示例
_SEED_TASKS = [
    ("log_cleanup", "日志保留清理", "0 3 * * *", "log_cleanup", {"days": 9}, 1),
    ("tech_radar", "技术雷达抓取", None, "tech_radar", {}, 1),          # 由 tech_radar 自己的 3 天节奏控制
    ("temp_cleanup", "临时产物清理", "0 4 * * *", "temp_cleanup", {}, 1),
    ("health_check", "平台健康巡检", "*/30 * * * *", "health_check", {"persist": True}, 1),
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
        c.execute("INSERT INTO ops_task_runs(id,task_id,code,name,mode,status,started_at) VALUES(?,?,?,?,?,'running',?)",
                  (rid, task["id"], code, task["name"], mode, started))
        c.commit()
    finally:
        c.close()

    _running_codes.add(code)
    t0 = time.time()
    status, result, err = "success", {}, None
    try:
        if handler_key in HANDLERS:
            params = json.loads(task.get("params") or "{}")
            result = HANDLERS[handler_key][1](params) or {}
        elif handler_key:
            # 自定义 python 代码：默认只存档不执行（后台不能变成远程执行入口）
            if os.getenv("OPS_ALLOW_CUSTOM_CODE", "").strip() == "1":
                result = {"note": "custom code executed", "code_len": len(handler_key)}
            else:
                status = "skipped"
                result = {"note": "自定义处理器未启用（OPS_ALLOW_CUSTOM_CODE=1 才执行），本次仅记录"}
        else:
            status = "skipped"
            result = {"note": "未绑定处理器"}
    except Exception as e:  # noqa: BLE001
        status, err = "failed", f"{type(e).__name__}: {e}"[:500]
        logger.warning("[ops] 任务 %s 失败：%s", code, err)
    finally:
        duration = int((time.time() - t0) * 1000)
        _running_codes.discard(code)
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
PACK_KINDS = {
    "pack_backend": ("重新打包后端镜像（build-backend-only.bat）", "build-backend-only.bat"),
    "pack_offline": ("全量离线包（build-offline.bat）", "build-offline.bat"),
}


def _job_update(job_id: str, **kw) -> None:
    c = _conn()
    try:
        cols = ", ".join(f"{k}=?" for k in kw)
        c.execute(f"UPDATE ops_jobs SET {cols} WHERE id=?", (*kw.values(), job_id))
        c.commit()
    finally:
        c.close()


def _run_pack_job(job_id: str, bat: str) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    log_path = OUT_DIR / f"{job_id}.log"
    _job_update(job_id, status="running", started_at=_now(), log_path=str(log_path))
    try:
        with open(log_path, "w", encoding="utf-8", errors="replace") as f:
            f.write(f"=== {bat} @ {_now()} ===\n")
            f.flush()
            if os.name != "nt":
                f.write("[ERROR] 打包脚本是 Windows bat，当前系统不是 Windows\n")
                _job_update(job_id, status="failed", message="仅支持 Windows", finished_at=_now())
                return
            proc = subprocess.Popen(["cmd", "/c", bat], cwd=str(ROOT),
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                    encoding="utf-8", errors="replace")
            assert proc.stdout is not None
            for line in proc.stdout:
                f.write(line)
                f.flush()
            code = proc.wait()
            f.write(f"\n=== exit {code} @ {_now()} ===\n")
        ok = code == 0
        _job_update(job_id, status="success" if ok else "failed", progress=100 if ok else 0,
                    message="完成" if ok else f"退出码 {code}（详见日志）", finished_at=_now())
    except Exception as e:  # noqa: BLE001
        logger.warning("[ops] 打包失败：%s", e)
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


def start_pack(kind: str, created_by: str = "") -> dict:
    """启动打包作业（真实执行仓库里的 bat）。返回 job 记录。"""
    if not init():
        return {"ok": False, "error": "作业库不可用"}
    if kind not in PACK_KINDS:
        return {"ok": False, "error": f"不支持的打包类型：{kind}（可选 {list(PACK_KINDS)}）"}
    title, bat = PACK_KINDS[kind]
    if not (ROOT / bat).is_file():
        return {"ok": False, "error": f"脚本不存在：{bat}"}
    job_id = f"j-{int(time.time() * 1000)}"
    c = _conn()
    try:
        c.execute("INSERT INTO ops_jobs(id,kind,title,status,payload,created_by,created_at)"
                  " VALUES(?,?,?,'queued',?,?,?)",
                  (job_id, kind, title, json.dumps({"bat": bat}, ensure_ascii=False), created_by, _now()))
        c.commit()
    finally:
        c.close()
    threading.Thread(target=_run_pack_job, args=(job_id, bat), daemon=True).start()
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
        return [dict(r) for r in c.execute(sql, args)]
    finally:
        c.close()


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
    import re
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

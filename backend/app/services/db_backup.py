"""
SQLite 开发库定时备份服务
Daily SQLite dev-DB backup service

调度：每天 09:00 / 21:00 各备份一次（daemon 线程，模式对齐 ops_center 调度器）。
补偿：服务启动时若距上次成功备份超过 12 小时（凌晨未开机等场景），立即补一次。
保留：最近 7 天，过期 .bak 文件自动清理。
安全：使用 sqlite3 Connection.backup API 在线备份（WAL 模式下也一致），
      不用文件拷贝，避免拷到正在写一半的页导致备份损坏。
目录：backend/backups/web3d.db.bak-YYYYMMDD_HHMMSS
"""
import logging
import sqlite3
import threading
from datetime import datetime, timedelta
from pathlib import Path

logger = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
DB_PATH = BACKEND_DIR / "web3d.db"
BACKUP_DIR = BACKEND_DIR / "backups"

# 每天两个备份时刻（本地时间，小时制 24h）
BACKUP_HOURS = (9, 21)
# 启动补偿阈值：距上次备份超过该小时数则立即补备
CATCHUP_THRESHOLD_H = 12
# 保留天数
RETENTION_DAYS = 7

_lock = threading.Lock()
_thread: threading.Thread | None = None
_stop = threading.Event()
_state: dict = {"running": False, "last_backup_at": None, "last_error": None, "last_file": None}


def get_state() -> dict:
    return dict(_state)


def _last_backup_time() -> datetime | None:
    """从备份目录文件名解析最近一次备份时间"""
    if not BACKUP_DIR.exists():
        return None
    times = []
    for f in BACKUP_DIR.glob("web3d.db.bak-*"):
        try:
            times.append(datetime.strptime(f.name, "web3d.db.bak-%Y%m%d_%H%M%S"))
        except ValueError:
            continue
    return max(times) if times else None


def do_backup(reason: str = "scheduled") -> Path | None:
    """执行一次在线备份，返回备份文件路径；失败返回 None"""
    if not DB_PATH.exists():
        logger.warning("[db-backup] 源库不存在，跳过：%s", DB_PATH)
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    dst = BACKUP_DIR / f"web3d.db.bak-{ts}"
    try:
        src = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True, timeout=10)
        out = sqlite3.connect(dst)
        with _lock:
            src.backup(out)   # SQLite 在线备份 API：页级一致，不怕并发写/WAL
        out.close()
        src.close()
        _state["last_backup_at"] = datetime.now().isoformat(timespec="seconds")
        _state["last_file"] = str(dst)
        _state["last_error"] = None
        size_mb = dst.stat().st_size / 1024 / 1024
        logger.info("[db-backup] %s 备份完成：%s (%.1fMB)", reason, dst.name, size_mb)
        _cleanup_expired()
        return dst
    except Exception as e:
        _state["last_error"] = f"{type(e).__name__}: {e}"
        logger.warning("[db-backup] %s 备份失败：%s", reason, e)
        if dst.exists():
            try:
                dst.unlink()
            except OSError:
                pass
        return None


def _cleanup_expired() -> int:
    """删除超过保留期的备份文件，返回删除数"""
    if not BACKUP_DIR.exists():
        return 0
    cutoff = datetime.now() - timedelta(days=RETENTION_DAYS)
    removed = 0
    for f in BACKUP_DIR.glob("web3d.db.bak-*"):
        try:
            t = datetime.strptime(f.name, "web3d.db.bak-%Y%m%d_%H%M%S")
        except ValueError:
            continue
        if t < cutoff:
            try:
                f.unlink()
                removed += 1
            except OSError:
                pass
    if removed:
        logger.info("[db-backup] 清理过期备份 %d 个（保留 %d 天）", removed, RETENTION_DAYS)
    return removed


def _loop() -> None:
    _state["running"] = True
    # 启动补偿：距上次备份超过阈值立即补一次
    last = _last_backup_time()
    if last is None or datetime.now() - last > timedelta(hours=CATCHUP_THRESHOLD_H):
        logger.info("[db-backup] 启动补偿：上次备份 %s，超过 %dh，立即补备",
                    last or "无记录", CATCHUP_THRESHOLD_H)
        do_backup("catchup")
    next_run = None
    while not _stop.is_set():
        now = datetime.now()
        # 计算下一个 9/21 点
        candidates = []
        for h in BACKUP_HOURS:
            t = now.replace(hour=h, minute=0, second=0, microsecond=0)
            if t <= now:
                t += timedelta(days=1)
            candidates.append(t)
        next_run = min(candidates)
        wait_s = min((next_run - now).total_seconds(), 600)
        if _stop.wait(wait_s):
            break
        now = datetime.now()
        # 到点执行：9 点档只在 9:00-9:59 执行一次，21 点同理（用"该时段尚未备份"判断，幂等）
        if now.hour in BACKUP_HOURS:
            last = _last_backup_time()
            already = last is not None and last.date() == now.date() and last.hour == now.hour
            if not already:
                do_backup("scheduled")
    _state["running"] = False


def start_scheduler() -> bool:
    global _thread
    if not DB_PATH.exists():
        logger.warning("[db-backup] 未找到 %s，调度器不启动", DB_PATH)
        return False
    with _lock:
        if _thread and _thread.is_alive():
            return True
        _stop.clear()
        _thread = threading.Thread(target=_loop, name="db-backup-scheduler", daemon=True)
        _thread.start()
    logger.info("[db-backup] 调度器已启动（每天 %s 点各一次，保留 %d 天，启动补偿 %dh）",
                "/".join(str(h) for h in BACKUP_HOURS), RETENTION_DAYS, CATCHUP_THRESHOLD_H)
    return True


def stop_scheduler() -> None:
    _stop.set()

# -*- coding: utf-8 -*-
"""开源技术雷达（GitHub 3D/4D 生态自动抓取 + 咱们依赖库版本追踪）

用途（用户诉求 2026-11-12）：
  · 自动获取 GitHub 上 3D/4D（图片转 3D、视频转 3D、4D、高斯泼溅、神经渲染）**星标 ≥1 万**的前沿仓库；
  · 单独追踪**本项目实际依赖**的开源库（three / playcanvas / supersplat / spark / react-three-fiber …）
    的作者、最新 release、是否有新版本；
  · 全部带地址（html_url），后台仪表盘快捷查看。

设计要点（与项目既有约定一致）：
  · **不伪造数据**：抓不到就如实返回错误与上次成功时间；不从模型编造仓库；
  · **省配额**：默认 30 分钟内复用缓存；搜索类接口未认证 10 次/分钟，串行 + 1.1s 间隔；
    支持环境变量 `GITHUB_TOKEN`（有则配额更高）；
  · **只读**：不写 GitHub、不 clone、不执行任何上游代码；
  · 写失败只记日志，不阻塞仪表盘。
"""
import json
import logging
import os
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS tech_radar (
  repo_full_name TEXT PRIMARY KEY,
  owner          TEXT,
  owner_avatar   TEXT,
  description    TEXT,
  stars          INTEGER DEFAULT 0,
  forks          INTEGER DEFAULT 0,
  language       TEXT,
  topics         TEXT,            -- JSON 数组
  html_url       TEXT,
  homepage       TEXT,
  license        TEXT,
  pushed_at      TEXT,
  latest_release TEXT,
  release_url    TEXT,
  is_dependency  INTEGER DEFAULT 0,
  is_fork        INTEGER DEFAULT 0,
  local_version  TEXT,
  fetched_at     TEXT
);
CREATE INDEX IF NOT EXISTS ix_tr_stars ON tech_radar(stars DESC);
CREATE TABLE IF NOT EXISTS tech_radar_tags (
  repo_full_name TEXT NOT NULL,
  category       TEXT NOT NULL,
  PRIMARY KEY (repo_full_name, category)
);
CREATE INDEX IF NOT EXISTS ix_trt_cat ON tech_radar_tags(category);
CREATE TABLE IF NOT EXISTS tech_radar_meta (
  k TEXT PRIMARY KEY,
  v TEXT
);
-- ★ 2026-11-22 历史快照：每次抓取 append 一行（同一轮用同一个 fetched_at，
--   多分类重复命中去重），最新视图仍读 tech_radar，历史可做趋势。
CREATE TABLE IF NOT EXISTS tech_radar_history (
  repo_full_name TEXT NOT NULL,
  fetched_at     TEXT NOT NULL,
  stars          INTEGER DEFAULT 0,
  forks          INTEGER DEFAULT 0,
  language       TEXT,
  pushed_at      TEXT,
  latest_release TEXT,
  local_version  TEXT,
  PRIMARY KEY (repo_full_name, fetched_at)
);
CREATE INDEX IF NOT EXISTS ix_trh_repo ON tech_radar_history(repo_full_name, fetched_at DESC);
CREATE INDEX IF NOT EXISTS ix_trh_time ON tech_radar_history(fetched_at DESC);
"""

# 分类（顺序即仪表盘页签顺序）
CATEGORIES = [
    {"key": "image3d", "label": "图片转 3D"},
    {"key": "video3d", "label": "视频转 3D"},
    {"key": "fourd", "label": "4D 技术"},
    {"key": "gaussian", "label": "高斯泼溅"},
    {"key": "nerf", "label": "神经渲染"},
    {"key": "dependencies", "label": "咱们依赖库"},
]

# 搜索查询（category, GitHub search q）。每条只查一个主题，避免 AND 过窄导致几乎无结果。
# ★ 未认证的 GitHub 搜索接口只有 10 次/分钟，这里压到 7 条（每类至少 1 条），
#   超出配额会 403——宁可少查几条，也不要"把没查到的分类显示成 0 条"。
# (category, q, min_stars)。★ 视频转 3D / 4D 属于早期方向，星标普遍 <2000（实测最高 165 / 4023），
#   硬套 1 万门槛会永远空白 —— 这两类按星标排序全取，并在 UI 明确标注"星标普遍偏低"。
QUERIES = [
    ("image3d", "topic:image-to-3d", 10000),
    ("image3d", '"image to 3d" in:name,description', 10000),
    ("video3d", "topic:video-to-3d", 0),
    ("fourd", '"4d gaussian" in:name,description', 0),
    ("fourd", "topic:4d-reconstruction", 0),
    ("gaussian", "topic:gaussian-splatting", 10000),
    ("nerf", "topic:nerf", 10000),
]

# 每个分类实际使用的门槛（供 UI 如实标注；dependencies 不受星标门槛限制）
CATEGORY_MIN_STARS = {"image3d": 10000, "video3d": 0, "fourd": 0, "gaussian": 10000, "nerf": 10000, "dependencies": 0}

# 本项目实际依赖（npm 包 → GitHub 仓库 + 本地版本）：这是"咱们开源库文件"的追踪清单
DEPENDENCIES = [
    {"repo": "playcanvas/engine", "pkg": "playcanvas", "local": "2.18.0"},
    {"repo": "playcanvas/supersplat", "pkg": "@playcanvas/supersplat-viewer", "local": "1.19.1"},
    {"repo": "playcanvas/splat-transform", "pkg": "@playcanvas/splat-transform", "local": "1.10.2"},
    {"repo": "playcanvas/supersplat-viewer", "pkg": "@playcanvas/supersplat-viewer", "local": "1.19.1"},
    {"repo": "playcanvas/pcui", "pkg": "@playcanvas/pcui", "local": "6.1.3"},
    {"repo": "sparkjsdev/spark", "pkg": "@sparkjsdev/spark", "local": "2.2.0"},
    {"repo": "mrdoob/three.js", "pkg": "three", "local": "0.180.0"},
    {"repo": "pmndrs/react-three-fiber", "pkg": "@react-three/fiber", "local": "8.17.10"},
    {"repo": "pmndrs/drei", "pkg": "@react-three/drei", "local": "9.120.4"},
]

DEFAULT_MIN_STARS = 10000
# ★ 2026-11-12 用户反馈：不能时刻抓（会被 GitHub 限流）。默认 **3 天**刷新一次，可用 env 调。
REFRESH_DAYS = max(1, int(os.getenv("TECH_RADAR_REFRESH_DAYS", "3") or 3))
CACHE_MINUTES = REFRESH_DAYS * 24 * 60
# 手动刷新冷却（避免连点/反复刷新把 10 次/分钟配额打光）
MANUAL_COOLDOWN_MIN = max(5, int(os.getenv("TECH_RADAR_MANUAL_COOLDOWN_MIN", "30") or 30))
# 命中 403 后暂停抓取多久
RATE_LIMIT_BACKOFF_MIN = max(10, int(os.getenv("TECH_RADAR_RATE_BACKOFF_MIN", "60") or 60))
API = "https://api.github.com"
UA = "web3d-admin-tech-radar/1.0"

_inited = False
# 同一时刻只允许一个抓取：启动补抓 / 定时 / 手动可能撞车，撞车=双倍突发，最容易吃 403
_REFRESH_LOCK = threading.Lock()


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _conn(ro: bool = False) -> sqlite3.Connection:
    if ro and DB.is_file():
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=8)
    else:
        c = sqlite3.connect(str(DB), timeout=10)
    c.row_factory = sqlite3.Row
    return c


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
            # 迁移：老库补 is_fork（fork 仓库也要进雷达，前端需要区分）
            cols = {r["name"] for r in c.execute("PRAGMA table_info(tech_radar)").fetchall()}
            if "is_fork" not in cols:
                c.execute("ALTER TABLE tech_radar ADD COLUMN is_fork INTEGER DEFAULT 0")
            # ★ 历史表首次上线：用当前最新快照做第一个历史点（避免趋势从空开始）
            try:
                n_hist = c.execute("SELECT COUNT(*) AS n FROM tech_radar_history").fetchone()["n"]
                if not n_hist:
                    c.execute(
                        "INSERT OR IGNORE INTO tech_radar_history"
                        "(repo_full_name,fetched_at,stars,forks,language,pushed_at,latest_release,local_version)"
                        " SELECT repo_full_name,fetched_at,stars,forks,language,pushed_at,latest_release,local_version"
                        " FROM tech_radar WHERE fetched_at IS NOT NULL AND fetched_at <> ''"
                    )
            except Exception:  # noqa: BLE001
                pass
            c.commit()
        finally:
            c.close()
        _inited = True
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("[tech_radar] init 失败：%s", e)
        return False


# ───────────────────────────── GitHub 访问 ─────────────────────────────
def _headers() -> dict:
    h = {"Accept": "application/vnd.github+json", "User-Agent": UA}
    token = os.getenv("GITHUB_TOKEN", "").strip()
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


class _HttpError(RuntimeError):
    """带状态码与响应头的 GitHub HTTP 错误。

    为什么要带 headers：403 时 GitHub 会回 `Retry-After`（秒）或 `X-RateLimit-Reset`（epoch），
    按它退避才叫"不撞墙"，拍脑袋固定 60 分钟只是自保。
    """
    def __init__(self, status: int, message: str, headers: Optional[dict] = None):
        super().__init__(f"HTTP {status}: {message}")
        self.status = status
        self.headers = {str(k).lower(): v for k, v in (headers or {}).items()}


def _get_json(path: str, timeout: int = 15) -> tuple[dict, dict, int]:
    req = urllib.request.Request(f"{API}{path}", headers=_headers())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read().decode("utf-8", "replace")
            return json.loads(body or "{}"), dict(r.headers), r.status
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            detail = json.loads(body).get("message") or body[:200]
        except Exception:  # noqa: BLE001
            detail = body[:200]
        raise _HttpError(e.code, detail, dict(e.headers or {})) from e


def _set_meta(c: sqlite3.Connection, k: str, v: str) -> None:
    c.execute("INSERT INTO tech_radar_meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, str(v)))


def _get_meta(k: str) -> Optional[str]:
    if not init():
        return None
    try:
        c = _conn(ro=True)
        try:
            row = c.execute("SELECT v FROM tech_radar_meta WHERE k=?", (k,)).fetchone()
            return row["v"] if row else None
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return None


def _upsert_repo(c: sqlite3.Connection, item: dict, category: Optional[str] = None,
                 is_dependency: bool = False, local_version: str = "", latest_release: str = "",
                 release_url: str = "", fetched_at: str = "") -> None:
    repo = (item.get("full_name") or "").strip()
    if not repo:
        return
    owner = (item.get("owner") or {})
    license_info = (item.get("license") or {}) or {}
    fa = fetched_at or _now()          # 同一轮抓取共用时间戳（历史快照去重的键）
    _stars = int(item.get("stargazers_count") or 0)
    _forks = int(item.get("forks_count") or 0)
    c.execute(
        "INSERT INTO tech_radar(repo_full_name,owner,owner_avatar,description,stars,forks,language,topics,"
        "html_url,homepage,license,pushed_at,latest_release,release_url,is_dependency,is_fork,local_version,fetched_at)"
        " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
        " ON CONFLICT(repo_full_name) DO UPDATE SET"
        " owner=excluded.owner, owner_avatar=excluded.owner_avatar, description=excluded.description,"
        " stars=excluded.stars, forks=excluded.forks, language=excluded.language, topics=excluded.topics,"
        " html_url=excluded.html_url, homepage=excluded.homepage, license=excluded.license,"
        " pushed_at=excluded.pushed_at, fetched_at=excluded.fetched_at,"
        " latest_release=COALESCE(NULLIF(excluded.latest_release,''), tech_radar.latest_release),"
        " release_url=COALESCE(NULLIF(excluded.release_url,''), tech_radar.release_url),"
        " is_dependency=MAX(tech_radar.is_dependency, excluded.is_dependency),"
        " is_fork=excluded.is_fork,"
        " local_version=COALESCE(NULLIF(excluded.local_version,''), tech_radar.local_version)",
        (
            repo,
            owner.get("login") or repo.split("/")[0],
            owner.get("avatar_url") or "",
            (item.get("description") or "")[:500],
            _stars,
            _forks,
            item.get("language") or "",
            json.dumps(item.get("topics") or [], ensure_ascii=False),
            item.get("html_url") or f"https://github.com/{repo}",
            item.get("homepage") or "",
            license_info.get("spdx_id") or "",
            item.get("pushed_at") or "",
            latest_release,
            release_url,
            1 if is_dependency else 0,
            1 if item.get("fork") else 0,
            local_version,
            fa,
        ),
    )
    # ★ 历史快照（只增不改；同 repo+同一轮 fetched_at 幂等覆盖）
    c.execute(
        "INSERT OR REPLACE INTO tech_radar_history(repo_full_name,fetched_at,stars,forks,language,pushed_at,latest_release,local_version)"
        " VALUES(?,?,?,?,?,?,?,?)",
        (repo, fa, _stars, _forks, item.get("language") or "", item.get("pushed_at") or "",
         latest_release, local_version),
    )
    if category:
        c.execute("INSERT OR IGNORE INTO tech_radar_tags(repo_full_name,category) VALUES(?,?)", (repo, category))


def _parse(ts: Optional[str]) -> Optional[datetime]:
    try:
        return datetime.strptime(ts, "%Y-%m-%d %H:%M:%S") if ts else None
    except Exception:  # noqa: BLE001
        return None


def _epoch_str(epoch) -> str:
    """GitHub 的 reset 是 epoch 秒 → 转本地时间字符串（失败返回空）。"""
    try:
        return datetime.fromtimestamp(int(float(epoch))).strftime("%Y-%m-%d %H:%M:%S")
    except Exception:  # noqa: BLE001
        return ""


def _backoff_from(headers: dict, default_min: int = RATE_LIMIT_BACKOFF_MIN) -> datetime:
    """按 403 响应头算退避到何时：`Retry-After`(秒) > `X-RateLimit-Reset`(epoch) > 默认分钟数。"""
    ra = str(headers.get("retry-after") or "").strip()
    if ra.isdigit():
        return datetime.now() + timedelta(seconds=int(ra))
    rst = str(headers.get("x-ratelimit-reset") or "").strip()
    if rst.isdigit():
        try:
            return datetime.fromtimestamp(int(rst))
        except Exception:  # noqa: BLE001
            pass
    return datetime.now() + timedelta(minutes=default_min)


def _github_quota(force: bool = False) -> dict:
    """预检 GitHub 配额（`/rate_limit` 不计入配额）。5 分钟内复用结果，避免每次刷新多打一发。

    这是"不被限流"的关键：先看还剩多少，不够就直接等 reset，而不是发出去吃 403。
    """
    cached, at = _get_meta("quota_json"), _parse(_get_meta("quota_at"))
    if not force and cached and at and datetime.now() - at < timedelta(minutes=5):
        try:
            return json.loads(cached)
        except Exception:  # noqa: BLE001
            pass
    try:
        data, _, _ = _get_json("/rate_limit")
    except Exception as e:  # noqa: BLE001  预检失败不阻断（当成"未知"，照常按冷却跑）
        return {"ok": False, "error": str(e)[:200]}
    res = data.get("resources") or {}
    pick = lambda key: {k: (res.get(key) or {}).get(k) for k in ("limit", "remaining", "reset")}  # noqa: E731
    out = {"ok": True, "search": pick("search"), "core": pick("core"), "at": _now()}
    try:
        c = _conn()
        try:
            _set_meta(c, "quota_json", json.dumps(out, ensure_ascii=False))
            _set_meta(c, "quota_at", out["at"])
            c.commit()
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        pass
    return out


def refresh(min_stars: int = DEFAULT_MIN_STARS, force: bool = False) -> dict:
    """抓取/刷新。五道闸，按序短路：① 退避期（不发请求）→ ② 手动 30 分钟冷却 →
    ③ 3 天缓存 → ④ 并发闸（同一时刻只跑一个）→ ⑤ 配额预检（不够就等 reset，不硬闯 403）。

    默认每 3 天一次；被限流时按 `Retry-After` / `X-RateLimit-Reset` 精确退避。
    返回里带 per-category 明细：ok=查到条数、skipped=未查、error=原因。
    **没查过的分类绝不能显示成 0 条**（那是撒谎），UI 会显示"限流/配额未抓取"。
    """
    if not init():
        return {"ok": False, "error": "技术雷达库不可用"}
    if min_stars < 0:
        min_stars = 0
    now = datetime.now()

    # ① 限流退避期：任何刷新都直接跳过（不发请求）
    until = _parse(_get_meta("rate_limited_until"))
    if until and until > now:
        return {"ok": True, "skipped": True, "reason": "rate_limited",
                "rate_limited_until": until.strftime("%Y-%m-%d %H:%M:%S"),
                "hint": f"GitHub 限流，暂停抓取至 {until.strftime('%m-%d %H:%M')}（{RATE_LIMIT_BACKOFF_MIN} 分钟退避）"}

    # ② 手动刷新冷却：避免连点
    if force:
        last_attempt = _parse(_get_meta("last_attempt_at"))
        if last_attempt and now - last_attempt < timedelta(minutes=MANUAL_COOLDOWN_MIN):
            nxt = last_attempt + timedelta(minutes=MANUAL_COOLDOWN_MIN)
            return {"ok": True, "skipped": True, "reason": "cooldown",
                    "cooldown_until": nxt.strftime("%Y-%m-%d %H:%M:%S"),
                    "hint": f"手动刷新 {MANUAL_COOLDOWN_MIN} 分钟内仅一次（下次可刷 {nxt.strftime('%m-%d %H:%M')}），避免被 GitHub 限流"}

    # ③ 自动刷新：未过期直接复用
    last = _get_meta("last_refresh_at")
    if not force and last:
        try:
            age = now - datetime.strptime(last, "%Y-%m-%d %H:%M:%S")
            if age < timedelta(minutes=CACHE_MINUTES):
                hours = int(age.total_seconds() // 3600)
                age_txt = f"{hours} 小时前" if hours < 24 else f"{hours // 24} 天前"
                return {"ok": True, "skipped": True, "last_refresh_at": last,
                        "hint": f"数据 {REFRESH_DAYS} 天内有效（{age_txt}抓取）"}
        except Exception:  # noqa: BLE001
            pass

    # ④ 并发闸：启动补抓 / 定时 / 手动可能撞在同一时刻，撞车=双倍突发，最容易吃 403
    if not _REFRESH_LOCK.acquire(blocking=False):
        return {"ok": True, "skipped": True, "reason": "busy",
                "hint": "已有抓取正在进行（约 15 秒），稍后再试"}

    try:
        # ⑤ 配额预检（/rate_limit 不消耗配额）：不够就等到 reset，绝不发出去硬闯限流
        q = _github_quota()
        need_search = len(QUERIES)
        search_rem: Optional[int] = None
        core_rem: Optional[int] = None
        if q.get("ok"):
            search_rem = int((q.get("search") or {}).get("remaining") or 0)
            core_rem = int((q.get("core") or {}).get("remaining") or 0)
            if search_rem < need_search:
                until_txt = (_epoch_str((q.get("search") or {}).get("reset"))
                             or (now + timedelta(minutes=RATE_LIMIT_BACKOFF_MIN)).strftime("%Y-%m-%d %H:%M:%S"))
                try:
                    cc = _conn()
                    try:
                        _set_meta(cc, "rate_limited_until", until_txt)
                        cc.commit()
                    finally:
                        cc.close()
                except Exception:  # noqa: BLE001
                    pass
                return {"ok": True, "skipped": True, "reason": "quota",
                        "rate_limited_until": until_txt, "quota": q,
                        "hint": f"GitHub 搜索配额只剩 {search_rem}（本轮需 {need_search}），"
                                f"已自动等到 {until_txt[5:16]} 再抓，不硬闯限流"}

        started = _now()
        errors: list[str] = []
        remaining: Optional[int] = None
        touched: list[str] = []
        detail: dict = {c["key"]: {"ok": 0, "skipped": False, "error": "", "min_stars": CATEGORY_MIN_STARS.get(c["key"], min_stars)} for c in CATEGORIES}
        rate_limited = False
        backoff_at: Optional[datetime] = None

        c = _conn()
        try:
            for idx, (category, q_, q_min) in enumerate(QUERIES):
                if rate_limited or (remaining is not None and remaining <= 1):
                    detail[category]["skipped"] = True
                    continue
                threshold = int(min_stars if q_min >= min_stars else q_min)
                url = "/search/repositories?" + urllib.parse.urlencode({
                    # fork:true —— 高星 fork（镜像/衍生）也要进雷达，不再被默认过滤掉
                    "q": f"{q_} fork:true stars:>={threshold}",
                    "sort": "stars", "order": "desc", "per_page": 15,
                })
                try:
                    data, headers, _ = _get_json(url)
                    if headers.get("X-RateLimit-Remaining"):
                        remaining = int(headers["X-RateLimit-Remaining"])
                    n = 0
                    for item in data.get("items") or []:
                        _upsert_repo(c, item, category=category, fetched_at=started)
                        n += 1
                    detail[category]["ok"] += n
                    detail[category]["min_stars"] = threshold
                    if category not in touched:
                        touched.append(category)
                except Exception as e:  # noqa: BLE001
                    msg = str(e)[:200]
                    errors.append(f"{q_} → {msg}")
                    detail[category]["error"] = msg
                    if isinstance(e, _HttpError) and e.status in (403, 429):
                        rate_limited = True
                        detail[category]["skipped"] = True
                        backoff_at = backoff_at or _backoff_from(e.headers)
                    elif "rate limit" in msg.lower() or msg.startswith("HTTP 403"):
                        rate_limited = True
                        detail[category]["skipped"] = True
                time.sleep(1.1 if idx < len(QUERIES) - 1 else 0)
                c.commit()

            # 依赖库：独立按仓库精确查询（含最新 release），走 core API（未认证 60/h）。
            # 6 小时内抓过的直接跳过；本轮要消耗多少先算出来，配额不够就整组跳过（下轮自动补）。
            dep_cut = (datetime.now() - timedelta(hours=6)).strftime("%Y-%m-%d %H:%M:%S")
            pending = []
            for dep in DEPENDENCIES:
                row = c.execute(
                    "SELECT fetched_at, latest_release FROM tech_radar WHERE repo_full_name=?", (dep["repo"],)
                ).fetchone()
                if (row and row["fetched_at"] and row["fetched_at"] >= dep_cut
                        and (row["latest_release"] or "")):
                    detail["dependencies"]["ok"] += 1   # 已有版本信息，6h 内不重复消耗配额
                    continue
                pending.append(dep)
            need_core = 2 * len(pending)   # 仓库详情 + latest release（可能 404，按上限算）
            if core_rem is not None and core_rem < need_core:
                detail["dependencies"]["skipped"] = True
                detail["dependencies"]["error"] = (
                    f"core 配额只剩 {core_rem}（本轮需 {need_core}），本次跳过依赖库，下轮自动补")
                pending = []
            for dep in pending:
                try:
                    data, _, _ = _get_json(f"/repos/{dep['repo']}")
                    release_tag, release_url = "", ""
                    try:
                        rel, _, _ = _get_json(f"/repos/{dep['repo']}/releases/latest")
                        release_tag = rel.get("tag_name") or ""
                        release_url = rel.get("html_url") or ""
                    except Exception:  # noqa: BLE001  无 release 也正常
                        pass
                    _upsert_repo(c, data, category="dependencies", is_dependency=True,
                                 local_version=dep["local"], latest_release=release_tag,
                                 release_url=release_url, fetched_at=started)
                    detail["dependencies"]["ok"] += 1
                except Exception as e:  # noqa: BLE001
                    errors.append(f"{dep['repo']} → {str(e)[:160]}")
                    detail["dependencies"]["error"] = str(e)[:200]
                    if isinstance(e, _HttpError) and e.status in (403, 429):
                        rate_limited = True
                        backoff_at = backoff_at or _backoff_from(e.headers)
                time.sleep(0.6)
                c.commit()

            # 只有真的抓成功过，才推进"上次成功时间"（避免失败也显示新鲜）
            if touched or detail["dependencies"]["ok"]:
                _set_meta(c, "last_refresh_at", started)
            _set_meta(c, "last_attempt_at", started)
            _set_meta(c, "last_detail", json.dumps(detail, ensure_ascii=False))
            _set_meta(c, "last_error", " | ".join(errors)[:1000])
            _set_meta(c, "min_stars", str(min_stars))
            _set_meta(c, "rate_limited", "1" if rate_limited else "0")
            if rate_limited:
                # 按 GitHub 返回的 Retry-After / X-RateLimit-Reset 精确退避（拿不到才用默认分钟数）
                bt = backoff_at or (datetime.now() + timedelta(minutes=RATE_LIMIT_BACKOFF_MIN))
                _set_meta(c, "rate_limited_until", bt.strftime("%Y-%m-%d %H:%M:%S"))
            else:
                _set_meta(c, "rate_limited_until", "")
            if remaining is not None:
                _set_meta(c, "rate_remaining", str(remaining))
            c.commit()

            counts = _counts(c)
        except Exception as e:  # noqa: BLE001
            logger.warning("[tech_radar] refresh 失败：%s", e)
            return {"ok": False, "error": str(e)[:300]}
        finally:
            c.close()

        return {
            "ok": bool(touched or detail["dependencies"]["ok"]),
            "errors": errors,
            "detail": detail,
            "counts": counts,
            "last_refresh_at": _get_meta("last_refresh_at"),
            "rate_limited": rate_limited,
            "rate_remaining": remaining,
            "quota": q,
            "min_stars": min_stars,
            "has_token": bool(os.getenv("GITHUB_TOKEN", "").strip()),
        }
    finally:
        _REFRESH_LOCK.release()


def _counts(c: sqlite3.Connection) -> dict:
    out = {"total": c.execute("SELECT COUNT(*) FROM tech_radar").fetchone()[0]}
    for cat in CATEGORIES:
        out[cat["key"]] = c.execute(
            "SELECT COUNT(*) FROM tech_radar_tags WHERE category=?", (cat["key"],)
        ).fetchone()[0]
    return out


def list_repos(category: str = "", min_stars: int = 0, limit: int = 60) -> list:
    if not init():
        return []
    limit = max(1, min(int(limit), 200))
    sql = ("SELECT r.* FROM tech_radar r "
           + ("JOIN tech_radar_tags t ON t.repo_full_name=r.repo_full_name AND t.category=? " if category else "")
           # "全部"里优先展示前沿技术，咱们依赖库放后面（依赖有独立页签）
           + "WHERE r.stars>=? ORDER BY r.is_dependency ASC, r.stars DESC LIMIT ?")
    args: list = ([category] if category else []) + [int(min_stars), limit]
    try:
        c = _conn(ro=True)
        try:
            rows = []
            for r in c.execute(sql, args):
                d = dict(r)
                try:
                    d["topics"] = json.loads(d.get("topics") or "[]")
                except Exception:  # noqa: BLE001
                    d["topics"] = []
                d["is_dependency"] = bool(d.get("is_dependency"))
                d["is_fork"] = bool(d.get("is_fork"))
                d["has_update"] = bool(d.get("is_dependency") and d.get("latest_release")
                                       and d.get("local_version")
                                       and d["latest_release"].lstrip("v") != str(d["local_version"]).lstrip("v"))
                rows.append(d)
            # ★ 2026-11-22 历史趋势：一次 IN 查询把返回仓库的最近 12 个快照带上
            #   （60 条 × 12 点，payload 很小；不足 2 次时前端只显示“历史 N 次”）
            if rows:
                names = [r["repo_full_name"] for r in rows]
                marks = ",".join("?" * len(names))
                hist: dict = {}
                for h in c.execute(
                    "SELECT repo_full_name, fetched_at, stars FROM tech_radar_history"
                    f" WHERE repo_full_name IN ({marks}) ORDER BY fetched_at ASC",
                    names,
                ):
                    hist.setdefault(h["repo_full_name"], []).append([h["fetched_at"], int(h["stars"] or 0)])
                for r in rows:
                    h2 = hist.get(r["repo_full_name"], [])
                    r["stars_history"] = h2[-12:]
                    r["history_count"] = len(h2)
            return rows
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def history(repo: str, limit: int = 120) -> list:
    """某仓库的历史快照（旧→新，供趋势图/审计）。只读，不写 GitHub。"""
    if not init() or not repo:
        return []
    limit = max(1, min(int(limit), 365))
    try:
        c = _conn(ro=True)
        try:
            rows = [dict(r) for r in c.execute(
                "SELECT fetched_at, stars, forks, language, pushed_at, latest_release, local_version"
                " FROM tech_radar_history WHERE repo_full_name=? ORDER BY fetched_at DESC LIMIT ?",
                (repo, limit),
            )]
            rows.reverse()   # 旧 → 新
            return rows
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def stats() -> dict:
    if not init():
        return {"total": 0, "categories": CATEGORIES, "last_refresh_at": None}
    try:
        c = _conn(ro=True)
        try:
            counts = _counts(c)
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        counts = {"total": 0}
    last = _get_meta("last_refresh_at")
    stale = True
    if last:
        try:
            stale = (datetime.now() - datetime.strptime(last, "%Y-%m-%d %H:%M:%S")) > timedelta(minutes=CACHE_MINUTES)
        except Exception:  # noqa: BLE001
            stale = True
    try:
        details = json.loads(_get_meta("last_detail") or "{}")
    except Exception:  # noqa: BLE001
        details = {}
    now = datetime.now()
    last_dt = _parse(last)
    next_at = (last_dt + timedelta(minutes=CACHE_MINUTES)).strftime("%Y-%m-%d %H:%M:%S") if last_dt else ""
    attempt_dt = _parse(_get_meta("last_attempt_at"))
    cooldown_until = (attempt_dt + timedelta(minutes=MANUAL_COOLDOWN_MIN)).strftime("%Y-%m-%d %H:%M:%S") if attempt_dt else ""
    rl_until = _get_meta("rate_limited_until") or ""
    rl_active = bool(_parse(rl_until) and _parse(rl_until) > now)
    try:
        quota = json.loads(_get_meta("quota_json") or "{}")
    except Exception:  # noqa: BLE001
        quota = {}
    return {
        "total": counts.get("total", 0),
        "counts": counts,
        "categories": CATEGORIES,
        "details": details,
        "last_refresh_at": last,
        "last_attempt_at": _get_meta("last_attempt_at") or "",
        "last_error": _get_meta("last_error") or "",
        # rate_limited = 当前是否处于退避期（此时任何刷新都会被跳过）；
        # last_rate_limited = 上一次抓取是否吃到 403（历史事实，UI 用来说明"为什么缺数据"）
        "rate_limited": rl_active,
        "last_rate_limited": _get_meta("rate_limited") == "1",
        "rate_limited_until": rl_until,
        "next_refresh_at": next_at,
        "cooldown_until": cooldown_until,
        "refresh_days": REFRESH_DAYS,
        "manual_cooldown_min": MANUAL_COOLDOWN_MIN,
        "rate_remaining": _get_meta("rate_remaining"),
        "quota": quota,   # {"ok":true,"search":{limit,remaining,reset},"core":{...},"at":...}
        "min_stars": int(_get_meta("min_stars") or DEFAULT_MIN_STARS),
        "cache_minutes": CACHE_MINUTES,
        "stale": stale,
        "has_token": bool(os.getenv("GITHUB_TOKEN", "").strip()),
    }

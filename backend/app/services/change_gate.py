# -*- coding: utf-8 -*-
"""Change Gate 后台投影（可重建，不是第二真源）。

职责：
  · 只读 `.change-gate/changes/*/manifest.json` 与 `evidence/*.json`；
  · 写入 SQLite 投影表 `change_gate_changes` / `change_gate_events`；
  · 提供列表/详情/汇总查询，供只读 API 与研发知识页使用。

边界：
  · 不执行 manifest/evidence 里的任何命令；
  · 不修改仓库文件；
  · 文件消失不删投影，标 source_missing；
  · 无仓库/无 `.change-gate` 时返回 skipped，不误报。

与 `ops_center` / `agent_audit` / `health_notify` 同源：默认 `backend/web3d.db`。
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import sqlite3
import subprocess
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]
CHANGE_ID_RE = re.compile(r"^CG-\d{8}-[A-Za-z0-9]{6}$")
TIERS = ("L0", "L1", "L2", "L3")
STATUSES = ("draft", "spec", "plan", "implement", "verify", "review", "closed", "blocked", "rolled-back")
MAX_FILE = 1024 * 1024
MAX_JSON = 64 * 1024
SECRET_RE = re.compile(
    r"(?i)(api[_-]?key|token|secret|password|authorization|cookie)\s*[:=]\s*([^\s,}\"']+)"
)
BEARER_RE = re.compile(r"(?i)(Bearer\s+)[A-Za-z0-9._\-]+")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS change_gate_changes (
  change_id        TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  tier             TEXT NOT NULL,
  status           TEXT NOT NULL,
  intent           TEXT,
  owner            TEXT,
  branch           TEXT,
  base_commit      TEXT,
  head_commit      TEXT,
  started_at       TEXT,
  closed_at        TEXT,
  reviewer         TEXT,
  review_verdict   TEXT,
  audit_status     TEXT DEFAULT '',
  manifest_hash    TEXT,
  evidence_hash    TEXT,
  evidence_status  TEXT,
  gates_json       TEXT,
  scope_files      TEXT,
  drift_files      TEXT,
  dev_item_id      TEXT,
  last_sync_run_id TEXT,
  last_audit_run_id TEXT,
  last_synced_at   TEXT,
  last_audited_at  TEXT,
  source_missing   INTEGER DEFAULT 0,
  sync_state       TEXT DEFAULT 'ok',
  sync_error       TEXT,
  truncated        INTEGER DEFAULT 0,
  manifest_json    TEXT,
  evidence_json    TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_cg_status ON change_gate_changes(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_cg_tier ON change_gate_changes(tier, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_cg_sync ON change_gate_changes(sync_state, updated_at DESC);

CREATE TABLE IF NOT EXISTS change_gate_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  change_id   TEXT NOT NULL,
  ts          TEXT NOT NULL,
  event       TEXT NOT NULL,
  actor       TEXT,
  detail_json TEXT,
  event_key   TEXT UNIQUE,
  run_id      TEXT
);
CREATE INDEX IF NOT EXISTS ix_cge_change ON change_gate_events(change_id, ts DESC);

CREATE TABLE IF NOT EXISTS change_gate_audit (
  id                 INTEGER PRIMARY KEY CHECK (id = 1),
  checked_at         TEXT,
  run_id             TEXT,
  commits_checked    INTEGER DEFAULT 0,
  commits_with_gate  INTEGER DEFAULT 0,
  commits_missing    INTEGER DEFAULT 0,
  since              TEXT,
  details_json       TEXT
);
"""

_inited_path: Optional[str] = None


def db_path() -> Path:
    return Path(os.getenv("CHANGE_GATE_DB") or (ROOT / "backend" / "web3d.db"))


def work_dir(root: Optional[Path] = None) -> Path:
    return Path(os.getenv("CHANGE_GATE_WORKDIR") or ((root or ROOT) / ".change-gate"))


def reset_for_tests() -> None:
    global _inited_path
    _inited_path = None


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _conn(ro: bool = False) -> sqlite3.Connection:
    path = db_path()
    if ro:
        conn = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True, timeout=8)
    else:
        conn = sqlite3.connect(str(path), timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def init() -> bool:
    global _inited_path
    path = db_path()
    if not path.is_file():
        return False
    key = str(path.resolve())
    if _inited_path == key:
        return True
    try:
        conn = _conn()
        try:
            conn.executescript(_SCHEMA)
            cols = {row["name"] for row in conn.execute("PRAGMA table_info(change_gate_changes)")}
            for name, ddl in (
                ("started_at", "TEXT"), ("closed_at", "TEXT"), ("reviewer", "TEXT"),
                ("review_verdict", "TEXT"), ("audit_status", "TEXT DEFAULT ''"),
            ):
                if name not in cols:
                    conn.execute(f"ALTER TABLE change_gate_changes ADD COLUMN {name} {ddl}")
            conn.commit()
        finally:
            conn.close()
        _inited_path = key
        return True
    except Exception as exc:  # noqa: BLE001
        logger.warning("[change_gate] 投影库初始化失败：%s", exc)
        return False


def _sha256_bytes(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def _redact(text: str) -> str:
    text = SECRET_RE.sub(lambda m: f"{m.group(1)}=***", text)
    return BEARER_RE.sub(lambda m: f"{m.group(1)}***", text)


def _clip(value) -> tuple[str, int]:
    text = _redact(json.dumps(value, ensure_ascii=False, default=str))
    if len(text.encode("utf-8")) > MAX_JSON:
        return json.dumps({"truncated": True}, ensure_ascii=False), 1
    return text, 0


def _read_json(file: Path) -> tuple[dict, bytes]:
    if not file.is_file():
        raise ValueError("missing_file")
    if file.stat().st_size > MAX_FILE:
        raise ValueError("file_too_large")
    raw = file.read_bytes()
    try:
        value = json.loads(raw.decode("utf-8-sig"))
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"invalid_json:{type(exc).__name__}") from exc
    if not isinstance(value, dict):
        raise ValueError("not_object")
    return value, raw


def _safe_rel(value: str) -> str:
    raw = str(value or "").replace("\\", "/").strip()
    if not raw or raw.startswith("/") or re.match(r"^[A-Za-z]:", raw):
        raise ValueError("absolute_path")
    parts = [part for part in raw.split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise ValueError("path_traversal")
    return "/".join(parts)


def _validate(manifest: dict, change_id: str) -> None:
    if manifest.get("id") != change_id:
        raise ValueError("id_mismatch")
    if not isinstance(manifest.get("title"), str) or len(manifest["title"].strip()) < 2:
        raise ValueError("title_invalid")
    if manifest.get("tier") not in TIERS:
        raise ValueError("tier_invalid")
    if manifest.get("status") not in STATUSES:
        raise ValueError("status_invalid")
    scope = manifest.get("scope")
    if not isinstance(scope, dict) or not isinstance(scope.get("files"), list):
        raise ValueError("scope_invalid")
    for item in scope["files"]:
        _safe_rel(str(item))


def _evidence_status(evidence: Optional[dict]) -> str:
    if not evidence:
        return "missing"
    for cmd in evidence.get("commands") or []:
        if cmd.get("exit") != 0:
            return "fail"
    for check in evidence.get("checks") or []:
        if check.get("required") and check.get("status") != "pass":
            return "fail"
    return "pass"


def _event(conn: sqlite3.Connection, change_id: str, event: str, actor: str,
           detail: dict, event_key: str, run_id: str = "") -> None:
    conn.execute(
        "INSERT OR IGNORE INTO change_gate_events(change_id, ts, event, actor, detail_json, event_key, run_id)"
        " VALUES(?,?,?,?,?,?,?)",
        (change_id, _now(), event, actor[:100], json.dumps(detail, ensure_ascii=False)[:4000], event_key, run_id[:64]),
    )


def _git(root: Path, args: list[str]) -> str:
    try:
        return subprocess.check_output(
            ["git", *args], cwd=str(root), stderr=subprocess.DEVNULL, timeout=15,
        ).decode("utf-8", "ignore").strip()
    except Exception:  # noqa: BLE001
        return ""


def _file_hash(root: Path, rel: str) -> str:
    try:
        rel = _safe_rel(rel)
    except ValueError:
        return "invalid"
    file = root / rel
    if not file.is_file():
        return "missing"
    raw = file.read_bytes()
    data = raw if b"\x00" in raw else raw.replace(b"\r\n", b"\n")
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def _load_config(root: Path) -> dict:
    file = root / "config" / "change-gate.json"
    if not file.is_file():
        return {}
    try:
        return json.loads(file.read_text(encoding="utf-8-sig"))
    except Exception:  # noqa: BLE001
        return {}


def _parse_dt(value: str) -> Optional[datetime]:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            dt = dt.astimezone().replace(tzinfo=None)
        return dt
    except ValueError:
        try:
            return datetime.strptime(text[:19].replace("T", " "), "%Y-%m-%d %H:%M:%S")
        except ValueError:
            return None


def _audit_one(row: sqlite3.Row, root: Path, head: str, config: dict) -> list[dict]:
    detail = _row(row, detail=True)
    change_id = row["change_id"]
    status = row["status"]
    tier = row["tier"]
    issues: list[dict] = []

    def add(code: str, severity: str, text: str) -> None:
        issues.append({"change_id": change_id, "code": code, "severity": severity, "detail": text})

    if row["source_missing"]:
        add("source_missing", "medium", "投影存在，但本地变更单文件已不存在")
    if row["sync_state"] == "error":
        add("sync_error", "medium", f"同步失败：{row['sync_error'] or ''}")

    started = _parse_dt(row["started_at"] or row["created_at"])
    limits = config.get("openTooLongHours") or {}
    limit = int(limits.get(tier) or (72 if tier == "L1" else 168))
    if started and status not in ("closed", "rolled-back"):
        age = (datetime.now() - started).total_seconds() / 3600
        if age > limit:
            add("open_too_long", "medium", f"{tier} 已打开 {age:.1f}h（阈值 {limit}h），status={status}")

    evidence = detail.get("evidence")
    if evidence is None and status in ("verify", "review", "closed"):
        add("evidence_missing", "high", "状态需要证据，但 evidence 缺失")
    if evidence:
        bad = [cmd for cmd in evidence.get("commands") or [] if cmd.get("exit") != 0]
        if bad:
            add("verify_failed", "high",
                "必跑项失败：" + "、".join(f"{cmd.get('id')}(exit={cmd.get('exit')})" for cmd in bad))
        if status != "closed":
            ev_head = str(evidence.get("headCommit") or "")
            if ev_head and head and ev_head != head:
                add("stale_evidence", "high",
                    f"evidence.headCommit={ev_head[:10]} ≠ HEAD={head[:10]}")
            changed = []
            for rel, old in (evidence.get("filesHash") or {}).items():
                if _file_hash(root, rel) != old:
                    changed.append(rel)
            if changed:
                add("stale_evidence", "high", "文件已变化：" + "、".join(changed[:8]))
    if status == "closed" and tier in ("L2", "L3") and row["review_verdict"] != "pass":
        add("review_missing", "high", "closed 但没有通过的独立复核")

    base = str(row["base_commit"] or "")
    end = str(row["head_commit"] or "") if status == "closed" and row["head_commit"] else head
    if base and end:
        if not _git(root, ["rev-parse", "--verify", f"{base}^{{commit}}"]):
            add("base_missing", "medium", f"baseCommit 不存在: {base[:10]}")
        else:
            changed = _git(root, ["diff", "--name-only", f"{base}..{end}"])
            scope = set(detail.get("scope_files") or [])
            ignore = config.get("scopeIgnore") or [".change-gate/**"]
            drift = []
            for rel in changed.splitlines():
                rel = rel.strip().replace("\\", "/")
                if not rel or rel in scope:
                    continue
                if any(_glob_match(rel, pattern) for pattern in ignore):
                    continue
                drift.append(rel)
            if drift:
                add("scope_drift", "high", "范围外改动：" + "、".join(drift[:8]))

    synced = _parse_dt(row["last_synced_at"])
    if synced and (datetime.now() - synced) > timedelta(hours=24):
        add("sync_stale", "low", f"投影超过 24h 未同步（{row['last_synced_at']}）")
    return issues


def _glob_match(file: str, pattern: str) -> bool:
    """极简 glob：支持 ** / * / ?，与 CLI 语义一致。"""
    import fnmatch
    p = str(pattern or "").replace("\\", "/")
    if "**" not in p:
        return fnmatch.fnmatchcase(file.replace("\\", "/"), p)
    regex = ""
    i = 0
    while i < len(p):
        ch = p[i]
        if ch == "*" and i + 1 < len(p) and p[i + 1] == "*":
            i += 1
            if i + 1 < len(p) and p[i + 1] == "/":
                i += 1
                regex += "(?:.*/)?"
            else:
                regex += ".*"
        elif ch == "*":
            regex += "[^/]*"
        elif ch == "?":
            regex += "[^/]"
        elif ch in ".+()|{}[]^$\\":
            regex += "\\" + ch
        else:
            regex += ch
        i += 1
    import re as _re
    return bool(_re.match(f"^{regex}$", file.replace("\\", "/")))


def _commit_coverage(root: Path, config: dict) -> dict:
    """近 N 天代码提交里，有多少带 Change-Gate trailer（只统计代码，不统计文档）。"""
    cfg = config.get("commitAudit") or {}
    lookback = max(1, int(cfg.get("lookbackDays") or 7))
    if cfg.get("enabled") is False:
        return {"checked": 0, "with_gate": 0, "missing": 0, "percent": 0,
                "since": "", "missing_commits": []}
    cutoff = datetime.now() - timedelta(days=lookback)
    since_text = str(cfg.get("trailerSince") or "").strip()
    try:
        adoption = datetime.fromisoformat(since_text)
        if adoption > cutoff:
            cutoff = adoption
    except ValueError:
        pass
    since_arg = cutoff.strftime("%Y-%m-%dT00:00:00")
    out = _git(root, [
        "log", f"--since={since_arg}", "--no-merges",
        "--pretty=format:%x1e%H%x1f%s%x1f%b%x1f", "--name-only",
    ])
    if not out:
        return {"checked": 0, "with_gate": 0, "missing": 0, "percent": 0,
                "since": since_arg[:10], "missing_commits": []}
    ignore = list(config.get("scopeIgnore") or []) + ["docs/**", "**/*.md", "outputs/**"]
    checked = with_gate = 0
    missing_commits = []
    for record in out.split("\x1e"):
        if not record.strip():
            continue
        parts = record.split("\x1f")
        if len(parts) < 4:
            continue
        commit, subject, body, files_blob = parts[0], parts[1], parts[2], parts[3]
        files = [line.strip().replace("\\", "/") for line in files_blob.splitlines() if line.strip()]
        code_files = [f for f in files if not any(_glob_match(f, pattern) for pattern in ignore)]
        if not code_files:
            continue
        checked += 1
        if re.search(r"Change-Gate:\s*CG-\d{8}-[A-Za-z0-9]{6}", body or "", re.I):
            with_gate += 1
        elif len(missing_commits) < 5:
            missing_commits.append({"commit": commit[:10], "subject": subject[:120]})
    missing = checked - with_gate
    return {
        "checked": checked,
        "with_gate": with_gate,
        "missing": missing,
        "percent": round(with_gate * 100 / checked) if checked else 0,
        "since": since_arg[:10],
        "missing_commits": missing_commits,
    }


def audit(limit: int = 200, max_age_hours: int = 48, run_id: str = "",
          root: Optional[Path] = None) -> dict:
    """只读判定投影数据问题；写回审计状态与事件，不执行命令、不改仓库。"""
    if not init():
        return {"ok": False, "error": "projection_db_missing", "checked": 0,
                "clean": False, "counts": {}, "issues": []}
    root_path = Path(root or os.getenv("CHANGE_GATE_ROOT") or ROOT)
    limit = max(1, min(int(limit or 200), 500))
    cutoff = (datetime.now() - timedelta(hours=max(1, int(max_age_hours or 48)))).strftime("%Y-%m-%d %H:%M:%S")
    head = _git(root_path, ["rev-parse", "HEAD"])
    config = _load_config(root_path)
    coverage = _commit_coverage(root_path, config)
    issues: list[dict] = []
    checked = 0
    conn = _conn()
    try:
        # 历史 closed 单据不再参与巡检；清掉旧审计状态，避免健康项长期挂着
        conn.execute(
            "UPDATE change_gate_changes SET audit_status='', drift_files='[]'"
            " WHERE status='closed' AND COALESCE(closed_at, updated_at)<?",
            (cutoff,),
        )
        rows = conn.execute(
            "SELECT * FROM change_gate_changes WHERE status!='closed' OR updated_at>=?"
            " ORDER BY updated_at DESC LIMIT ?", (cutoff, limit),
        ).fetchall()
        for row in rows:
            checked += 1
            row_issues = _audit_one(row, root_path, head, config)
            issues.extend(row_issues)
            codes = {item["code"] for item in row_issues}
            status = "fail" if codes & {"verify_failed", "scope_drift", "stale_evidence",
                                        "review_missing", "evidence_missing"} else (
                "warn" if codes else "ok"
            )
            drift = []
            for item in row_issues:
                if item["code"] == "scope_drift":
                    drift = [part.strip() for part in item["detail"].replace("范围外改动：", "").split("、") if part.strip()]
            conn.execute(
                "UPDATE change_gate_changes SET last_audited_at=?, last_audit_run_id=?,"
                " audit_status=?, drift_files=? WHERE change_id=?",
                (_now(), run_id[:64], status, json.dumps(drift, ensure_ascii=False)[:4000], row["change_id"]),
            )
        conn.execute(
            "INSERT INTO change_gate_audit(id,checked_at,run_id,commits_checked,"
            " commits_with_gate,commits_missing,since,details_json)"
            " VALUES(1,?,?,?,?,?,?,?)"
            " ON CONFLICT(id) DO UPDATE SET checked_at=excluded.checked_at,"
            " run_id=excluded.run_id, commits_checked=excluded.commits_checked,"
            " commits_with_gate=excluded.commits_with_gate, commits_missing=excluded.commits_missing,"
            " since=excluded.since, details_json=excluded.details_json",
            (_now(), run_id[:64], coverage["checked"], coverage["with_gate"],
             coverage["missing"], coverage["since"],
             json.dumps(coverage["missing_commits"], ensure_ascii=False)[:4000]),
        )
        conn.commit()
    finally:
        conn.close()
    counts: dict[str, int] = {}
    for item in issues:
        counts[item["code"]] = counts.get(item["code"], 0) + 1
    return {"ok": True, "checked": checked, "clean": not issues, "counts": counts,
            "issues": issues[:100], "coverage": coverage}


def sync(limit: int = 500, dry_run: bool = False, run_id: str = "",
         root: Optional[Path] = None) -> dict:
    """只读工作区文件，幂等写入投影。无目录时 skipped；单文件错误不阻断其他单。"""
    if not init():
        return {"ok": False, "error": "projection_db_missing", "checked": 0}

    root_path = Path(root or os.getenv("CHANGE_GATE_ROOT") or ROOT)
    changes_dir = work_dir(root_path) / "changes"
    if not changes_dir.is_dir():
        return {"ok": True, "skipped": True, "reason": "workspace_not_found",
                "checked": 0, "inserted": 0, "updated": 0, "unchanged": 0,
                "errors": [], "source_missing": 0, "dry_run": dry_run}

    limit = max(1, min(int(limit or 500), 2000))
    dirs = sorted([p for p in changes_dir.iterdir() if p.is_dir() and CHANGE_ID_RE.match(p.name)],
                  key=lambda p: p.name)
    complete = len(dirs) <= limit
    dirs = dirs[:limit]
    seen: list[str] = []
    errors: list[dict] = []
    inserted = updated = unchanged = missing = 0

    conn = _conn()
    try:
        for folder in dirs:
            change_id = folder.name
            seen.append(change_id)
            try:
                manifest, raw_manifest = _read_json(folder / "manifest.json")
                _validate(manifest, change_id)
                evidence = None
                raw_evidence = b""
                ev_file = work_dir(root_path) / "evidence" / f"{change_id}.json"
                if ev_file.is_file():
                    evidence, raw_evidence = _read_json(ev_file)
                manifest_hash = _sha256_bytes(raw_manifest)
                evidence_hash = _sha256_bytes(raw_evidence) if raw_evidence else ""
                gates = manifest.get("gates") or []
                scope_files = [_safe_rel(str(item)) for item in manifest["scope"]["files"]]
                manifest_json, truncated = _clip(manifest)
                evidence_json, ev_truncated = _clip(evidence) if evidence else ("", 0)
                truncated = max(truncated, ev_truncated)
                evidence_status = _evidence_status(evidence)
                review = manifest.get("review") or {}
                reviewer = str(review.get("reviewer") or "")[:100]
                review_verdict = str(review.get("verdict") or "")[:10]
                started_at = str(manifest.get("startedAt") or "")[:40]
                closed_at = str(manifest.get("closedAt") or "")[:40]
                row = conn.execute(
                    "SELECT manifest_hash, evidence_hash, source_missing FROM change_gate_changes WHERE change_id=?",
                    (change_id,),
                ).fetchone()
                same = bool(row and row["manifest_hash"] == manifest_hash
                            and row["evidence_hash"] == evidence_hash and not row["source_missing"])
                if same:
                    unchanged += 1
                    continue
                action = "updated" if row else "inserted"
                if dry_run:
                    inserted += 1 if not row else 0
                    updated += 1 if row else 0
                    continue
                now = _now()
                conn.execute(
                    """INSERT INTO change_gate_changes(
                        change_id,title,tier,status,started_at,closed_at,intent,owner,branch,
                        base_commit,head_commit,reviewer,review_verdict,manifest_hash,evidence_hash,
                        evidence_status,gates_json,scope_files,drift_files,dev_item_id,
                        last_sync_run_id,last_synced_at,source_missing,sync_state,sync_error,
                        truncated,manifest_json,evidence_json,created_at,updated_at)
                    VALUES(
                        :change_id,:title,:tier,:status,:started_at,:closed_at,:intent,:owner,:branch,
                        :base_commit,:head_commit,:reviewer,:review_verdict,:manifest_hash,:evidence_hash,
                        :evidence_status,:gates_json,:scope_files,:drift_files,:dev_item_id,
                        :last_sync_run_id,:last_synced_at,0,'ok','',
                        :truncated,:manifest_json,:evidence_json,:created_at,:updated_at)
                    ON CONFLICT(change_id) DO UPDATE SET
                        title=excluded.title, tier=excluded.tier, status=excluded.status,
                        started_at=excluded.started_at, closed_at=excluded.closed_at,
                        intent=excluded.intent, owner=excluded.owner, branch=excluded.branch,
                        base_commit=excluded.base_commit, head_commit=excluded.head_commit,
                        reviewer=excluded.reviewer, review_verdict=excluded.review_verdict,
                        manifest_hash=excluded.manifest_hash, evidence_hash=excluded.evidence_hash,
                        evidence_status=excluded.evidence_status, gates_json=excluded.gates_json,
                        scope_files=excluded.scope_files,
                        dev_item_id=COALESCE(excluded.dev_item_id, change_gate_changes.dev_item_id),
                        last_sync_run_id=COALESCE(NULLIF(excluded.last_sync_run_id,''),
                                                  change_gate_changes.last_sync_run_id),
                        last_synced_at=excluded.last_synced_at, source_missing=0,
                        sync_state='ok', sync_error='', truncated=excluded.truncated,
                        manifest_json=excluded.manifest_json, evidence_json=excluded.evidence_json,
                        audit_status=CASE
                            WHEN COALESCE(change_gate_changes.manifest_hash,'') <>
                                 COALESCE(excluded.manifest_hash,'')
                              OR COALESCE(change_gate_changes.evidence_hash,'') <>
                                 COALESCE(excluded.evidence_hash,'')
                            THEN '' ELSE change_gate_changes.audit_status END,
                        updated_at=excluded.updated_at""",
                    {
                        "change_id": change_id,
                        "title": manifest["title"][:200],
                        "tier": manifest["tier"],
                        "status": manifest["status"],
                        "started_at": started_at,
                        "closed_at": closed_at,
                        "intent": str(manifest.get("intent") or "")[:40],
                        "owner": str(manifest.get("owner") or "")[:100],
                        "branch": str(manifest.get("branch") or "")[:200],
                        "base_commit": str(manifest.get("baseCommit") or "")[:64],
                        "head_commit": str(manifest.get("headCommit") or "")[:64],
                        "reviewer": reviewer,
                        "review_verdict": review_verdict,
                        "manifest_hash": manifest_hash,
                        "evidence_hash": evidence_hash,
                        "evidence_status": evidence_status,
                        "gates_json": json.dumps(gates, ensure_ascii=False)[:4000],
                        "scope_files": json.dumps(scope_files, ensure_ascii=False)[:8000],
                        "drift_files": "[]",
                        "dev_item_id": str(manifest.get("devItemId") or "")[:36] or None,
                        "last_sync_run_id": run_id[:64],
                        "last_synced_at": now,
                        "truncated": truncated,
                        "manifest_json": manifest_json,
                        "evidence_json": evidence_json,
                        "created_at": now,
                        "updated_at": now,
                    },
                )
                key = f"{change_id}|synced|{manifest_hash}|{evidence_hash}"
                _event(conn, change_id, "synced", run_id or "system",
                       {"action": action, "evidence_status": evidence_status}, key, run_id)
                if row:
                    updated += 1
                else:
                    inserted += 1
            except ValueError as exc:
                errors.append({"change_id": change_id, "error": str(exc)})
                if not dry_run:
                    conn.execute(
                        "UPDATE change_gate_changes SET sync_state='error', sync_error=?, updated_at=?"
                        " WHERE change_id=?", (str(exc)[:300], _now(), change_id),
                    )
            except Exception as exc:  # noqa: BLE001
                logger.warning("[change_gate] 同步 %s 失败：%s", change_id, exc)
                errors.append({"change_id": change_id, "error": f"internal:{type(exc).__name__}"})

        missing = 0
        if complete and not dry_run:
            rows = conn.execute("SELECT change_id FROM change_gate_changes WHERE source_missing=0").fetchall()
            for row in rows:
                if row["change_id"] not in seen:
                    conn.execute(
                        "UPDATE change_gate_changes SET source_missing=1, sync_state='partial',"
                        " sync_error='source_missing', updated_at=? WHERE change_id=?",
                        (_now(), row["change_id"]),
                    )
                    missing += 1
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return {
        "ok": True,
        "skipped": False,
        "checked": len(dirs),
        "inserted": inserted,
        "updated": updated,
        "unchanged": unchanged,
        "errors": errors[:50],
        "source_missing": missing if complete and not dry_run else 0,
        "dry_run": dry_run,
    }


def _row(row: sqlite3.Row, detail: bool = False) -> dict:
    out = dict(row)
    for key in ("gates_json", "scope_files", "drift_files"):
        raw = out.pop(key, None)
        target = {"gates_json": "gates", "scope_files": "scope_files", "drift_files": "drift_files"}[key]
        try:
            out[target] = json.loads(raw) if raw else ([] if key != "drift_files" else [])
        except Exception:  # noqa: BLE001
            out[target] = []
    if detail:
        for key, target in (("manifest_json", "manifest"), ("evidence_json", "evidence")):
            raw = out.pop(key, None)
            try:
                out[target] = json.loads(raw) if raw else None
            except Exception:  # noqa: BLE001
                out[target] = None
    else:
        out.pop("manifest_json", None)
        out.pop("evidence_json", None)
    out["source_missing"] = bool(out.get("source_missing"))
    return out


def list_changes(status: str = "", tier: str = "", q: str = "",
                 limit: int = 100, offset: int = 0) -> dict:
    if not init():
        return {"items": [], "total": 0, "error": "projection_db_missing"}
    where, args = [], []
    if status:
        where.append("status=?"); args.append(status)
    if tier:
        where.append("tier=?"); args.append(tier)
    if q:
        where.append("(title LIKE ? OR change_id LIKE ? OR owner LIKE ?)")
        term = f"%{q.strip()}%"
        args.extend([term, term, term])
    clause = f" WHERE {' AND '.join(where)}" if where else ""
    limit = max(1, min(int(limit or 100), 200))
    offset = max(0, int(offset or 0))
    conn = _conn(ro=True)
    try:
        total = conn.execute(f"SELECT COUNT(*) AS n FROM change_gate_changes{clause}", tuple(args)).fetchone()["n"]
        rows = conn.execute(
            f"SELECT * FROM change_gate_changes{clause} ORDER BY updated_at DESC LIMIT ? OFFSET ?",
            tuple(args + [limit, offset]),
        ).fetchall()
        return {"items": [_row(row) for row in rows], "total": total}
    finally:
        conn.close()


def get_change(change_id: str) -> Optional[dict]:
    if not CHANGE_ID_RE.match(change_id) or not init():
        return None
    conn = _conn(ro=True)
    try:
        row = conn.execute("SELECT * FROM change_gate_changes WHERE change_id=?", (change_id,)).fetchone()
        if not row:
            return None
        events = conn.execute(
            "SELECT ts, event, actor, detail_json, run_id FROM change_gate_events"
            " WHERE change_id=? ORDER BY id DESC LIMIT 100", (change_id,),
        ).fetchall()
        out = _row(row, detail=True)
        out["events"] = []
        for event in events:
            item = dict(event)
            try:
                item["detail"] = json.loads(item.pop("detail_json") or "{}")
            except Exception:  # noqa: BLE001
                item["detail"] = {}
            out["events"].append(item)
        return out
    finally:
        conn.close()


def summary() -> dict:
    zero = {"checked": 0, "with_gate": 0, "missing": 0, "percent": 0,
            "since": "", "checked_at": None, "missing_commits": []}
    if not init():
        return {"total": 0, "by_status": {}, "by_tier": {}, "source_missing": 0,
                "sync_error": 0, "last_synced_at": None, "last_audited_at": None,
                "coverage": zero, "error": "projection_db_missing"}
    conn = _conn(ro=True)
    try:
        total = conn.execute("SELECT COUNT(*) AS n FROM change_gate_changes").fetchone()["n"]
        by_status = {row["status"]: row["n"] for row in conn.execute(
            "SELECT status, COUNT(*) AS n FROM change_gate_changes GROUP BY status")}
        by_tier = {row["tier"]: row["n"] for row in conn.execute(
            "SELECT tier, COUNT(*) AS n FROM change_gate_changes GROUP BY tier")}
        source_missing = conn.execute(
            "SELECT COUNT(*) AS n FROM change_gate_changes WHERE source_missing=1").fetchone()["n"]
        sync_error = conn.execute(
            "SELECT COUNT(*) AS n FROM change_gate_changes WHERE sync_state='error'").fetchone()["n"]
        audit_fail = conn.execute(
            "SELECT COUNT(*) AS n FROM change_gate_changes WHERE audit_status='fail'").fetchone()["n"]
        audit_warn = conn.execute(
            "SELECT COUNT(*) AS n FROM change_gate_changes WHERE audit_status='warn'").fetchone()["n"]
        last_synced = conn.execute(
            "SELECT MAX(last_synced_at) AS t FROM change_gate_changes").fetchone()["t"]
        last_audited = conn.execute(
            "SELECT MAX(last_audited_at) AS t FROM change_gate_changes").fetchone()["t"]
        audit_row = conn.execute("SELECT * FROM change_gate_audit WHERE id=1").fetchone()
        coverage = dict(zero)
        if audit_row:
            checked = int(audit_row["commits_checked"] or 0)
            with_gate = int(audit_row["commits_with_gate"] or 0)
            coverage = {
                "checked": checked,
                "with_gate": with_gate,
                "missing": int(audit_row["commits_missing"] or 0),
                "percent": round(with_gate * 100 / checked) if checked else 0,
                "since": audit_row["since"] or "",
                "checked_at": audit_row["checked_at"],
                "missing_commits": json.loads(audit_row["details_json"] or "[]"),
            }
            last_audited = last_audited or audit_row["checked_at"]
        return {"total": total, "by_status": by_status, "by_tier": by_tier,
                "source_missing": source_missing, "sync_error": sync_error,
                "audit_fail": audit_fail, "audit_warn": audit_warn,
                "last_synced_at": last_synced, "last_audited_at": last_audited,
                "coverage": coverage}
    finally:
        conn.close()


def link_dev_item(change_id: str, dev_item_id: str, actor: str = "", run_id: str = "") -> bool:
    if not CHANGE_ID_RE.match(change_id) or not dev_item_id or not init():
        return False
    conn = _conn()
    try:
        cur = conn.execute(
            "UPDATE change_gate_changes SET dev_item_id=?, updated_at=? WHERE change_id=?",
            (str(dev_item_id)[:36], _now(), change_id),
        )
        if cur.rowcount <= 0:
            return False
        _event(conn, change_id, "linked", actor or "system",
               {"dev_item_id": dev_item_id}, f"{change_id}|linked|{dev_item_id}", run_id)
        conn.commit()
        return True
    finally:
        conn.close()


def health_rows(limit: int = 50) -> list[dict]:
    """给健康巡检用的只读摘要：不建表、不写库；表不存在时返回空。"""
    if not db_path().is_file():
        return []
    limit = max(1, min(int(limit or 50), 200))
    try:
        conn = _conn(ro=True)
    except Exception:  # noqa: BLE001
        return []
    try:
        exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='change_gate_changes'"
        ).fetchone()
        if not exists:
            return []
        rows = conn.execute(
            "SELECT change_id,title,tier,status,audit_status,source_missing,sync_state,"
            " sync_error,drift_files,evidence_status,last_audited_at"
            " FROM change_gate_changes"
            " WHERE audit_status IN ('fail','warn') OR source_missing=1 OR sync_state='error'"
            " ORDER BY updated_at DESC LIMIT ?", (limit,),
        ).fetchall()
        out = []
        for row in rows:
            item = dict(row)
            try:
                item["drift_files"] = json.loads(item.get("drift_files") or "[]")
            except Exception:  # noqa: BLE001
                item["drift_files"] = []
            item["source_missing"] = bool(item.get("source_missing"))
            out.append(item)
        return out
    except Exception:  # noqa: BLE001
        return []
    finally:
        conn.close()

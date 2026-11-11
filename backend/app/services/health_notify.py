# -*- coding: utf-8 -*-
"""告警通知引擎（检测 → 通知 的闭环，借鉴 Uptime Kuma / Alertmanager 的核心降噪思路）。

为什么需要它（雪中送炭，而非锦上添花）：
  巡检发现问题若没人知道 = 白巡检。成熟监控（Uptime Kuma / Alertmanager）最核心的能力
  不是"能测"，而是"出事能在正确的时间、以正确的方式通知到正确的人，且不制造告警轰炸"。

本模块只做三件最要紧的事（其余一律不做，避免画蛇添足）：
  1. **跃迁才通知**：绿色→黄/红、黄→红（恶化）才推；持续同状态不重复推（去重）。
  2. **防抖动**：连续 N 次不健康才告警（flap_threshold），避免网络抖动/单次误报半夜惊魂。
  3. **恢复通知**：从非健康回到绿色时告知"转危为安"（可选）。
配置默认关闭（零影响）；支持多渠道 webhook：企业微信/钉钉/飞书/Slack/自定义。

安全：发送失败只记审计、绝不影响巡检主流程（巡检结果永远优先落库）。
"""
import json
from loguru import logger
import sqlite3
import time
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Optional

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

DEFAULT_CONFIG = {
    "enabled": False,
    "channels": [],          # [{type: wecom|dingtalk|feishu|slack|generic, url, name?}]
    "flap_threshold": 1,     # 连续 N 次不健康才告警（1=首次即告警）
    "notify_recovery": True, # 恢复时也通知
}

_SUPPORTED = ("wecom", "dingtalk", "feishu", "slack", "generic")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS health_notify (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  enabled         INTEGER DEFAULT 0,
  channels        TEXT DEFAULT '[]',
  flap_threshold  INTEGER DEFAULT 1,
  notify_recovery INTEGER DEFAULT 1,
  updated_at      TEXT
);
"""

_RANK = {"green": 0, "yellow": 1, "red": 2}


def _conn(ro: bool = False):
    if ro and DB.is_file():
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=8)
    else:
        c = sqlite3.connect(str(DB), timeout=10)
    c.row_factory = sqlite3.Row
    return c


def init() -> bool:
    if not DB.is_file():
        return False
    try:
        c = _conn()
        try:
            c.executescript(_SCHEMA)
            c.execute(
                "INSERT OR IGNORE INTO health_notify(id, enabled, channels, flap_threshold,"
                " notify_recovery, updated_at) VALUES(1,0,'[]',1,1,?)",
                (datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"),),
            )
            c.commit()
        finally:
            c.close()
        return True
    except Exception as _e:  # noqa: BLE001
        # ★ 这里返回 False 会让**整个巡检通知功能静默停用**（配置读写都提前 return 默认值，
        #   界面看不出任何异常），所以失败原因必须留痕；行为保持不变（仍返回 False）。
        logger.warning(f"[health] 通知模块初始化失败，通知功能本次不生效: {type(_e).__name__}: {_e}")
        return False


# ---------------------------------------------------------------- 配置
def get_config() -> dict:
    out = dict(DEFAULT_CONFIG)
    if not init():
        return out
    try:
        c = _conn(ro=True)
        try:
            r = c.execute("SELECT * FROM health_notify WHERE id=1").fetchone()
            if r:
                out["enabled"] = bool(r["enabled"])
                out["channels"] = _safe_json(r["channels"], [])
                out["flap_threshold"] = max(1, int(r["flap_threshold"] or 1))
                out["notify_recovery"] = bool(r["notify_recovery"])
                out["updated_at"] = r["updated_at"]
        finally:
            c.close()
    except Exception as _e:  # noqa: BLE001
        logger.warning(f"[health] 通知配置读取失败，按默认配置运行: {type(_e).__name__}: {_e}")
    return out


def set_config(patch: dict) -> dict:
    if not init():
        return get_config()
    cur = get_config()
    enabled = bool(patch.get("enabled", cur["enabled"]))
    recovery = bool(patch.get("notify_recovery", cur["notify_recovery"]))
    try:
        threshold = max(1, min(int(patch.get("flap_threshold", cur["flap_threshold"])), 20))
    except (TypeError, ValueError):
        threshold = cur["flap_threshold"]
    channels = patch.get("channels", cur["channels"])
    if not isinstance(channels, list):
        channels = cur["channels"]
    clean = []
    for ch in channels:
        if not isinstance(ch, dict):
            continue
        ctype = str(ch.get("type") or "generic").strip().lower()
        url = str(ch.get("url") or "").strip()
        if not url or not url.startswith("http"):
            continue
        if ctype not in _SUPPORTED:
            ctype = "generic"
        clean.append({"type": ctype, "url": url, "name": str(ch.get("name") or "")[:40]})
    try:
        c = _conn()
        try:
            c.execute(
                "UPDATE health_notify SET enabled=?, channels=?, flap_threshold=?,"
                " notify_recovery=?, updated_at=? WHERE id=1",
                (1 if enabled else 0, json.dumps(clean, ensure_ascii=False), threshold,
                 1 if recovery else 0, datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")),
            )
            c.commit()
        finally:
            c.close()
    except Exception as _e:  # noqa: BLE001
        logger.error(f"[health] 通知配置保存失败（界面显示已保存，实际未落库）: {type(_e).__name__}: {_e}")
    return get_config()


# ---------------------------------------------------------------- 决策（纯函数，可单测）
def decide(prev_status: str, cur_status: str, trailing_unhealthy: int,
           threshold: int = 1, notify_recovery: bool = True) -> Optional[str]:
    """判断本次是否要通知：返回 'alert' | 'recovery' | None。纯函数，便于单测。

    · cur=green 且上轮非绿 → recovery（若开启）
    · cur 非绿：连续不健康次数正好达到阈值 → alert（首次跨阈值；持续不重复）
                 或 次数超过阈值且严重级升级（黄→红）→ alert（升级提醒）
    """
    threshold = max(1, int(threshold or 1))
    if cur_status == "green":
        if prev_status != "green" and notify_recovery:
            return "recovery"
        return None
    if trailing_unhealthy == threshold:
        return "alert"
    if trailing_unhealthy > threshold and _RANK.get(cur_status, 1) > _RANK.get(prev_status, 0):
        return "alert"
    return None


def build_message(rep: dict, event: str) -> str:
    counts = rep.get("counts") or {}
    status = rep.get("status") or "green"
    color = {"red": "🔴 高危", "yellow": "🟡 降级", "green": "🟢 健康"}.get(status, status)
    head = ("✅ 已恢复 · 平台巡检" if event == "recovery"
            else "🚨 平台巡检告警")
    lines = [
        f"{head}（{color}）",
        f"时间：{rep.get('ts') or time.strftime('%Y-%m-%d %H:%M:%S')}"
        f" ｜ 触发：{rep.get('trigger') or '-'}",
        f"问题合计 {counts.get('total', 0)}（高 {counts.get('high', 0)} / "
        f"中 {counts.get('medium', 0)} / 低 {counts.get('low', 0)}）",
    ]
    # 静默/抑制不等于问题消失：状态转绿时必须如实标注，避免"假恢复"
    _sup = int(counts.get("suppressed") or 0)
    if _sup > 0:
        lines.append(f"注意：其中 {_sup} 项已按规则静默/抑制，未计入状态色"
                     f"（静默 {int(counts.get('silenced') or 0)} / 抑制 {int(counts.get('inhibited') or 0)}）。"
                     + ("因此本次「已恢复」仅表示没有活跃问题，不代表问题已消失。" if event == "recovery" else ""))
    issues = rep.get("issues") or []
    if issues:
        lines.append("—— 主要问题 ——")
        for it in issues[:8]:
            sev = {"high": "高", "medium": "中", "low": "低"}.get(it.get("severity"), "?")
            mark = "（已静默）" if it.get("silenced") else (f"（已抑制·根因 {it.get('inhibited_by')}）" if it.get("inhibited_by") else "")
            lines.append(f"[{sev}] {it.get('scope_cn') or it.get('scope')}·{it.get('kind')}"
                         f"：{(it.get('subject') or '')} {(it.get('detail') or '')[:60]}{mark}")
        if len(issues) > 8:
            lines.append(f"…另有 {len(issues) - 8} 条，详见后台「平台健康巡检」")
    return "\n".join(lines)


def format_payload(ctype: str, text: str, rep: dict, event: str) -> dict:
    """按渠道类型构造 webhook 报文（纯函数，可单测）。"""
    if ctype == "wecom":
        return {"msgtype": "markdown", "markdown": {"content": text}}
    if ctype == "dingtalk":
        return {"msgtype": "markdown", "markdown": {"title": "平台巡检", "text": text}}
    if ctype == "feishu":
        return {"msg_type": "text", "content": {"text": text}}
    if ctype == "slack":
        return {"text": text}
    return {"text": text, "event": event, "status": rep.get("status"), "ts": rep.get("ts")}


def _post(url: str, payload: dict, timeout: float = 6.0) -> tuple:
    """发送到 webhook；返回 (ok, 说明)。企业微信/钉钉 200 也可能是 errcode!=0，需判体内错误。"""
    try:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(url, data=data, method="POST",
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", "replace")
            code = getattr(resp, "status", resp.getcode())
        if not (200 <= int(code) < 300):
            return False, f"HTTP {code}"
        try:
            j = json.loads(body)
            ec = j.get("errcode", j.get("code", 0))
            if isinstance(ec, int) and ec != 0:
                return False, f"平台返回错误 errcode={ec}: {j.get('errmsg') or j.get('msg') or ''}"[:120]
        except Exception:  # noqa: BLE001
            pass
        return True, "ok"
    except Exception as e:  # noqa: BLE001
        return False, f"{type(e).__name__}: {e}"[:150]


def send_to_channels(cfg: dict, rep: dict, event: str) -> list:
    """向所有已配置渠道发送一条通知，返回每个渠道的结果（不抛异常）。"""
    text = build_message(rep, event)
    results = []
    for ch in (cfg.get("channels") or []):
        ctype = ch.get("type") or "generic"
        url = ch.get("url") or ""
        if not url:
            continue
        ok, msg = _post(url, format_payload(ctype, text, rep, event))
        results.append({"type": ctype, "name": ch.get("name") or "", "ok": ok, "msg": msg})
    return results


def send_test(cfg: Optional[dict] = None) -> list:
    """给后台「测试发送」按钮用：发一条样例通知，验证渠道是否真能通。"""
    cfg = cfg or get_config()
    sample = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "trigger": "test",
              "status": "yellow", "counts": {"total": 1, "high": 0, "medium": 1, "low": 0},
              "issues": [{"severity": "medium", "scope": "pipeline", "scope_cn": "转换流水线",
                          "kind": "notify_test", "subject": "样例",
                          "detail": "这是一条测试通知，收到说明告警渠道配置正确。"}]}
    return send_to_channels(cfg, sample, "alert")


# ---------------------------------------------------------------- 与巡检挂钩
def maybe_notify(rep: dict) -> list:
    """巡检落库后调用：按历史与配置决定是否通知。返回发送结果（始终不抛异常）。

    仅在 persist=True 的真实巡检后调用（预览不开通知），从而只在"状态变化"时打扰人。
    """
    try:
        cfg = get_config()
        if not cfg.get("enabled") or not cfg.get("channels"):
            return []
        from app.services import health_store as hs
        runs = hs.list_runs(20)
        if not runs:
            return []
        cur_status = runs[0]["status"] if runs else rep.get("status", "green")
        prev_status = runs[1]["status"] if len(runs) > 1 else "green"
        trailing = 0
        for r in runs:  # 最新在前，统计连续不健康
            if (r.get("status") or "green") == "green":
                break
            trailing += 1
        event = decide(prev_status, cur_status, trailing,
                       int(cfg.get("flap_threshold") or 1), bool(cfg.get("notify_recovery")))
        if not event:
            return []
        return send_to_channels(cfg, rep, event)
    except Exception:  # noqa: BLE001 —— 通知故障绝不影响巡检
        return []


def _safe_json(raw, default):
    try:
        v = json.loads(raw) if isinstance(raw, str) else raw
        return v if isinstance(v, type(default)) else default
    except Exception:  # noqa: BLE001
        return default

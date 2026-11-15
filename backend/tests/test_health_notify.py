"""
告警通知引擎 · 纯逻辑单元测试（不依赖外部网络；不真的发 HTTP）
覆盖：跃迁/防抖/升级/恢复决策、消息与各渠道报文格式、死信开关新鲜度判定。
"""
import pytest

from app.services import health_notify as hn
from app.services import platform_health as ph


# ---------------------------------------------------------------- 决策（去重/防抖/恢复）
@pytest.mark.parametrize("prev,cur,trailing,thr,recovery,expect", [
    ("green", "red", 1, 1, True, "alert"),      # 首次高危，阈值1 → 立即告警
    ("green", "red", 1, 2, True, None),         # 阈值2，首次未达 → 不告警（防抖）
    ("red", "red", 2, 2, True, "alert"),        # 第2次达阈值 → 告警
    ("red", "red", 3, 2, True, None),           # 持续同状态 → 去重不重复告警
    ("yellow", "red", 3, 2, True, "alert"),     # 级别升级(黄→红) → 提醒
    ("red", "green", 0, 2, True, "recovery"),   # 转好 → 恢复通知
    ("red", "green", 0, 2, False, None),        # 关闭恢复通知 → 不发
    ("green", "green", 0, 1, True, None),       # 一直健康 → 不发
])
def test_decide(prev, cur, trailing, thr, recovery, expect):
    assert hn.decide(prev, cur, trailing, thr, recovery) == expect


# ---------------------------------------------------------------- 消息 / 报文格式
def _rep():
    return {"ts": "2026-11-04 12:00:00", "trigger": "auto", "status": "red",
            "counts": {"total": 2, "high": 1, "medium": 1, "low": 0},
            "issues": [
                {"severity": "high", "scope": "pipeline", "scope_cn": "转换流水线",
                 "kind": "zombie_record", "subject": "task-1", "detail": "失联"},
                {"severity": "medium", "scope": "media", "scope_cn": "媒体",
                 "kind": "dep", "subject": "opencv", "detail": "缺失"},
            ]}


def test_build_message_contains_core():
    msg = hn.build_message(_rep(), "alert")
    assert "告警" in msg and "高 1" in msg and "task-1" in msg


def test_build_message_recovery():
    msg = hn.build_message(_rep(), "recovery")
    assert "恢复" in msg


@pytest.mark.parametrize("ctype", ["wecom", "dingtalk", "feishu", "slack", "generic"])
def test_format_payload_shapes(ctype):
    p = hn.format_payload(ctype, "hello", _rep(), "alert")
    assert isinstance(p, dict)
    if ctype == "wecom":
        assert p["msgtype"] == "markdown" and p["markdown"]["content"] == "hello"
    elif ctype == "dingtalk":
        assert p["msgtype"] == "markdown" and p["markdown"]["text"] == "hello"
    elif ctype == "feishu":
        assert p["msg_type"] == "text" and p["content"]["text"] == "hello"
    elif ctype == "slack":
        assert p["text"] == "hello"
    else:
        assert p["text"] == "hello" and p["status"] == "red"


# ---------------------------------------------------------------- 死信开关（新鲜度）
def test_auto_stale_never():
    assert ph._auto_stale(None, 30) is None


def test_auto_stale_true_and_false():
    assert ph._auto_stale("2020-01-01 00:00:00", 30) is True
    now = ph.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    assert ph._auto_stale(now, 30) is False


def test_auto_stale_respects_interval():
    from datetime import datetime, timedelta
    now = datetime(2026, 11, 4, 12, 0, 0)
    last = (now - timedelta(minutes=40)).strftime("%Y-%m-%d %H:%M:%S")
    # 间隔30 → 宽限 2*30+5=65 分钟，40 分钟未超 → 正常
    assert ph._auto_stale(last, 30, now=now) is False
    last2 = (now - timedelta(minutes=70)).strftime("%Y-%m-%d %H:%M:%S")
    assert ph._auto_stale(last2, 30, now=now) is True


# ---------------------------------------------------------------- 静默/抑制的如实披露
def test_build_message_discloses_silenced_recovery():
    """静默导致转绿时，通知必须说明"非真实恢复"，不能报假喜。"""
    from app.services.health_notify import build_message

    rep = {
        "ts": "2026-11-11 10:00:00", "trigger": "auto", "status": "green",
        "counts": {"total": 2, "high": 0, "medium": 0, "low": 2, "suppressed": 2,
                   "silenced": 2, "inhibited": 0},
        "issues": [
            {"severity": "low", "scope": "pipeline", "kind": "x", "silenced": True, "detail": "d"},
        ],
    }
    msg = build_message(rep, "recovery")
    assert "静默" in msg and "不代表问题已消失" in msg
    assert "（已静默）" in msg


def test_build_message_no_note_when_no_suppression():
    from app.services.health_notify import build_message

    rep = {"ts": "t", "trigger": "auto", "status": "red",
           "counts": {"total": 1, "high": 1, "medium": 0, "low": 0},
           "issues": [{"severity": "high", "scope": "infra", "kind": "port_down", "detail": "d"}]}
    msg = build_message(rep, "alert")
    assert "静默" not in msg and "不代表问题已消失" not in msg

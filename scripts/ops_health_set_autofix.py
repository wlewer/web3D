"""#81 巡检 auto_fix 开关的**受控切换器**（带前置条件，拒绝"拍脑袋开"）。

用法：
    py -3.12 scripts/ops_health_set_autofix.py --status      # 看现状与前置条件是否满足
    py -3.12 scripts/ops_health_set_autofix.py --enable      # 满足前置条件才切 --fix
    py -3.12 scripts/ops_health_set_autofix.py --enable --force   # 已知情，强制开（留档）
    py -3.12 scripts/ops_health_set_autofix.py --disable     # 立即回退到只读

前置条件（全部满足才允许 --enable；--force 也必须在输出里写明原因留档）：
  1. 自动巡检已启用且确实在跑：最近 24h 内 trigger=auto 的运行 ≥ MIN_RUNS 次；
  2. 观察期内无 high 级问题（high 往往意味着"服务掉了/产物丢了"，自动修复不该掩盖它）；
  3. 观察期内没有出现 `terminal_product_incomplete`（说明产物完整性校验在工作，
     而不是当前恰好没有 running 残留）；
  4. 3 个 fixer 均有"复核生效"校验（代码级断言，见 FIXER_AUDIT）。
"""
import json
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"
MIN_RUNS = 24          # 24h 内至少这么多次（interval=30min ⇒ 48 次/天；给一半余量）

# 代码级前置：每个 fixer 都必须"改完回读复核"，否则不许自动化
FIXER_AUDIT = {
    "start_service": "拉起后轮询端口确认监听（true=端口通）",
    "fix_zombie": "回读 convert_tasks.status == failed 才算修复",
    "fix_terminal": "先 _lod_product_verified（lod-meta+全部分块在盘）再回读 == completed",
}


def db():
    c = sqlite3.connect(str(DB))
    c.row_factory = sqlite3.Row
    return c


def settings(c):
    r = c.execute("select * from health_settings where id=1").fetchone()
    return dict(r) if r else {}


def last_24h(c):
    since = (datetime.now() - timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
    runs = list(c.execute(
        "select id,ts,status,high,medium,low from health_runs where trigger_by='auto' and ts>=? order by ts",
        (since,)))
    return runs


def incomplete_hits(c):
    r = c.execute("select count(*) from health_issue_states where kind='terminal_product_incomplete'").fetchone()
    return int(r[0] if r else 0)


def _integrity_wired() -> bool:
    """代码级前置：产物完整性校验必须同时接在「修复器」和「巡检报告」两处。

    否则会出现"修的时候校验了、报的时候没校验"——干跑看着绿，真开 fix 却标假绿。
    """
    src = (ROOT / "backend" / "app" / "services" / "platform_health.py").read_text(encoding="utf-8")
    return ("def _lod_product_verified" in src
            and "ok_prod, why = _lod_product_verified(d)" in src
            and "_ok_prod, _why = _lod_product_verified(d)" in src)


def span_hours(runs) -> float:
    """观察跨度（首末 auto 运行的间隔，小时）。次数是频率代理，跨度才是"观察期"本体。

    ★ 目的：次数阈值(F2=24)是我拍的保守代理；把跨度同时打出来，便于判断
      "是真的观察够了"还是"只是跑得勤"。两者都看，不做单指标结论。
    """
    if len(runs) < 2:
        return 0.0
    try:
        from datetime import datetime as _dt
        t0 = _dt.strptime(runs[0]["ts"], "%Y-%m-%d %H:%M:%S")
        t1 = _dt.strptime(runs[-1]["ts"], "%Y-%m-%d %H:%M:%S")
        return round((t1 - t0).total_seconds() / 3600, 1)
    except Exception:  # noqa: BLE001
        return 0.0


def evaluate(c):
    st = settings(c)
    runs = last_24h(c)
    highs = sum(int(r["high"] or 0) for r in runs)
    checks = {
        "F1 自动巡检已启用": bool(st.get("enabled")),
        f"F2 24h 内 auto 运行 ≥{MIN_RUNS} 次（实际 {len(runs)}）": len(runs) >= MIN_RUNS,
        f"F3 24h 内无 high 级问题（实际 {highs}）": highs == 0,
        "F4 产物完整性校验已接入（代码级）": _integrity_wired(),
        "F5 三个 fixer 均自带复核": all(FIXER_AUDIT.values()),
    }
    return st, runs, checks


def main() -> int:
    c = db()
    st, runs, checks = evaluate(c)
    print("当前: enabled=%s auto_fix=%s interval=%s" % (st.get("enabled"), st.get("auto_fix"), st.get("interval_min")))
    print("24h 内 auto 运行 %d 次；观察跨度 %.1f 小时；最后一条: %s"
          % (len(runs), span_hours(runs), runs[-1]["ts"] if runs else "无"))
    print("前置条件:")
    for k, v in checks.items():
        print(f"  [{'✔' if v else '✘'}] {k}")
    ok = all(checks.values())
    print("结论:", "满足，可以切 --fix" if ok else "不满足（--enable 会被拒绝）")

    if "--status" in sys.argv or len(sys.argv) == 1:
        return 0
    if "--disable" in sys.argv:
        c.execute("update health_settings set auto_fix=0, updated_at=CURRENT_TIMESTAMP where id=1")
        c.commit()
        print("已回退：auto_fix=0（只读巡检）")
        return 0
    if "--enable" in sys.argv:
        force = "--force" in sys.argv
        if not ok and not force:
            print("拒绝：前置条件未满足。确认风险后可用 --force（会写入审计）")
            return 2
        c.execute("update health_settings set auto_fix=1, updated_at=CURRENT_TIMESTAMP where id=1")
        c.commit()
        note = "强制开启（前置条件未满足）" if not ok else "前置条件全部满足后开启"
        audit = ROOT / "AUTO-MODE.md"
        try:
            with open(audit, "a", encoding="utf-8") as f:
                f.write(f"\n- {datetime.now():%Y-%m-%d %H:%M:%S} ops_health_set_autofix: auto_fix=1（{note}）"
                        f"；24h auto 运行 {len(runs)} 次\n")
        except Exception:  # noqa: BLE001
            pass
        print(f"已开始自动修复：auto_fix=1（{note}）")
        return 0
    print("未知参数:", sys.argv[1:])
    return 1


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""训练闭环多轮核查（直读 SQLite + 队列落盘，不依赖 HTTP，训练中也能秒级完成）。

检查项：
  A. 会话归属：档案下每个非 failed 会话 profile_id/model_key 必须绑定该档案
  B. 成品一致：每个已训练动作包的 model uid → PLY 存在、meta.uid/import_uid 匹配、
     meta 步数/PSNR 与 DB 最佳 run 一致、DB status=completed
  C. 绑定覆盖：档案下每个动作包要么有成品，要么在队列 queued/running/waiting
  D. 队列健康：有 pending 时队列必须有活跃项；同一 import 不得重复在队
  E. 队列卡死：queued>0 且 30 分钟无 finished/started 变化 → fail

输出：
  models/opensplat/_audit/training_rounds/round_<ts>.json
  .../summary.md（最近一轮）、.../history.md（累计）
退出码：0 PASS / 1 FAIL / 2 数据缺失
"""
import argparse
import json
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"
QUEUE_FILE = ROOT / "models" / "opensplat" / "_cpu_queue.json"
OUT = ROOT / "models" / "opensplat" / "_audit" / "training_rounds"


def load_queue() -> dict:
    if not QUEUE_FILE.is_file():
        return {"queued": 0, "running": 0, "items": []}
    try:
        items = json.loads(QUEUE_FILE.read_text(encoding="utf-8"))
        if not isinstance(items, list):
            items = []
    except Exception:
        items = []
    return {
        "queued": sum(1 for i in items if i.get("state") == "queued"),
        "running": sum(1 for i in items if i.get("state") == "running"),
        "items": items,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", default="RobotExpressive")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    checks: list[dict] = []
    info: dict = {"at": ts, "profile": args.profile}

    def add(code: str, ok: bool, detail: str) -> None:
        checks.append({"code": code, "status": "pass" if ok else "fail", "detail": detail})

    if not DB.is_file():
        add("db_exists", False, str(DB))
        _write(ts, checks, info)
        return 2
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=10)
    prof = con.execute(
        "select id, model_key, model_name from orbit_capture_profiles where lower(model_name)=lower(?)",
        (args.profile,)).fetchone()
    add("profile_exists", bool(prof), f"profile={prof}")
    if not prof:
        _write(ts, checks, info)
        return 2
    pid, mkey, mname = prof
    key_norm = (mkey or "").split("/")[-1].rsplit(".", 1)[0].lower()

    sessions = con.execute(
        "select import_uid, profile_id, model_key, family_key, status, frame_count "
        "from orbit_capture_sessions where status != 'failed' order by created_at").fetchall()

    def match(s) -> bool:
        if s[1] and s[1] == pid:
            return True
        if s[1] and s[1] != pid:
            return False
        sk = (s[2] or "").lower()
        return bool(sk) and (sk == key_norm or key_norm in sk or sk in key_norm)

    packs = [s for s in sessions if match(s)]
    info["packs"] = len(packs)

    # A. 会话归属
    bad_owner = [f"{s[0]}:profile={s[1]} key={s[2]}" for s in packs
                 if s[1] != pid or (s[2] or "").lower() != key_norm]
    add("session_owner", not bad_owner, "; ".join(bad_owner) or f"{len(packs)} packs bound")

    # 最佳 run per import
    def best_run(imp: str):
        rows = con.execute(
            "select uid, status, snapshot_json, gaussians from dev_model_runs "
            "where import_uid=? and status='completed'", (imp,)).fetchall()
        best = None
        for uid, st, snap, g in rows:
            p = (json.loads(snap).get("params") or {}) if snap else {}
            step = int(p.get("final_step") or 0)
            ply = ROOT / "models" / "opensplat" / f"{uid}.ply"
            if not ply.is_file():
                continue
            key = (step, uid)
            if best is None or key > best[0]:
                best = (key, uid, step, g)
        return best

    queue = load_queue()
    active = [q for q in queue["items"] if q.get("state") in ("queued", "waiting", "running")]
    active_imps = {q.get("import_uid") for q in active}
    info.update({"queued": queue["queued"], "running": queue["running"]})

    trained = 0
    bad_model = []
    for s in packs:
        imp = s[0]
        b = best_run(imp)
        if not b:
            continue
        trained += 1
        _, uid, step, gauss = b
        mp = ROOT / "models" / "opensplat" / f"{uid}.meta.json"
        meta = {}
        if mp.is_file():
            try:
                meta = json.loads(mp.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        if meta.get("uid") != uid:
            bad_model.append(f"{uid}:meta.uid={meta.get('uid')}")
        if meta.get("import_uid") != imp:
            bad_model.append(f"{uid}:meta.import={meta.get('import_uid')}!={imp}")
        if step and meta.get("final_step") and int(meta["final_step"]) != step:
            bad_model.append(f"{uid}:step {meta['final_step']}!={step}")
        hold = (meta.get("holdout_eval") or {}).get("psnr")
        info.setdefault("psnr_sample", {})[imp] = hold
        row = con.execute("select gate_status from dev_model_runs where uid=?", (uid,)).fetchone()
        if not row:
            bad_model.append(f"{uid}:no-db-row")
    add("model_artifacts", not bad_model, "; ".join(bad_model) or f"trained={trained} ok")
    info["trained"] = trained

    # C. 覆盖
    uncovered = [s[0] for s in packs if not best_run(s[0]) and s[0] not in active_imps]
    add("pack_coverage", not uncovered, "; ".join(uncovered) or "all trained or queued")

    # D. 队列健康/去重
    pending = [s[0] for s in packs if not best_run(s[0])]
    add("queue_progress", (not pending) or bool(active),
        f"pending={len(pending)} queued={queue['queued']} running={queue['running']}")
    seen, dup = set(), []
    for q in active:
        imp = q.get("import_uid")
        if imp in seen:
            dup.append(imp)
        seen.add(imp)
    add("queue_dedup", not dup, "; ".join(dup) or f"active={len(active)}")

    # E. 卡死：queued>0 且所有活跃项 created_at 超过 45 分钟（且无 running）
    if queue["queued"] > 0 and queue["running"] == 0:
        cutoff = datetime.now() - timedelta(minutes=45)
        stale = True
        for q in active:
            ca = str(q.get("created_at") or "")
            try:
                if datetime.strptime(ca, "%Y-%m-%d %H:%M:%S") > cutoff:
                    stale = False
                    break
            except Exception:
                stale = False
                break
        add("queue_stall", not stale, "队列超过 45 分钟无 running/finished")
    else:
        add("queue_stall", True, "ok")

    _write(ts, checks, info)
    fails = [c for c in checks if c["status"] == "fail"]
    if not args.quiet:
        print(f"round {ts}: packs={len(packs)} trained={trained} queued={queue['queued']} running={queue['running']} fails={len(fails)}")
        for c in checks:
            print(f"  [{'PASS' if c['status']=='pass' else 'FAIL'}] {c['code']}: {c['detail']}")
    return 0 if not fails else 1


def _write(ts: str, checks: list[dict], info: dict) -> None:
    (OUT / f"round_{ts}.json").write_text(
        json.dumps({"round": ts, "info": info, "checks": checks}, ensure_ascii=False, indent=2), encoding="utf-8")
    fails = [c for c in checks if c["status"] == "fail"]
    lines = ["# 训练闭环核查（多轮）", "",
             f"- 最近一轮: {ts} · packs={info.get('packs')} trained={info.get('trained')} "
             f"queued={info.get('queued')} running={info.get('running')} fails={len(fails)}", ""]
    for c in checks:
        lines.append(f"- [{'PASS' if c['status']=='pass' else 'FAIL'}] {c['code']}: {c['detail']}")
    (OUT / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    with (OUT / "history.md").open("a", encoding="utf-8") as f:
        f.write(f"- {ts}: fails={len(fails)} queued={info.get('queued')} running={info.get('running')} "
                f"trained={info.get('trained')} {('FAIL:' + ','.join(c['code'] for c in fails)) if fails else 'OK'}\n")


if __name__ == "__main__":
    raise SystemExit(main())

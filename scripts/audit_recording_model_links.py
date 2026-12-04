#!/usr/bin/env python3
"""Audit recording-session ↔ import ↔ training-run ↔ PLY/meta ↔ version links.

Designed as a post-batch / pre-export guard:
  FAIL: completed run missing PLY/meta, completed model on non-archived session,
        duplicate session import_uid, null capture_session_id link
  WARN: pending un-trained import, archived session without completed run,
        non-standard params, orphan completed runs, duplicate display names,
        version mapping mismatch
"""
import argparse
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models" / "opensplat"
DB = ROOT / "backend" / "web3d.db"
STD_STEPS = {1000, 1500, 2000}


def load(p: Path) -> dict:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return {}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", action="append", default=[], help="model name or profile id (repeatable)")
    args = ap.parse_args()

    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    c = con.cursor()
    if args.profile:
        profiles = []
        for key in args.profile:
            row = c.execute(
                "select id,model_name from orbit_capture_profiles where id=? or lower(model_name)=lower(?)",
                (key, key),
            ).fetchone()
            if row:
                profiles.append(dict(row))
    else:
        profiles = [dict(r) for r in c.execute("select id,model_name from orbit_capture_profiles order by model_name")]

    report = {"profiles": [], "orphan_completed_runs": [], "fails": 0, "warns": 0}
    for prof in profiles:
        pid, pname = prof["id"], prof["model_name"]
        sessions = list(c.execute("select * from orbit_capture_sessions where profile_id=?", (pid,)))
        fails, warns = [], []
        if len({s["import_uid"] for s in sessions}) != len(sessions):
            fails.append("duplicate session import_uid")
        statuses = {}
        for s in sessions:
            statuses[s["status"]] = statuses.get(s["status"], 0) + 1
        completed = 0
        null_sid = 0
        nonstd = []
        names = []
        mapping_imports = set()
        for s in sessions:
            iu = s["import_uid"]
            runs = list(c.execute(
                "select uid,status,capture_session_id from dev_model_runs where import_uid=? and status='completed'",
                (iu,),
            ))
            imp = load(MODELS / "_imports" / iu / "meta.json")
            im = imp.get("meta") or {}
            note = str(im.get("note") or "")
            version = str(im.get("version") or "")
            if note:
                names.append((version, note))
            if not runs:
                if s["status"] == "imported":
                    warns.append(f"pending un-trained import {iu}")
                elif s["status"] == "archived":
                    warns.append(f"archived without completed run {iu}")
                continue
            completed += len(runs)
            if s["status"] != "archived":
                fails.append(f"completed model on {s['status']} session {iu}")
            for r in runs:
                if not (MODELS / f"{r['uid']}.ply").is_file():
                    fails.append(f"missing PLY {r['uid']}")
                mp = MODELS / f"{r['uid']}.meta.json"
                if not mp.is_file():
                    fails.append(f"missing meta {r['uid']}")
                    continue
                meta = load(mp)
                tel = meta.get("telemetry") or {}
                seed = ((tel.get("data") or {}).get("seed") or {}).get("source")
                step, down = meta.get("final_step"), meta.get("num_downscales")
                if step not in STD_STEPS or down != 1 or seed != "mask-hull":
                    nonstd.append((r["uid"], step, down, seed))
                if r["capture_session_id"] is None:
                    null_sid += 1
        if null_sid:
            fails.append(f"{null_sid} completed runs without capture_session_id")
        if nonstd:
            warns.append(f"non-standard params: {len(nonstd)} ({nonstd[:3]})")
        if len(set(names)) != len(names):
            warns.append("duplicate display name/version keys")
        # BrainStem per-version mappings
        vm_missing = []
        for s in sessions:
            v = str((load(MODELS / "_imports" / s["import_uid"] / "meta.json").get("meta") or {}).get("version") or "")
            if v.startswith("S") and v[1:].isdigit():
                mp = MODELS / "_imports" / f"_4d_moments_{pname}_{v}.json"
                if not mp.is_file():
                    vm_missing.append(f"{v}:{s['import_uid']}")
        if vm_missing:
            warns.append(f"version mapping missing {vm_missing[:5]}")
        fails = list(dict.fromkeys(fails))
        warns = list(dict.fromkeys(warns))
        report["fails"] += len(fails)
        report["warns"] += len(warns)
        report["profiles"].append({
            "profile": pname, "profile_id": pid, "sessions": len(sessions),
            "statuses": statuses, "completed_runs": completed,
            "null_capture_session_id": null_sid, "nonstandard": nonstd,
            "fails": fails, "warns": warns,
            "verdict": "FAIL" if fails else ("WARN" if warns else "PASS"),
        })

    for r in c.execute(
        "select uid,import_uid from dev_model_runs where status='completed' "
        "and import_uid not in (select import_uid from orbit_capture_sessions)"
    ):
        report["orphan_completed_runs"].append(dict(r))
    if report["orphan_completed_runs"]:
        report["warns"] += 1

    out = MODELS / "_audit" / "recording_model_links.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    for p in report["profiles"]:
        print(f"{p['profile']:20s} {p['verdict']:4s} sessions={p['sessions']} runs={p['completed_runs']} "
              f"null_sid={p['null_capture_session_id']} fails={len(p['fails'])} warns={len(p['warns'])}")
        for x in p["fails"]:
            print("  FAIL", x)
        for x in p["warns"]:
            print("  WARN", x)
    print(f"orphan completed runs: {len(report['orphan_completed_runs'])}")
    print(f"wrote {out.relative_to(ROOT)}")
    return 1 if report["fails"] else 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Import the RobotExpressive V2 48-view zips and queue 1500-step CPU runs."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "out" / "orbit"
LEDGER = ROOT / "models" / "opensplat" / "_captures" / "RobotExpressive" / "V2_IMPORTS.json"
ACTIONS = ["Dance", "Death", "Jump", "Punch"]
MOMENT_RE = re.compile(r"moment\s+(\d+)\s+->\s+(orbit_[0-9a-f]+)")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def pick_zip(action: str, since_ns: int) -> Path | None:
    candidates = []
    for per_action in OUT.glob(f"capture-robot-v2-{action}-S*.json"):
        info = json.loads(per_action.read_text(encoding="utf-8"))
        p = Path(info.get("savePath") or "")
        if p.is_file() and p.stat().st_mtime_ns >= since_ns:
            candidates.append(p)
    candidates += [
        p for p in OUT.glob(f"4d-RobotExpressive-{action}*.zip")
        if p.stat().st_mtime_ns >= since_ns
    ]
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_mtime_ns)


def moments_for(zip_path: Path) -> tuple[str, dict]:
    with zipfile.ZipFile(zip_path) as z:
        meta = json.loads(z.read("metadata.json"))
    motion = meta.get("motion") or {}
    fps = float(meta.get("timeline_fps") or 10)
    start = float(motion.get("clip_start_sec") or 0)
    end = float(motion.get("clip_end_sec") or 0)
    duration = float(motion.get("clip_duration_sec") or 0)
    window = end - start if end > start else duration
    effective = min(x for x in (window, duration) if x > 0) if (window > 0 or duration > 0) else 0
    max_moment = min(9, max(0, int(effective * fps)))
    if max_moment >= 9:
        spec = "0,4,8,9"
    else:
        spec = "fit4"
    return spec, {
        "clip_name": motion.get("clip_name"),
        "segment_index": motion.get("segment_index"),
        "segment_count": motion.get("segment_count"),
        "clip_start_sec": start,
        "clip_end_sec": end,
        "clip_duration_sec": duration,
        "max_moment": max_moment,
        "camera_count": (meta.get("rig") or {}).get("camera_count"),
        "moment_count": (meta.get("rig") or {}).get("moment_count"),
    }


def already_imported(db: str, source_zip: str) -> bool:
    con = sqlite3.connect(db)
    try:
        row = con.execute(
            "select count(*) from orbit_capture_sessions where manifest_json like ?",
            (f'%"{source_zip}"%',),
        ).fetchone()
        return bool(row and row[0])
    finally:
        con.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", required=True, help="epoch ns; only zips newer than this")
    ap.add_argument("--db", default=str(ROOT / "backend" / "web3d.db"))
    ap.add_argument("--iters", type=int, default=1500)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    since = int(args.since)
    ledger = {"version": "V2", "created_at": None, "actions": []}
    failures = []
    for action in ACTIONS:
        zp = pick_zip(action, since)
        if not zp:
            failures.append(f"{action}: no new zip")
            continue
        spec, info = moments_for(zp)
        if already_imported(args.db, zp.name):
            print(f"[import-v2] {action}: already imported {zp.name}, skip")
            continue
        digest = sha256(zp)
        print(f"[import-v2] {action}: {zp.name} sha={digest[:12]} moments={spec} info={info}", flush=True)
        if args.dry_run:
            ledger["actions"].append({"action": action, "zip": zp.name, "sha256": digest,
                                      "moments": spec, **info})
            continue
        cmd = [
            sys.executable, str(ROOT / "scripts" / "import_4d_moments.py"), str(zp),
            "--profile", "RobotExpressive", "--moments", spec,
            "--version", "V2", "--iters", str(args.iters), "--enqueue",
        ]
        proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True,
                              encoding="utf-8", errors="replace")
        sys.stdout.write(proc.stdout)
        sys.stderr.write(proc.stderr)
        if proc.returncode != 0:
            failures.append(f"{action}: import rc={proc.returncode}")
            continue
        imports = [{"moment": int(m), "import_uid": u} for m, u in MOMENT_RE.findall(proc.stdout)]
        ledger["actions"].append({
            "action": action, "zip": zp.name, "sha256": digest,
            "moments": spec, "imports": imports, **info,
        })
    if not args.dry_run:
        LEDGER.parent.mkdir(parents=True, exist_ok=True)
        LEDGER.write_text(json.dumps(ledger, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[import-v2] ledger -> {LEDGER}")
    print(f"[import-v2] done actions={len(ledger['actions'])} failures={failures}")
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())

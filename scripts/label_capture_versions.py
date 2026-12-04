#!/usr/bin/env python3
"""Stamp our version label (S01/S02/...) onto import meta and capture sessions.

The recorder segment (S3/35) is kept as recorder_segment_*; the user-facing
note becomes "<clip> S<version> m<NN>" so display names distinguish re-records
that share the same recorder segment. Idempotent.
"""
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models" / "opensplat"
DB = ROOT / "backend" / "web3d.db"


def main() -> int:
    manifest = json.loads((MODELS / "_captures" / "BrainStem" / "VERSIONS.json").read_text(encoding="utf-8"))
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    cur = con.cursor()
    changed = 0
    for v in manifest["versions"]:
        version = v["version"]
        for it in v["imports"]:
            iu = it["import_uid"]
            mp = MODELS / "_imports" / iu / "meta.json"
            if not mp.is_file():
                continue
            doc = json.loads(mp.read_text(encoding="utf-8"))
            mm = doc.setdefault("meta", {})
            clip = mm.get("clip") or "clip"
            moment = str(mm.get("moment") or "0")
            want = f"{clip} {version} m{int(moment):02d}" if moment.isdigit() else f"{clip} {version} m{moment}"
            old = mm.get("note")
            if old != want:
                mm.setdefault("recorder_note", old)
                mm["version"] = version
                mm["note"] = want
                mp.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
                changed += 1
            row = cur.execute(
                "select manifest_json from orbit_capture_sessions where import_uid=?", (iu,)
            ).fetchone()
            if not row:
                continue
            mj = row["manifest_json"]
            if isinstance(mj, str):
                try:
                    mj = json.loads(mj)
                except Exception:
                    mj = {}
            mj = mj if isinstance(mj, dict) else {}
            if mj.get("note") != want:
                mj.setdefault("recorder_note", mj.get("note"))
                mj["version"] = version
                mj["recorder_segment_index"] = mj.get("segment_index")
                mj["recorder_segment_count"] = mj.get("segment_count")
                mj["note"] = want
                cur.execute(
                    "update orbit_capture_sessions set manifest_json=? where import_uid=?",
                    (json.dumps(mj, ensure_ascii=False), iu),
                )
                changed += 1
    con.commit()
    print(f"stamped {changed} records across {len(manifest['versions'])} versions")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

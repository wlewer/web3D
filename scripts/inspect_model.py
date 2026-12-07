#!/usr/bin/env python3
"""Inspect one trained PLY: completeness grade, metrics and reasons."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("uid")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    sys.path.insert(0, str(ROOT / "backend"))
    from app.api.v1.experimental import inspect_opensplat_model

    data = inspect_opensplat_model(args.uid)
    if args.json:
        print(json.dumps(data, ensure_ascii=False, indent=2))
        return 0
    print(f"{data['display_name']}  [{data['grade']}]  score={data['score']}")
    for c in data.get("checks", []):
        mark = "OK" if c.get("ok") else ("WARN" if c.get("warn_ok") else "FAIL")
        print(f"  {mark:4s} {c['label']}: {c['value']}  (expect {c['expected']})")
    m = data.get("metrics") or {}
    print(f"  bbox={m.get('bbox')} center={m.get('center')} visible={m.get('visible_ratio')}")
    for r in data.get("reasons") or []:
        print(f"  - {r}")
    print(f"  => {data.get('suggestion')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

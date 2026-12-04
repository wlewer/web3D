#!/usr/bin/env python3
"""Generate RobotExpressive VERSIONS.json/.md from DB + V2 capture ledger."""
from __future__ import annotations

import json
import sqlite3
import statistics
import sys
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"
CAP = ROOT / "models" / "opensplat" / "_captures" / "RobotExpressive"
LEDGER = CAP / "V2_IMPORTS.json"
ZIP_DIR = ROOT / "tests" / "out" / "orbit"


def psnr_of(snapshot_json: str | None) -> float | None:
    try:
        snap = json.loads(snapshot_json or "{}")
        value = (snap.get("holdout_eval") or {}).get("psnr")
        return float(value) if value is not None else None
    except Exception:
        return None


def runs_for(con: sqlite3.Connection, import_uid: str):
    return con.execute(
        """select uid,status,gaussians,snapshot_json from dev_model_runs
           where import_uid=? order by created_at""",
        (import_uid,),
    ).fetchall()


def main() -> int:
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    sessions = con.execute(
        "select import_uid,frame_count,manifest_json,created_at from orbit_capture_sessions "
        "where model_key like '%RobotExpressive%' order by created_at"
    ).fetchall()
    versions: dict[str, list[dict]] = defaultdict(list)
    for row in sessions:
        manifest = json.loads(row["manifest_json"] or "{}")
        version = manifest.get("version") or "未标注"
        runs = [dict(r) for r in runs_for(con, row["import_uid"])]
        for run in runs:
            run["psnr"] = psnr_of(run["snapshot_json"])
        versions[version].append({
            "import_uid": row["import_uid"],
            "note": manifest.get("note"),
            "clip": manifest.get("clip"),
            "moment": manifest.get("moment"),
            "cams": manifest.get("cams") or row["frame_count"],
            "created_at": row["created_at"],
            "runs": runs,
        })

    v2_ledger = json.loads(LEDGER.read_text(encoding="utf-8")) if LEDGER.is_file() else {"actions": []}
    v2_actions = []
    for action in v2_ledger.get("actions", []):
        item = dict(action)
        item["imports_detail"] = []
        for imp in action.get("imports", []):
            runs = [dict(r) for r in runs_for(con, imp["import_uid"])]
            for run in runs:
                run["psnr"] = psnr_of(run["snapshot_json"])
            item["imports_detail"].append({**imp, "runs": runs})
        zip_path = ZIP_DIR / action["zip"]
        if zip_path.is_file():
            with zipfile.ZipFile(zip_path) as z:
                meta = json.loads(z.read("metadata.json"))
            rig = meta.get("rig") or {}
            motion = meta.get("motion") or {}
            item["spec"] = {
                "frameCount": meta.get("frameCount"),
                "width": meta.get("width"),
                "height": meta.get("height"),
                "camera_count": rig.get("camera_count"),
                "moment_count": rig.get("moment_count"),
                "duration_sec": rig.get("duration_sec"),
                "radius_m": rig.get("radius_m"),
                "clip_start_sec": motion.get("clip_start_sec"),
                "clip_end_sec": motion.get("clip_end_sec"),
                "clip_duration_sec": motion.get("clip_duration_sec"),
            }
            item["size"] = zip_path.stat().st_size
        v2_actions.append(item)

    def action_stats(version: str):
        stats = {}
        for item in versions.get(version, []):
            key = (item.get("clip") or (item.get("note") or "?").split(" ")[0])
            ps = [r["psnr"] for r in item["runs"] if r.get("psnr")]
            stats.setdefault(key, {"sessions": 0, "done": 0, "best": None})
            stats[key]["sessions"] += 1
            if ps:
                stats[key]["done"] += 1
                stats[key]["best"] = max(stats[key]["best"] or 0, max(ps))
        return stats

    v1_stats = action_stats("V1")
    v2_completed = [
        r["psnr"]
        for a in v2_actions for i in a["imports_detail"] for r in i["runs"]
        if r.get("status", "").startswith("completed") and r.get("psnr")
    ]
    now = datetime.now(timezone.utc).isoformat()

    data = {
        "model": "RobotExpressive",
        "generated_at": now,
        "versions": {
            "V0": {
                "role": "test/reference (single-moment 48v and diagnostics)",
                "sessions": len(versions.get("V0", [])),
            },
            "V1": {
                "role": "legacy 24v action pack (kept for comparison)",
                "sessions": len(versions.get("V1", [])),
                "frames": dict(Counter(i["cams"] for i in versions.get("V1", []))),
                "actions": v1_stats,
            },
            "V2": {
                "role": "standard 48v/10m action pack",
                "actions": v2_actions,
                "completed_psnr": {
                    "n": len(v2_completed),
                    "median": round(statistics.median(v2_completed), 4) if v2_completed else None,
                    "min": round(min(v2_completed), 4) if v2_completed else None,
                    "max": round(max(v2_completed), 4) if v2_completed else None,
                },
            },
        },
    }
    CAP.mkdir(parents=True, exist_ok=True)
    (CAP / "VERSIONS.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [
        "# RobotExpressive 录制版本台账",
        "",
        "> 只增不改：V1=24v 旧版保留；V2=48v 标准版新录；V0=48v 单时刻/诊断参考。",
        "",
        "## V1 — 旧版动作包（24v，保留对照）",
        f"- 会話: {len(versions.get('V1', []))} 个；帧数分布: {dict(Counter(i['cams'] for i in versions.get('V1', [])))}",
        "- 规格: 24v（部分 12v/40 时刻旧包），2s/4s，动作时刻数 4–20 不统一。",
        "- 结论: 不符合最新标准；仅保留作 V1/V2 对比，不再新增训练。",
        "",
        "| 动作 | 会话 | 有成品 | 旧最佳 PSNR |",
        "|---|---:|---:|---:|",
    ]
    for act in sorted(v1_stats, key=lambda x: -(v1_stats[x]["best"] or 0)):
        st = v1_stats[act]
        lines.append(f"| {act} | {st['sessions']} | {st['done']} | {st['best']:.2f} |" if st["best"] else f"| {act} | {st['sessions']} | {st['done']} | — |")
    lines += [
        "",
        "## V2 — 标准动作包（48v，2026-12-03）",
        "- 规格: 48v / 10 时刻 / 480 帧 / 1920x1080 / 10fps；1s 有效动作；半径自动 6.567m。",
        "- 训练: hull 种子、960p、1500 步、densify 800、cam_24 holdout。",
        "- 动作选择: 取 V1 旧包 PSNR 最高的四组动作（Dance/Death/Jump/Punch）。",
        "",
        "| 动作 | 片段 | 源包 | 时刻 | PSNR（完成/中位） |",
        "|---|---|---|---:|---:|",
    ]
    for a in v2_actions:
        ps = [r["psnr"] for i in a["imports_detail"] for r in i["runs"] if r.get("status", "").startswith("completed") and r.get("psnr")]
        spec = a.get("spec") or {}
        seg = f"{spec.get('clip_start_sec')}~{spec.get('clip_end_sec')}s" if spec else ""
        med = f"{statistics.median(ps):.2f}" if ps else "—"
        lines.append(f"| {a['action']} | {seg} | {a['zip']} | {a['moments']} | {len(ps)}/4 · {med} |")
    lines += [
        "",
        "## 两版差异",
        "| 项 | V1 | V2 |",
        "|---|---|---|",
        "| 机位 | 24v（旧部分 12v） | 48v |",
        "| 时刻 | 每动作 4–20 不统一 | 每动作固定 4 |",
        "| 动作 | 9 个 | 4 个（PSNR 最高组） |",
        "| 训练 | 1000 步，旧配方 | 1500 步，hull 种子 |",
        "| UI | 版本筛选 V1 | 版本筛选 V2（卡片标签） |",
        "",
        f"- V2 已完成 {len(v2_completed)}/16，PSNR 中位 " + (f"{statistics.median(v2_completed):.2f}" if v2_completed else "—"),
        "",
    ]
    (CAP / "VERSIONS.md").write_text("\n".join(lines), encoding="utf-8")
    con.close()
    print(json.dumps({"json": str(CAP / "VERSIONS.json"), "v2_completed": len(v2_completed)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())

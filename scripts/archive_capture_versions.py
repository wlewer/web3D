#!/usr/bin/env python3
"""Archive capture ZIPs as immutable, versioned copies and write a manifest.

Reads <out>/<model>/sources.json, copies each ZIP to a versioned filename
(never overwriting a different file), hashes it, enriches with capture QA and
DB/run metrics, and writes VERSIONS.json / VERSIONS.md plus per-version import
mappings. Re-running is safe: same SHA is skipped, different SHA is refused.
"""
import hashlib
import json
import shutil
import sqlite3
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models" / "opensplat"
DB = ROOT / "backend" / "web3d.db"


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def zip_info(p: Path) -> dict:
    z = zipfile.ZipFile(p)
    out = {}
    for name, key in (("metadata.json", "metadata"), ("manifest.json", "manifest"),
                      ("quality_report.json", "quality")):
        try:
            out[key] = json.loads(z.read(name))
        except Exception:
            out[key] = {}
    md = out["metadata"] or {}
    rig = md.get("rig") or {}
    motion = md.get("motion") or {}
    q = out["quality"] or {}
    fails = q.get("failed") or []
    by = {}
    for f in fails:
        try:
            m = int(f["name"].split("/")[1].split(".")[0])
            by[str(m)] = by.get(str(m), 0) + 1
        except Exception:
            pass
    grade = (out["manifest"] or {}).get("training_grade") or {}
    _start, _end = motion.get("clip_start_sec"), motion.get("clip_end_sec")
    try:
        actual_sec = round(float(_end) - float(_start), 3)
    except Exception:
        actual_sec = rig.get("duration_sec")
    _seg = motion.get("segment_index")
    _seg_n = int(_seg) + 1 if _seg is not None else None
    seg_label = f"S{_seg_n}/{motion.get('segment_count')}" if _seg_n is not None else ""
    return {
        "model": md.get("modelUrl"),
        "frame_count": md.get("frameCount"),
        "width": md.get("width"),
        "height": md.get("height"),
        "timeline_fps": md.get("timeline_fps"),
        "camera_count": rig.get("camera_count"),
        "moment_count": rig.get("moment_count"),
        "duration_sec": actual_sec,
        "rig_duration_sec": rig.get("duration_sec"),
        "layout": rig.get("layout"),
        "clip": motion.get("clip_name"),
        "clip_start_sec": _start,
        "clip_end_sec": _end,
        "segment_index": _seg,
        "segment_count": motion.get("segment_count"),
        "segment_label": seg_label,
        "grade": grade.get("grade"),
        "quality_pass_rate": q.get("passRate"),
        "failed_by_moment": by,
        "cover_avg": q.get("coverAvg"),
        "edge_touch_avg": q.get("edgeTouchAvg"),
    }


def session_manifests(cur, profile_id: str) -> dict[str, dict]:
    out = {}
    for r in cur.execute(
        "select import_uid,status,manifest_json from orbit_capture_sessions where profile_id=?",
        (profile_id,),
    ):
        mj = r["manifest_json"]
        if isinstance(mj, str):
            try:
                mj = json.loads(mj)
            except Exception:
                mj = {}
        mj = mj if isinstance(mj, dict) else {}
        out[r["import_uid"]] = {"status": r["status"], "manifest": mj}
    return out


def runs_for(cur, import_uid: str) -> list[dict]:
    rows = []
    for r in cur.execute(
        "select uid,status,gate_status,created_at,finished_at from dev_model_runs "
        "where import_uid=? order by created_at",
        (import_uid,),
    ):
        meta = {}
        mp = MODELS / f"{r['uid']}.meta.json"
        if mp.is_file():
            try:
                meta = json.loads(mp.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        he = meta.get("holdout_eval") or {}
        q = meta.get("quality") or {}
        timing = (meta.get("telemetry") or {}).get("timing") or {}
        rows.append({
            "run_uid": r["uid"],
            "status": r["status"],
            "gate": r["gate_status"],
            "iters": meta.get("iters"),
            "final_step": meta.get("final_step"),
            "num_downscales": meta.get("num_downscales"),
            "psnr": he.get("psnr"),
            "ssim": he.get("ssim"),
            "gaussians": q.get("vertices"),
            "rel_outliers": q.get("rel_outliers"),
            "elapsed_sec": timing.get("elapsed_sec"),
            "finished_at": r["finished_at"],
        })
    return rows


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: archive_capture_versions.py <sources.json>")
        return 2
    cfg_path = Path(sys.argv[1])
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    model = cfg["model"]
    profile_id = cfg["profile_id"]
    out_dir = MODELS / "_captures" / model
    out_dir.mkdir(parents=True, exist_ok=True)

    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    cur = con.cursor()
    sessions = session_manifests(cur, profile_id)
    queue = []
    qp = MODELS / "_cpu_queue.json"
    if qp.is_file():
        try:
            queue = json.loads(qp.read_text(encoding="utf-8"))
        except Exception:
            queue = []

    versions = []
    for v in cfg["versions"]:
        src = Path(v["source"])
        source_name = src.name
        dst = out_dir / v["filename"]
        if not src.is_file():
            if dst.is_file():
                src = dst
                print(f"source missing; using archived copy: {dst.name}")
            else:
                print(f"missing source: {src}")
                return 1
        if dst.is_file():
            if sha256(dst) != sha256(src):
                dst = out_dir / (v["filename"] + ".new")
                print(f"refusing overwrite; writing {dst.name}")
                if dst.is_file():
                    print(f"conflict target exists: {dst}")
                    return 1
            # same sha -> reuse
        if not dst.is_file():
            shutil.copy2(src, dst)
        digest = sha256(dst)
        info = zip_info(dst)
        imports = []
        for iu, s in sessions.items():
            if (s["manifest"].get("source_zip") or "") != source_name:
                continue
            mj = s["manifest"]
            runs = runs_for(cur, iu)
            seen = {x["run_uid"] for x in runs}
            for q in queue:
                if q.get("import_uid") != iu or q.get("state") != "failed" or q.get("uid") in seen:
                    continue
                runs.append({
                    "run_uid": q.get("uid"), "status": "failed", "gate": None,
                    "iters": q.get("iters"), "final_step": None,
                    "num_downscales": None, "psnr": None, "ssim": None,
                    "gaussians": None, "rel_outliers": None, "elapsed_sec": None,
                    "finished_at": q.get("finished_at"), "note": "queue_failed",
                    "queue_message": (q.get("message") or "")[:120],
                })
            imports.append({
                "import_uid": iu,
                "status": s["status"],
                "note": mj.get("note"),
                "moment": mj.get("moment"),
                "cams": mj.get("cams"),
                "segment_index": mj.get("segment_index"),
                "runs": runs,
            })
        imports.sort(key=lambda x: (int(x["moment"]) if str(x["moment"]).isdigit() else 999, x["import_uid"]))
        versions.append({
            "version": v["version"],
            "filename": dst.name,
            "source_name": source_name,
            "sha256": digest,
            "size_bytes": dst.stat().st_size,
            "preserved_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
            "note": v.get("note", ""),
            "capture": info,
            "imports": imports,
        })
        # per-version mapping (no cross-version overwrite)
        mapping = {
            "model": model, "version": v["version"], "profile_id": profile_id,
            "zip": dst.name, "sha256": digest,
            "items": [{"moment": i["moment"], "import_uid": i["import_uid"],
                       "note": i["note"], "cams": i["cams"]} for i in imports],
        }
        mp = MODELS / "_imports" / f"_4d_moments_{model}_{v['version']}.json"
        mp.write_text(json.dumps(mapping, ensure_ascii=False, indent=2), encoding="utf-8")

    manifest = {"model": model, "profile_id": profile_id, "versions": versions}
    (out_dir / "VERSIONS.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [f"# {model} 录制版本台账", "", "> 只增不改：同名不同 SHA 不覆盖，另存 `.new`。", ""]
    for v in versions:
        c = v["capture"]
        lines += [
            f"## {v['version']} — {v['filename']}", "",
            f"- SHA256: `{v['sha256']}`",
            f"- 规格: {c.get('camera_count')}v / {c.get('moment_count')}m / {c.get('duration_sec')}s"
            f"（片段实际；时间轴 {c.get('rig_duration_sec')}s） / "
            f"{c.get('width')}x{c.get('height')} / {c.get('timeline_fps')}fps",
            f"- 版本: {v['version']}；录制分段: {c.get('clip')} {c.get('segment_label')}"
            f"（{c.get('clip_start_sec')}–{c.get('clip_end_sec')}s）",
            f"- 质检: {c.get('grade')} / {c.get('quality_pass_rate')} / failed_by_moment={c.get('failed_by_moment')}",
            f"- 备注: {v.get('note','')}", "",
            "| 时刻 | 导入包 | 训练 | 步数 | PSNR | SSIM | 高斯 | 状态 |",
            "|---|---|---|---:|---:|---:|---:|---|",
        ]
        for i in v["imports"]:
            if not i["runs"]:
                lines.append(f"| m{i['moment']} | {i['import_uid']} | — | — | — | — | — | {i['status']} |")
            for r in i["runs"]:
                lines.append(
                    f"| m{i['moment']} | {i['import_uid']} | {r['run_uid']} | {r['final_step'] or r['iters'] or '—'} | "
                    f"{r['psnr'] if r['psnr'] is not None else '—'} | {r['ssim'] if r['ssim'] is not None else '—'} | "
                    f"{r['gaussians'] or '—'} | {r['status']}/{r['gate'] or '—'} |"
                )
        lines.append("")
    (out_dir / "VERSIONS.md").write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {out_dir / 'VERSIONS.json'} and VERSIONS.md ({len(versions)} versions)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

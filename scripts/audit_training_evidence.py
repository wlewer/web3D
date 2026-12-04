#!/usr/bin/env python3
"""Audit training-run evidence: every stored number must trace to a real artifact.

Cross-checks per run:
  dev_model_runs row  <->  <uid>.meta.json  <->  PLY header  <->  eval renders
  train.log step stamping  <->  resources.jsonl peak  <->  import package hashes
  capture-session lineage  <->  seed/densify/quality claims used in docs.

Usage:
  .venv312/Scripts/python.exe scripts/audit_training_evidence.py [--limit 40] [--no-hash]

Exit 0 when no FAIL codes on completed CPU runs; writes JSON to
models/opensplat/_audit/evidence_audit.json (outside the repo commit surface).
"""
import argparse
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models" / "opensplat"
DB = ROOT / "backend" / "web3d.db"


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ply_vertices(p: Path) -> int | None:
    try:
        head = p.open("rb").read(4096).decode("ascii", "ignore")
        import re
        m = re.search(r"element vertex (\d+)", head)
        return int(m.group(1)) if m else None
    except Exception:
        return None


def parse_last_step(log: Path) -> tuple[int | None, int]:
    if not log.is_file():
        return None, 0
    last, n = None, 0
    for line in log.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split(" ", 1)
        if len(parts) == 2 and parts[1].startswith("Step "):
            try:
                last = int(parts[1].split(":", 1)[0].split()[1])
                n += 1
            except Exception:
                pass
    return last, n


def resource_peak(path: Path) -> float | None:
    peak = None
    if path.is_file():
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                rss = json.loads(line).get("rss_kb") or 0
            except Exception:
                continue
            if rss and (peak is None or rss > peak):
                peak = rss
    return round(peak / 1024, 1) if peak else None


def num(x):
    try:
        return float(x)
    except Exception:
        return None


def close(a, b, tol=1e-6) -> bool:
    a, b = num(a), num(b)
    return a is not None and b is not None and abs(a - b) <= tol


def audit_run(con, row, do_hash: bool, hash_cache: dict) -> dict:
    uid, status, gaussians, import_uid, cap_sid, gate_status, snapshot, model_sha, artifact_sha = row
    codes = []
    info = {"uid": uid, "status": status}
    snap = json.loads(snapshot) if snapshot else {}
    params = snap.get("params") or {}
    data = snap.get("data") or {}
    quality = snap.get("quality") or {}
    tele = snap.get("telemetry") or {}
    hold = snap.get("holdout_eval") or {}

    meta_path = MODELS / f"{uid}.meta.json"
    meta = {}
    if not meta_path.is_file():
        codes.append("meta_missing")
    else:
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            codes.append("meta_corrupt")
    mt = meta.get("telemetry") or {}
    mq = meta.get("quality") or {}
    mh = meta.get("holdout_eval") or {}
    mdata = mt.get("data") or {}

    if meta and meta.get("uid") not in (None, uid):
        codes.append("uid_mismatch")
    if meta and (meta.get("import_uid") or "") != (import_uid or ""):
        codes.append("import_uid_mismatch")
    if meta and meta.get("final_step") != params.get("final_step"):
        codes.append("final_step_mismatch")
    if meta and meta.get("iters") != params.get("iters"):
        codes.append("iters_mismatch")

    ply = MODELS / f"{uid}.ply"
    verts = None
    if not ply.is_file():
        codes.append("ply_missing")
    else:
        verts = ply_vertices(ply)
        if verts is None:
            codes.append("ply_header_unreadable")
        target = [v for v in (mq.get("vertices"), quality.get("vertices"), gaussians) if v is not None]
        if verts is not None and target and any(int(v) != verts for v in target):
            codes.append(f"vertices_mismatch(ply={verts},meta={mq.get('vertices')},snap={quality.get('vertices')},db={gaussians})")
        if do_hash:
            if uid not in hash_cache:
                hash_cache[uid] = sha256_file(ply)
            got = hash_cache[uid]
            if model_sha and got != model_sha:
                codes.append("model_sha_mismatch")

    eval_dir = MODELS / f"{uid}_eval"
    renders = sorted(p for p in eval_dir.glob("*.png") if p.stem.isdigit()) if eval_dir.is_dir() else []
    if not renders:
        codes.append("eval_render_missing")
    else:
        res_f = eval_dir / "result.json"
        if res_f.is_file():
            try:
                rj = json.loads(res_f.read_text(encoding="utf-8"))
                if mh and not (close(rj.get("psnr"), mh.get("psnr"), 0.01) and close(rj.get("ssim"), mh.get("ssim"), 1e-4)):
                    codes.append("result_json_vs_meta_mismatch")
            except Exception:
                codes.append("result_json_corrupt")

    last_step, stamped = parse_last_step(eval_dir / "train.log")
    if stamped == 0:
        codes.append("train_log_missing")
    elif last_step != (meta.get("final_step") or params.get("final_step")):
        codes.append(f"log_final_step_mismatch(log={last_step},meta={meta.get('final_step')})")

    peak = resource_peak(eval_dir / "resources.jsonl")
    if peak is None:
        codes.append("resources_missing")
    elif mq.get("vertices") and mt.get("resources") and not close(peak, mt["resources"].get("rss_peak_mb"), 0.11):
        codes.append(f"rss_peak_mismatch(jsonl={peak},meta={mt['resources'].get('rss_peak_mb')})")

    if import_uid:
        views_meta = mdata.get("views")
        if views_meta is not None and data.get("image_count") is not None and int(views_meta) != int(data["image_count"]):
            codes.append(f"views_mismatch(meta={views_meta},snap={data.get('image_count')})")
        imp = MODELS / "_imports" / import_uid
        imgs = list((imp / "images").glob("*")) if (imp / "images").is_dir() else []
        masks = list((imp / "masks").glob("*.png")) if (imp / "masks").is_dir() else []
        info.update({"import": import_uid, "import_images": len(imgs), "masks": len(masks), "views": views_meta})
        if not imgs:
            codes.append("import_images_missing")
        elif views_meta is not None and len(imgs) < int(views_meta):
            codes.append(f"import_lt_views(imgs={len(imgs)},views={views_meta})")
        if not (imp / "poses.json").is_file():
            codes.append("import_poses_missing")
        if do_hash and artifact_sha:
            try:
                sys.path.insert(0, str(ROOT / "backend"))
                from app.services.quality_gate import _import_package_hashes
                got_art, _ = _import_package_hashes(MODELS, import_uid)
                if got_art and got_art != artifact_sha:
                    codes.append("import_artifact_sha_mismatch")
            except Exception:
                codes.append("import_hash_unavailable")
    else:
        codes.append("no_import_uid")

    seed = (mdata.get("seed") or {})
    if not seed.get("source"):
        codes.append("seed_unrecorded")
    elif seed.get("source") == "mask-hull" and not (seed.get("points") or 0) > 0:
        codes.append("seed_points_zero")

    dens_max = ((mt.get("densify") or {}).get("max_total")) or mq.get("densify_max")
    sps = ((mt.get("timing") or {}).get("steps_per_sec_avg")) or mq.get("steps_per_sec")
    info.update({
        "iters": meta.get("iters") or params.get("iters"),
        "views": mdata.get("views") or data.get("image_count"),
        "seed": seed.get("source"),
        "vertices": verts or mq.get("vertices"),
        "densify_max": dens_max,
        "psnr": (mh.get("psnr") if mh else hold.get("psnr")),
        "ssim": (mh.get("ssim") if mh else hold.get("ssim")),
        "sps": sps,
        "rss_peak": peak,
        "ply_mb": round(ply.stat().st_size / 1048576, 2) if ply.is_file() else None,
        "eval_curve_n": len((mt.get("quality_curve") or [])),
        "gate": gate_status,
    })

    gate_psnr = None
    try:
        gate_row = con.execute("select gate_json from dev_model_runs where uid=?", (uid,)).fetchone()
        if gate_row and gate_row[0]:
            gj = json.loads(gate_row[0])
            gate_psnr = (gj.get("metrics") or {}).get("psnr")
            gm = (gj.get("hashes") or {}).get("model")
            if gm:
                snap["__gate_model_sha"] = gm
                if do_hash and verts is not None and uid in hash_cache and hash_cache[uid] != gm:
                    codes.append("gate_model_sha_mismatch")
    except Exception:
        pass
    if gate_psnr is not None and mh.get("psnr") is not None and not close(gate_psnr, mh.get("psnr"), 0.01):
        codes.append(f"gate_psnr_mismatch(gate={gate_psnr},meta={mh.get('psnr')})")

    if cap_sid:
        srow = con.execute("select import_uid, grade from orbit_capture_sessions where id=?", (cap_sid,)).fetchone()
        if not srow:
            codes.append("capture_session_dangling")
        elif import_uid and srow[0] != import_uid:
            codes.append(f"capture_import_mismatch({srow[0]})")
    else:
        codes.append("capture_session_missing")

    info["codes"] = codes
    return info


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=40)
    ap.add_argument("--no-hash", action="store_true")
    args = ap.parse_args()
    do_hash = not args.no_hash

    con = sqlite3.connect(str(DB))
    rows = con.execute("""
        select uid, status, gaussians, import_uid, capture_session_id,
               gate_status, snapshot_json, model_sha256, artifact_sha256
        from dev_model_runs
        where engine like '%opensplat%' or uid like 'opensplat%'
        order by created_at desc limit ?
    """, (args.limit,)).fetchall()

    cache, out = {}, []
    for row in rows:
        try:
            out.append(audit_run(con, row, do_hash, cache))
        except Exception as exc:
            out.append({"uid": row[0], "codes": [f"audit_error:{type(exc).__name__}:{exc}"], "status": row[1]})

    audit_dir = MODELS / "_audit"
    audit_dir.mkdir(parents=True, exist_ok=True)
    payload = {"generated_at": __import__("time").strftime("%Y-%m-%d %H:%M:%S"), "runs": out}
    (audit_dir / "evidence_audit.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"{'uid':28s} {'iters':>5s} {'views':>5s} {'seed':12s} {'dens':>7s} {'psnr':>6s} {'ssim':>6s} verdict")
    bad = 0
    for r in out:
        codes = r.get("codes") or []
        fatal = [c for c in codes if not c.startswith("capture_session_missing")]
        if fatal and r.get("status") == "completed":
            bad += 1
        print(f"{r['uid']:28s} {str(r.get('iters') or '-'):>5s} {str(r.get('views') or '-'):>5s} "
              f"{str(r.get('seed') or '-'):12s} {str(r.get('densify_max') or '-'):>7s} "
              f"{str(r.get('psnr') if r.get('psnr') is not None else '-'):>6s} "
              f"{str(r.get('ssim') if r.get('ssim') is not None else '-'):>6s} "
              f"{'OK' if not codes else ','.join(codes)[:110]}")
    print(f"SUMMARY runs={len(out)} with_issues={bad} audit={audit_dir / 'evidence_audit.json'}")
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

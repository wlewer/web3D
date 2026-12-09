#!/usr/bin/env python3
"""Train a recorded import package on native CPU OpenSplat (WSL).

Usage:
  python scripts/train_cpu_from_import.py orbit_62a76b9c [--iters 2000] [--res 960] [--val-image cam_12.png]

Design notes (2026-12-01):
- Runs synchronously inside the caller (backend owns long runs; a killed wrapper
  kills training, so the API never detaches it). CLI runs block until done.
- Every run writes a telemetry block into <out>.meta.json: timestamped step
  timing (ETA computed against the run's own --iters), densify growth, resource
  samples, holdout quality curve, host/engine identity and stage-tagged failures.
"""
import argparse
import hashlib
import json
import shlex
import subprocess
import sys
import time
from pathlib import Path

try:
    from provenance_contract import import_meta_provenance
    from training_schedule import effective_densify_until
except ImportError:  # imported as scripts.train_cpu_from_import
    from scripts.provenance_contract import import_meta_provenance
    from scripts.training_schedule import effective_densify_until

ROOT = Path(__file__).resolve().parents[1]
OPENSPLAT = ROOT / "models" / "opensplat"
WSL = ["wsl.exe", "-d", "Ubuntu-24.04", "-e", "bash", "-lc"]
POLL_SEC = 5
RUN_TIMEOUT_SEC = 12 * 3600  # keep running detached; wrapper just stops watching


def wsl_path(p: Path) -> str:
    p = Path(p).resolve()  # relative --out would otherwise yield /mnt//models/...
    drive = p.drive.rstrip(":").lower()
    return f"/mnt/{drive}/{p.as_posix().split(':/', 1)[-1]}"


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_opt(p: Path) -> str | None:
    """容错版：文件缺失/读失败返回 None，绝不因指纹计算失败而中断训练。"""
    try:
        return sha256_file(p) if Path(p).is_file() else None
    except Exception:
        return None


def wsl_get(cmd: str) -> str:
    try:
        r = subprocess.run(WSL + [cmd], capture_output=True, text=True, timeout=60)
        return (r.stdout or "").strip()
    except Exception:
        return ""


def parse_train_log(path: Path, iters: int = 2000) -> dict:
    """Epoch-stamped log → step timing + densify growth curve."""
    steps, densify = [], []
    if not path.is_file():
        return {"steps": steps, "densify": densify}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split(" ", 1)
        if len(parts) != 2:
            continue
        try:
            ts = float(parts[0])
        except ValueError:
            continue
        body = parts[1]
        if body.startswith("Step "):
            try:
                step = int(body.split(":", 1)[0].split()[1])
                steps.append((ts, step))
            except Exception:
                pass
        elif body.startswith("Densify "):
            try:
                step = int(body.split(":", 1)[0].split()[1])
                total = int(body.rsplit("total", 1)[1].strip().split()[0])
                densify.append({"step": step, "total": total})
            except Exception:
                pass
    timing = {}
    if len(steps) >= 2:
        t0, s0 = steps[0]
        t1, s1 = steps[-1]
        span = max(1e-6, t1 - t0)
        timing = {
            "first_step": s0, "last_step": s1,
            "elapsed_sec": round(t1 - t0, 2),
            "steps_per_sec_avg": round((s1 - s0) / span, 3),
        }
        tail = steps[-60:]
        if len(tail) >= 2:
            t2, s2 = tail[0]
            t3, s3 = tail[-1]
            timing["steps_per_sec_tail"] = round((s3 - s2) / max(1e-6, t3 - t2), 3)
            timing["eta_sec_at_tail_rate"] = round(max(0, iters - s3) / max(1e-6, (s3 - s2) / max(1e-6, t3 - t2)), 1)
    return {"steps": steps, "densify": densify, "timing": timing}


def resources_summary(path: Path) -> dict:
    rows = []
    if path.is_file():
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                rows.append(json.loads(line))
            except Exception:
                continue
    if not rows:
        return {}
    rss = [r.get("rss_kb", 0) for r in rows if r.get("rss_kb")]
    cpu = [float(r.get("cpu_pct") or 0) for r in rows]
    return {
        "samples": len(rows),
        "rss_peak_mb": round(max(rss) / 1024, 1) if rss else None,
        "cpu_avg_pct": round(sum(cpu) / len(cpu), 1) if cpu else None,
        "cpu_peak_pct": round(max(cpu), 1) if cpu else None,
        "rss_curve": [{"t": r.get("t"), "rss_mb": round((r.get("rss_kb") or 0) / 1024, 1)} for r in rows][:: max(1, len(rows) // 20)],
    }


def quality_curve(renders, step_of, gt: Path, mask: Path | None, work: Path) -> list:
    """Evaluate holdout at up to 5 sample steps so PSNR/SSIM trajectory is recorded."""
    out = []
    if not renders:
        return out
    picks = {renders[int(round(i * (len(renders) - 1) / 4))] for i in range(5)}
    for r in sorted(picks, key=lambda p: int(p.stem)):
        res_path = work / f"_q_{r.stem}.json"
        cmd = [sys.executable, str(ROOT / "vendors" / "openSplat" / "eval_holdout.py"),
               "--render", str(r), "--gt", str(gt), "--out", str(res_path), "--holdout", gt.name]
        if mask and mask.is_file():
            cmd += ["--mask", str(mask)]
        if subprocess.call(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0 and res_path.is_file():
            j = json.loads(res_path.read_text(encoding="utf-8"))
            out.append({"step": step_of(r), "psnr": j.get("psnr"), "ssim": j.get("ssim")})
            res_path.unlink(missing_ok=True)
    return out


def framing_stats(images_dir: Path, masks_dir: Path, names: list, limit: int = 12) -> dict:
    """主体高度填充 vs 面积：细长人形面积会误报偏低，必须两个一起看。"""
    import numpy as np
    from PIL import Image
    hs, areas = [], []
    for name in names[:limit]:
        mp = masks_dir / name
        if not mp.is_file():
            continue
        m = np.asarray(Image.open(mp).convert("L")) > 128
        if not m.any():
            continue
        ys, xs = np.where(m)
        hs.append((ys.max() - ys.min() + 1) / m.shape[0])
        areas.append(float(m.mean()))
    if not hs:
        return {}
    return {
        "height_fill_min": round(min(hs), 3), "height_fill_max": round(max(hs), 3),
        "area_min": round(min(areas), 3), "area_max": round(max(areas), 3),
        "note": "面积 15-75% 门槛对细长主体会误报；高度填充 >=0.5 视为构图合格",
    }


def main() -> int:
    args = None
    stage = "init"
    try:
        ap = argparse.ArgumentParser()
        ap.add_argument("import_uid")
        ap.add_argument("--iters", type=int, default=1000)
        ap.add_argument("--res", type=int, default=960, choices=[480, 960, 1440, 1920])
        ap.add_argument("--densify-until", type=int, default=0, dest="densify_until")
        ap.add_argument("--val-image", default="", dest="val_image",
                        help="holdout image name (default cam_24.png, else middle frame)")
        ap.add_argument("--seed", choices=["auto", "hull", "import"], default="auto",
                        help="auto=import points if present else mask-hull; hull=force mask back-projection")
        ap.add_argument("--max-frames", type=int, default=0, dest="max_frames",
                        help="帧子采样上限：>0 时对 spec.images 均匀抽帧（保首尾），内存预算降档用")
        ap.add_argument("--out", default="")
        args = ap.parse_args()
        densify_effective = effective_densify_until(args.densify_until, args.iters)

        import_dir = OPENSPLAT / "_imports" / args.import_uid
        poses = import_dir / "poses.json"
        images = import_dir / "images"
        if not poses.is_file() or not images.is_dir():
            print(f"导入包缺少 poses.json/images: {import_dir}", file=sys.stderr)
            return 2

        stage = "build_project"
        sys.path.insert(0, str(ROOT / "vendors" / "openSplat"))
        from known_poses import build_known_pose_project

        spec = json.loads(poses.read_text(encoding="utf-8"))
        # ★ 帧子采样（2026-12-08 内存预算降档）：只裁 spec["images"]（COLMAP 注册表）。
        #   build_known_pose_project 物理拷贝全部图片，但训练机位由 COLMAP 元数据决定 →
        #   裁注册表即裁训练帧；poses.position/target 距离语义、掩码、hull 种子自动对齐。
        #   均匀抽样保首尾，保证环覆盖不偏侧。
        _frame_subsample = None
        if args.max_frames and args.max_frames > 0:
            _imgs = spec.get("images") or []
            if len(_imgs) > args.max_frames:
                _idx = sorted({round(i * (len(_imgs) - 1) / (args.max_frames - 1))
                               for i in range(args.max_frames)})
                _frame_subsample = {"original": len(_imgs), "kept": len(_idx)}
                spec["images"] = [_imgs[i] for i in _idx]
                print(f"frame-subsample: {len(_imgs)} -> {len(_idx)} frames (uniform, first/last kept)")
        width = int(spec.get("width") or 1920)
        height = int(spec.get("height") or 1080)
        fov_deg = float(spec.get("fovDeg") or 50.0)
        work = OPENSPLAT / f"_work_cpu_{args.import_uid}"
        project = work / "nerf_project"
        project.parent.mkdir(parents=True, exist_ok=True)
        pts_obj = spec.get("points") if isinstance(spec.get("points"), dict) else {}
        has_seed = bool((pts_obj or {}).get("xyz"))
        # 动画/录制素材标准配方要求 hull 种子：即使导入包自带点云也允许强制覆盖
        if args.seed == "hull":
            has_seed = False
        elif args.seed == "import" and not has_seed:
            print("seed=import 但导入包无点云，回退 mask-hull", file=sys.stderr)
        if has_seed:
            _, copied = build_known_pose_project(project, images, spec, width=width, height=height, fov_deg=fov_deg)
            seed_info = {"source": "import-package", "points": len(pts_obj["xyz"]) // 3}
        else:
            scaffold = dict(spec)
            scaffold["points"] = {"xyz": [round(i * 0.01, 3) for i in range(192)], "rgb": [200] * 192}
            _, copied = build_known_pose_project(project, images, scaffold, width=width, height=height, fov_deg=fov_deg)
            seed_info = None
        print(f"project: {project} ({copied} images)")
        images_sorted = sorted(
            (p.name for p in (project / "images").iterdir() if p.is_file()),
            key=lambda n: (len(n), n),
        )
        if not images_sorted:
            print(f"项目没有图像: {project / 'images'}", file=sys.stderr)
            return 3
        val_name = args.val_image if (args.val_image and (project / "images" / args.val_image).is_file()) else (
            "cam_24.png" if (project / "images" / "cam_24.png").is_file() else images_sorted[len(images_sorted) // 2]
        )
        holdout_pose = None
        hit = next((x for x in (spec.get("images") or []) if x.get("name") == val_name), None)
        if hit:
            holdout_pose = {k: hit.get(k) for k in ("position", "target", "up")}

        stage = "auto_masks"
        mask_dir = project / "masks"
        if not mask_dir.is_dir() or not any(mask_dir.glob("*.png")):
            from train_pipeline import auto_generate_masks
            masked = auto_generate_masks(str(project))
            print(f"auto-masks: {masked}")

        if not has_seed:
            stage = "seed_hull"
            sys.path.insert(0, str(ROOT / "scripts"))
            from seed_hull import build_hull_points
            hull = build_hull_points(project / "images", mask_dir, spec.get("images") or [], width=width, height=height, fov_deg=fov_deg, exclude=val_name)
            if not hull.get("xyz"):
                print("mask-hull seed generation produced no points", file=sys.stderr)
                return 5
            spec["points"] = {"xyz": hull["xyz"], "rgb": hull["rgb"]}
            build_known_pose_project(project, images, spec, width=width, height=height, fov_deg=fov_deg)
            seed_info = {"source": "mask-hull", "points": len(hull["xyz"]) // 3,
                         "cameras_used": hull.get("cameras_used"), "holdout_excluded": val_name}
            print(f"seed: mask-hull {seed_info['points']} points")
        out = Path(args.out).resolve() if args.out else OPENSPLAT / f"{args.import_uid}_cpu{args.res}.ply"
        out.parent.mkdir(parents=True, exist_ok=True)
        work.mkdir(parents=True, exist_ok=True)

        wsl_root = f"/opt/web3d_work/{args.import_uid}"
        wsl_proj = f"{wsl_root}/proj"
        wsl_out = f"{wsl_root}/out.ply"

        stage = "stage"
        stage_cmd = (
            f"rm -rf {shlex.quote(wsl_root)} && mkdir -p {shlex.quote(wsl_proj)} && "
            f"cp -a {shlex.quote(wsl_path(project))}/. {shlex.quote(wsl_proj)}/"
        )
        if subprocess.call(WSL + [stage_cmd]) != 0:
            print("stage project to WSL ext4 failed", file=sys.stderr)
            return 3

        stage = "train"
        env_prefix = f"DENSIFY_UNTIL={int(args.densify_until)} " if int(args.densify_until or 0) > 0 else ""
        cmd = (
            f"{env_prefix}VAL_IMAGE={shlex.quote(val_name)} bash {shlex.quote(wsl_path(ROOT / 'scripts' / 'native_cpu_train.sh'))} "
            f"{shlex.quote(wsl_proj)} {shlex.quote(wsl_out)} {args.iters} {args.res}"
        )
        print(f"run: {cmd}", flush=True)
        proc = subprocess.Popen(WSL + [cmd], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        tail = []
        for raw in iter(proc.stdout.readline, b""):
            line = raw.decode("utf-8", "replace").rstrip()
            tail = (tail + [line])[-40:]
            print(line, flush=True)
        rc = proc.wait()
        if rc != 0:
            print("training failed rc=%s%s" % (rc, chr(10) + chr(10).join(tail[-8:])), file=sys.stderr)
            return rc
        stage = "fetch"
        eval_dir = out.with_name(out.stem + "_eval")
        fetch = (
            f"cp {shlex.quote(wsl_out)} {shlex.quote(wsl_path(out))} && "
            f"rm -rf {shlex.quote(wsl_path(eval_dir))} && "
            f"cp -a {shlex.quote(wsl_root + '/out_eval')} {shlex.quote(wsl_path(eval_dir))}"
        )
        if subprocess.call(WSL + [fetch]) != 0:
            print("fetch trained artifacts back to models/ failed", file=sys.stderr)
            return 4

        stage = "evaluate"
        renders = sorted(
            (p for p in eval_dir.glob("*.png") if p.stem.isdigit()),
            key=lambda p: int(p.stem),
        )
        result = {}
        if renders:
            result_path = eval_dir / "result.json"
            eval_cmd = [
                sys.executable, str(ROOT / "vendors" / "openSplat" / "eval_holdout.py"),
                "--render", str(renders[-1]),
                "--gt", str(project / "images" / val_name),
                "--out", str(result_path), "--holdout", val_name,
            ]
            mask = project / "masks" / val_name
            if mask.is_file():
                eval_cmd += ["--mask", str(mask)]
            if subprocess.call(eval_cmd) == 0 and result_path.is_file():
                result = json.loads(result_path.read_text(encoding="utf-8"))

        stage = "telemetry"
        log_info = parse_train_log(eval_dir / "train.log", iters=args.iters)
        vertices = None
        try:
            head = out.open("rb").read(4096).decode("ascii", "ignore")
            import re as _re
            m = _re.search(r"element vertex (\d+)", head)
            vertices = int(m.group(1)) if m else None
        except Exception:
            pass
        telemetry = {
            "schema": "web3d-train-telemetry/v1",
            "timing": log_info.get("timing") or {},
            "densify": {
                "samples": log_info.get("densify", [])[:: max(1, len(log_info.get("densify", [])) // 20)],
                "max_total": max((d["total"] for d in log_info.get("densify", [])), default=None),
                "final_total": (log_info.get("densify") or [{}])[-1].get("total"),
            },
            "resources": resources_summary(eval_dir / "resources.jsonl"),
            "quality_curve": quality_curve(
                renders, lambda p: int(p.stem), project / "images" / val_name,
                (project / "masks" / val_name), work,
            ),
            "artifacts": {"vertices": vertices, "ply_mb": round(out.stat().st_size / 1048576, 2) if out.exists() else None},
            "env": {
                "host_kernel": wsl_get("uname -r"),
                "cpu": wsl_get("awk -F: '/model name/{print $2; exit}' /proc/cpuinfo").strip(),
                "nproc": wsl_get("nproc"),
                "mem_total_kb": wsl_get("awk '/MemTotal/{print $2}' /proc/meminfo"),
                "engine_sha256": wsl_get(f"sha256sum /opt/opensplat/build-p0/opensplat | cut -d' ' -f1"),
                "runner_sha256": sha256_file(ROOT / "scripts" / "native_cpu_train.sh"),
                "wrapper_sha256": sha256_file(Path(__file__)),
                # 补齐种子/位姿脚本指纹（原先只有 runner/wrapper，无法判断种子与位姿算法版本）
                "seed_sha256": sha256_opt(ROOT / "scripts" / "seed_hull.py"),
                "pose_sha256": sha256_opt(ROOT / "vendors" / "openSplat" / "known_poses.py"),
                "script_args": {"iters": args.iters, "res": args.res, "val_image": val_name, "densify_until": int(args.densify_until or 0),
                                "densify_until_effective": densify_effective,
                                "seed": args.seed,
                                },
            },
            "data": {
                "seed": seed_info,
                "framing": framing_stats(project / "images", mask_dir, images_sorted),
                "views": copied,
                "mask_count": len(list(mask_dir.glob("*.png"))) if mask_dir.is_dir() else 0,
                "resolution": [int(spec.get("width") or 1920), int(spec.get("height") or 1080)],
                "fov_deg": float(spec.get("fovDeg") or 50.0),
            },
        }

        stage = "geometry_quality"
        geo = {}
        try:
            got = subprocess.run(
                [sys.executable, str(ROOT / "scripts" / "ply_quality.py"), str(out)],
                capture_output=True, text=True, timeout=900,
            )
            txt = got.stdout or ""
            a, b = txt.find("{"), txt.rfind("}")
            if a >= 0 and b > a:
                geo = json.loads(txt[a:b + 1])
        except Exception:
            geo = {}
        meta = {
            "uid": out.stem,
            "source": "known_poses",
            "input_kind": "known_poses",
            "import_uid": args.import_uid,
            "iters": args.iters,
            "train_iters": args.iters,
            "densify_until": int(args.densify_until or 0),
            "densify_until_effective": densify_effective,
            "final_step": (log_info.get("timing") or {}).get("last_step") or args.iters,
            "image_count": copied,
            "num_downscales": 2 if args.res == 480 else (0 if args.res in (1440, 1920) else 1),
            "resolution_schedule": 100000,
            "holdout_image": val_name,
            "holdout_pose": holdout_pose,
            "holdout_pose_sha256": (
                hashlib.sha256(json.dumps(holdout_pose, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
                if holdout_pose else None
            ),
            "device": "cpu-native",
            "engine": "opensplat 1.2.2 p0-replay",
            "holdout_eval": result,
            "quality": {
                "vertices": vertices,
                "steps_per_sec": (log_info.get("timing") or {}).get("steps_per_sec_avg"),
                "densify_max": telemetry["densify"]["max_total"],
            },
            "telemetry": telemetry,
        }
        try:
            meta["quality"].update({
                k: geo.get(k) for k in
                ("d50", "p99", "rel_outliers", "knn_outlier_pct", "knn_p99_ratio", "opacity_lt_0_05_pct")
                if geo.get(k) is not None
            })
        except Exception as _ge:
            print(f"[WARN] 几何质量并入 meta 失败: {_ge}", file=sys.stderr)
        meta["provenance"] = {}
        meta["provenance_complete"] = False
        meta["temporal_sequence"] = False
        import_meta = {}
        try:
            import_meta = json.loads((import_dir / "meta.json").read_text(encoding="utf-8"))
            meta["capture_session_id"] = import_meta.get("captureSessionId") or import_meta.get("capture_session_id")
            meta["capture_family_key"] = import_meta.get("family_key") or import_meta.get("familyKey")
            meta["import_artifact_sha256"] = import_meta.get("artifact_sha256")
            prov, complete, temporal = import_meta_provenance(import_meta)
            # Q1 增强：dev 的 complete 按 CAPTURE_KEYS(含 4D 时间字段)判定，3D 静态录制恒 false；
            # 叠加作者的 3D/4D 分层规则重算，保留 3D 静态成功案例的完整性标记。
            _is_4d = bool(prov.get("fps") and int(prov.get("moments") or 0) > 1)
            _req = ["cams", "resolution", "has_alpha_mask"] + (["fps", "moments", "duration_sec"] if _is_4d else [])
            complete = all(prov.get(k) not in (None, "") for k in _req)
            meta["provenance"] = prov
            meta["provenance_complete"] = complete
            meta["temporal_sequence"] = temporal
        except Exception as _pe:
            print(f"[WARN] provenance 结构化组装失败（按不完整记录处理）: {_pe}", file=sys.stderr)
            meta["provenance"] = {}
            meta["provenance_complete"] = False
            meta["temporal_sequence"] = False
        if import_meta:
            im = import_meta.get("meta") or {}
            meta["source_zip"] = im.get("source_zip")
            meta["segment_index"] = im.get("segment_index")
        # 采集护照血缘：import-frames 会创建 session；关联后门禁不再误报 capture_missing，
        # 同导入包的多次运行共享 family_key，可用于基线与稳定性比较。
        try:
            import sqlite3
            dbp = ROOT / "backend" / "web3d.db"
            if dbp.exists():
                con = sqlite3.connect(str(dbp))
                con.row_factory = sqlite3.Row
                row = con.execute(
                    "select id, family_key, profile_id from orbit_capture_sessions where import_uid = ?",
                    (args.import_uid,),
                ).fetchone()
                if row:
                    meta["capture_session_id"] = row["id"]
                    meta["capture_family_key"] = row["family_key"] or None
                    _pid = row["profile_id"]
                    if _pid:
                        meta["capture_profile_id"] = _pid
                        prow = con.execute(
                            "select snapshot, summary, version from orbit_capture_profiles where id = ?", (_pid,)
                        ).fetchone()
                        if prow and prow["snapshot"]:
                            try:
                                _snap = json.loads(prow["snapshot"])
                                _summ = json.loads(prow["summary"]) if prow["summary"] else {}
                                _traj = _snap.get("traj") or {}
                                _opts = _snap.get("options") or {}
                                _rec = _snap.get("rec") or {}
                                _rig = _rec.get("rig") or {}
                                # 注：profile.snapshot 无 shape 字段，用 boundsRadius / rigRadiusM 表达尺度；
                                #     真实机位来自 rec.rig（3DGS 阵列），traj 仅描述轨迹窗口。
                                meta["l1_capture"] = {
                                    "profile_id": _pid,
                                    # 录制版本号（每次录制 +1；如 RobotExpressive v46）——「提升维度」的主轴
                                    "profile_version": prow["version"],
                                    "model_key": _snap.get("modelKey") or _snap.get("model_key"),
                                    "bounds_radius": _snap.get("boundsRadius"),
                                    "rig_radius_m": _snap.get("rigRadiusM"),
                                    "rec_mode": _rec.get("mode") or _snap.get("recMode"),
                                    "rec_transparent": _rec.get("transparent",
                                                               _opts.get("transparent")),
                                    "rig_layout": _rig.get("layout"),
                                    "rig_camera_count": _rig.get("cameraCount"),
                                    "rig_tier_count": _rig.get("tierCount"),
                                    "rig_elevation_deg": _rig.get("elevationDeg"),
                                    "rig_elevation_max_deg": _rig.get("elevationMaxDeg"),
                                    "rig_band_gap_deg": _rig.get("bandGapDeg"),
                                    "traj_mode": _traj.get("mode"),
                                    "samples_per_ring": _traj.get("samplesPerRing"),
                                    "traj_tier_count": _traj.get("tierCount"),
                                    "elevation_min_deg": _traj.get("elevationMinDeg"),
                                    "elevation_max_deg": _traj.get("elevationMaxDeg"),
                                    "azimuth_span_deg": _traj.get("azimuthSpanDeg"),
                                    "radius_scale": _traj.get("radiusScale"),
                                    "fov_deg": _opts.get("fovDeg"),
                                    "aspect": _opts.get("aspect"),
                                    "capture_height": _opts.get("captureHeight"),
                                    "qa_pass_rate": _summ.get("passRate"),
                                    "qa_frames": _summ.get("frames"),
                                    "qa_tiers": _summ.get("tiers"),
                                    "qa_cameras": _summ.get("cameras"),
                                }
                            except Exception as _se:
                                print(f"[WARN] profile snapshot 解析失败: {_se}", file=sys.stderr)
                con.close()
        except Exception as _de:
            print(f"[WARN] 采集血缘查询失败: {_de}", file=sys.stderr)

        # ── L1~L5 分层记录（M1，2026-12-08）：把「录制→导入→训练→结果→环境」细微参数统一归档，
        #    供后台追溯查询。只新增分组字段，不改动任何既有字段（向后兼容）。
        try:
            _imgs = spec.get("images") or []
            _dists = []
            for _im in _imgs:
                _p, _t = _im.get("position"), _im.get("target")
                try:
                    if _p and _t and len(_p) == 3 and len(_t) == 3:
                        _dists.append((((float(_p[0]) - float(_t[0])) ** 2
                                        + (float(_p[1]) - float(_t[1])) ** 2
                                        + (float(_p[2]) - float(_t[2])) ** 2) ** 0.5))
                except Exception:
                    continue
            _pts = spec.get("points") if isinstance(spec.get("points"), dict) else {}
            _seed_xyz = _pts.get("xyz") or []
            _env = telemetry.get("env") or {}
            _rs = telemetry.get("resources") or {}
            _dens = telemetry.get("densify") or {}
            meta.setdefault("l1_capture", {})
            # has_alpha_mask 兜底：档案 rec.transparent 是录制侧真值，比导入方声明更可靠。
            # （否则 3D 静态录制常因导入方未声明而永远 provenance_complete=False）
            _l1 = meta.get("l1_capture") or {}
            if _l1.get("rec_transparent") is not None:
                _prov = meta.get("provenance") or {}
                if not _prov.get("has_alpha_mask"):
                    _prov["has_alpha_mask"] = bool(_l1["rec_transparent"])
                    meta["provenance"] = _prov
                    _is4b = bool(meta.get("temporal_sequence"))
                    _rq2 = ["cams", "resolution", "has_alpha_mask"] + (["fps", "moments", "duration_sec"] if _is4b else [])
                    meta["provenance_complete"] = all(_prov.get(k) not in (None, "") for k in _rq2)
            meta["l2_import"] = {
                "pose_source": import_meta.get("pose_source") or "poses_json",
                "target_distance_min": round(min(_dists), 4) if _dists else None,
                "target_distance_max": round(max(_dists), 4) if _dists else None,
                "target_distance_spread_pct": (round((max(_dists) - min(_dists)) / (min(_dists) or 1) * 100, 2) if _dists else None),
                "fov_vertical_deg": float(spec.get("fovDeg") or 50.0),
                "has_points_seed": bool(_seed_xyz),
                "seed_points": (len(_seed_xyz) // 3) if _seed_xyz else ((seed_info or {}).get("points")),
                "seed_source": (seed_info or {}).get("source"),
                "frame_count": len(_imgs),
                # 帧子采样溯源：只在发生抽样时写入（frame_count=抽样后实际训练帧数）
                "frame_subsample": _frame_subsample,
                "resolution": [int(spec.get("width") or 1920), int(spec.get("height") or 1080)],
            }
            meta["l3_train"] = {
                "iters": args.iters,
                "res": args.res,
                "densify_until": int(args.densify_until or 0),
                "seed_mode": args.seed,
                "num_downscales": meta.get("num_downscales"),
                "resolution_schedule": meta.get("resolution_schedule"),
                "device": "cpu-native",
                "scripts": {
                    "driver": {"name": "train_cpu_from_import.py", "sha256": _env.get("wrapper_sha256")},
                    "runner": {"name": "native_cpu_train.sh", "sha256": _env.get("runner_sha256")},
                    "seed": {"name": "seed_hull.py", "sha256": _env.get("seed_sha256")},
                    "pose": {"name": "known_poses.py", "sha256": _env.get("pose_sha256")},
                },
            }
            meta["l4_result"] = {
                "holdout_eval": meta.get("holdout_eval"),
                "quality": meta.get("quality"),
                "densify_peak": _dens.get("max_total"),
                "densify_final": _dens.get("final_total"),
                "curves_located_at": {"densify": "telemetry.densify.samples", "rss": "telemetry.resources.rss_curve", "psnr": "telemetry.quality_curve"},
            }
            meta["l5_env"] = {
                "wsl_memory_mb": (round(int(_env.get("mem_total_kb")) / 1024) if _env.get("mem_total_kb") else None),
                "nproc": _env.get("nproc"),
                "cpu": _env.get("cpu"),
                "engine_sha256": _env.get("engine_sha256"),
                "peak_rss_mb": _rs.get("rss_peak_mb"),
                "cpu_avg_pct": _rs.get("cpu_avg_pct"),
            }
            # 最终完整性判定：L2/L3 关键字段 + 4 个脚本指纹，缺一即不完整
            _need = [("l2_import", "frame_count"), ("l2_import", "pose_source"),
                     ("l2_import", "target_distance_min"), ("l2_import", "fov_vertical_deg"),
                     ("l3_train", "iters"), ("l3_train", "res"),
                     ("l3_train", "densify_until"), ("l3_train", "seed_mode")]
            _fields_ok = all((meta.get(a) or {}).get(b) is not None for a, b in _need)
            _scripts = meta["l3_train"].get("scripts") or {}
            _sha_ok = all((_scripts.get(k) or {}).get("sha256") for k in ("driver", "runner", "seed", "pose"))
            meta["provenance_complete"] = bool(meta.get("provenance_complete") and _fields_ok and _sha_ok)
            if not meta["provenance_complete"]:
                print(f"[WARN] 记录不完整：fields_ok={_fields_ok} sha_ok={_sha_ok} "
                      f"provenance={meta.get('provenance_complete')}", file=sys.stderr)
        except Exception as _le2:
            print(f"[WARN] L1~L5 组装失败（记录按不完整处理）: {_le2}", file=sys.stderr)
            meta["provenance_complete"] = False

        out.with_suffix(".meta.json").write_text(
            json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"meta: {out.with_suffix('.meta.json')}")
        return 0
    except Exception as exc:  # stage-tagged failure, still leaves a forensic record
        try:
            out = Path(getattr(args, "out", "") or (OPENSPLAT / f"{getattr(args, 'import_uid', 'unknown')}_cpu{getattr(args, 'res', 960)}.ply"))
            meta_path = out.with_suffix(".meta.json")
            partial = {}
            if meta_path.exists():
                try:
                    partial = json.loads(meta_path.read_text(encoding="utf-8"))
                except Exception:
                    partial = {}
            partial.setdefault("failure", {})
            partial["failure"].update({
                "stage": stage,
                "type": type(exc).__name__,
                "message": str(exc)[:2000],
            })
            meta_path.write_text(json.dumps(partial, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
        print(f"FAILED stage={stage}: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 9


if __name__ == "__main__":
    raise SystemExit(main())

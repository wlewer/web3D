"""Gate edges: dangling lineage, artifact mutation and holdout regressions."""
import hashlib
import json

import pytest

from app.models.dev_knowledge import DevModelRun
from app.services.quality_gate import evaluate_model_run


def _artifact(root, uid, *, vertices=1000, outliers=10.0, header=True):
    header_line = f"element vertex {vertices}\n" if header else ""
    (root / f"{uid}.ply").write_bytes(
        f"ply\nformat ascii 1.0\n{header_line}end_header\n".encode("ascii")
    )
    (root / f"{uid}.meta.json").write_text(
        f'{{"final_step": 100, "quality": {{"vertices": {vertices}}}}}',
        encoding="utf-8",
    )


def _run(uid, *, snapshot_extra=None, **kwargs):
    snapshot = {
        "quality": {"vertices": 1000, "rel_outliers": 10.0, "d50": 1.0, "p99": 3.0},
        "params": {"final_step": 100},
        "task": {"status": "completed", "task_type": "train"},
        "capture": {},
        "data": {},
    }
    snapshot.update(snapshot_extra or {})
    return DevModelRun(
        uid=uid,
        family_key="edge-family",
        status="completed",
        source_method="colmap",
        snapshot_json=snapshot,
        **kwargs,
    )


@pytest.mark.asyncio
async def test_dangling_capture_is_blocked(db_session, tmp_path):
    _artifact(tmp_path, "dangling")
    run = _run("dangling", capture_session_id="missing-session")
    db_session.add(run)
    await db_session.commit()

    result = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    assert result["raw_overall"] == "block"
    assert result["stages"]["G0_capture"] == "block"
    assert "capture_dangling" in result["blocking_codes"]


@pytest.mark.asyncio
async def test_invalid_ply_header_is_blocked(db_session, tmp_path):
    _artifact(tmp_path, "bad-header", header=False)
    run = _run("bad-header")
    db_session.add(run)
    await db_session.commit()

    result = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    assert result["raw_overall"] == "block"
    assert "ply_header_invalid" in result["blocking_codes"]


@pytest.mark.asyncio
async def test_artifact_mutation_is_detected(db_session, tmp_path):
    _artifact(tmp_path, "mutated")
    run = _run("mutated")
    db_session.add(run)
    await db_session.commit()

    first = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    assert first["hashes"]["model"] == hashlib.sha256(
        (tmp_path / "mutated.ply").read_bytes()
    ).hexdigest()

    (tmp_path / "mutated.ply").write_bytes(b"ply\nformat ascii 1.0\nelement vertex 999\nend_header\n")
    second = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    assert second["raw_overall"] == "block"
    assert "artifact_mutated" in second["blocking_codes"]


@pytest.mark.asyncio
async def test_holdout_failure_and_regression_affect_g3(db_session, tmp_path):
    _artifact(tmp_path, "holdout-base", vertices=1000, outliers=10.0)
    _artifact(tmp_path, "holdout-failed", vertices=1000, outliers=10.0)
    _artifact(tmp_path, "holdout-worse", vertices=1000, outliers=10.0)
    baseline = _run(
        "holdout-base",
        is_baseline=True,
        snapshot_extra={"holdout_eval": {
            "status": "ok", "holdout_image": "middle.png",
            "psnr": 25.0, "ssim": 0.9, "metric_version": "v1",
        }},
    )
    failed = _run("holdout-failed", snapshot_extra={"holdout_eval": {
        "status": "failed", "holdout_image": "middle.png", "error": "render missing",
    }})
    worse = _run("holdout-worse", snapshot_extra={"holdout_eval": {
        "status": "ok", "holdout_image": "middle.png",
        "psnr": 22.0, "ssim": 0.7, "metric_version": "v1",
    }})
    db_session.add_all([baseline, failed, worse])
    await db_session.commit()

    failed_result = await evaluate_model_run(db_session, failed, models_dir=tmp_path)
    assert failed_result["stages"]["G3_quality"] == "warn"
    assert any(c["code"] == "holdout_eval_failed" for c in failed_result["checks"])

    worse_result = await evaluate_model_run(db_session, worse, models_dir=tmp_path)
    assert worse_result["stages"]["G3_quality"] == "block"
    assert "holdout_regression" in worse_result["blocking_codes"]


@pytest.mark.asyncio
async def test_known_poses_colmap_fallback_is_blocked(db_session, tmp_path):
    _artifact(tmp_path, "known-fallback")
    (tmp_path / "known-fallback.meta.json").write_text(
        '{"final_step": 100, "source": "colmap", "quality": {"vertices": 1000}}',
        encoding="utf-8",
    )
    run = _run(
        "known-fallback", import_uid="orbit_deadbeef",
        snapshot_extra={"data": {"input_kind": "known_poses", "image_count": 10}},
    )
    db_session.add(run)
    await db_session.commit()

    result = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    assert result["raw_overall"] == "block"
    assert "known_poses_fallback" in result["blocking_codes"]


@pytest.mark.asyncio
async def test_malformed_snapshot_fails_readably(db_session, tmp_path):
    _artifact(tmp_path, "malformed")
    run = _run("malformed")
    run.snapshot_json = {
        "quality": "bad", "data": [], "params": None, "capture": "bad",
        "holdout_eval": ["bad"], "task": "bad",
    }
    db_session.add(run)
    await db_session.commit()

    result = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    assert result["schema"] == "web3d-quality-gate/v1"
    assert result["raw_overall"] in ("warn", "block")


@pytest.mark.asyncio
async def test_d50_is_skipped_across_scales(db_session, tmp_path):
    _artifact(tmp_path, "scale-base")
    _artifact(tmp_path, "scale-candidate")
    baseline = _run(
        "scale-base", is_baseline=True,
        snapshot_extra={"params": {"final_step": 100, "max_image_size": 2000}},
    )
    candidate = _run(
        "scale-candidate",
        snapshot_extra={
            "params": {"final_step": 100, "max_image_size": 1000},
        },
    )
    candidate.snapshot_json["quality"]["d50"] = 3.0
    db_session.add_all([baseline, candidate])
    await db_session.commit()

    result = await evaluate_model_run(db_session, candidate, models_dir=tmp_path)
    assert not any(c["code"] == "d50_same_capture_regression" for c in result["checks"])
    assert any(c["code"] == "baseline_not_comparable" for c in result["checks"])


@pytest.mark.asyncio
async def test_import_package_hash_recovers_legacy_lineage(db_session, tmp_path):
    _artifact(tmp_path, "legacy-pkg")
    pkg = tmp_path / "_imports" / "pkg1"
    (pkg / "images").mkdir(parents=True)
    (pkg / "images" / "a.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"x" * 32)
    (pkg / "poses.json").write_text('{"images": []}', encoding="utf-8")
    (pkg / "meta.json").write_text(
        json.dumps({"source": "orbit", "has_poses": True, "meta": {"sceneId": "x"}}),
        encoding="utf-8",
    )
    run = _run("legacy-pkg", import_uid="pkg1")
    db_session.add(run)
    await db_session.commit()
    await db_session.refresh(run)

    result = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    assert len(result["hashes"]["input_artifact"]) == 64
    assert not any(c["code"] == "import_manifest_missing" for c in result["checks"])


def test_model_card_uses_gate_recovered_input_hash():
    from types import SimpleNamespace

    from app.services.model_card import input_artifact_sha

    assert input_artifact_sha(SimpleNamespace(
        artifact_sha256="", gate_json={"hashes": {"input_artifact": "abc"}})) == "abc"
    assert input_artifact_sha(SimpleNamespace(
        artifact_sha256="real", gate_json={"hashes": {"input_artifact": "abc"}})) == "real"


@pytest.mark.asyncio
async def test_known_poses_preview_rig_is_flagged(db_session, tmp_path):
    _artifact(tmp_path, "preview24")
    run = _run("preview24", import_uid="pkg-preview", snapshot_extra={"data": {"input_kind": "known_poses", "image_count": 24}})
    db_session.add(run)
    await db_session.commit()
    await db_session.refresh(run)

    result = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    codes = {c["code"]: c["status"] for c in result["checks"]}
    assert codes.get("preview_rig") == "warn"


@pytest.mark.asyncio
async def test_low_resolution_holdout_is_flagged(db_session, tmp_path):
    _artifact(tmp_path, "lowres")
    run = _run("lowres", import_uid="pkg-lowres", snapshot_extra={
        "holdout_eval": {"status": "ok", "psnr": 25.0, "ssim": 0.9,
                         "render_width": 480, "render_height": 270,
                         "gt_width": 1920, "gt_height": 1080},
    })
    db_session.add(run)
    await db_session.commit()
    await db_session.refresh(run)

    result = await evaluate_model_run(db_session, run, models_dir=tmp_path)
    codes = {c["code"]: c["status"] for c in result["checks"]}
    assert codes.get("holdout_low_resolution") == "warn"

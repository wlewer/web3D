import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.param_ledger import layer_count, parse_version, training_row


def test_version_and_layers():
    assert parse_version("4d-RobotExpressive-Dance-S07-20261204-2146.zip") == "S07"
    assert parse_version("4d-BrainStem-animation_0-S02of18.zip") == "S02"
    assert parse_version("no-version.zip") == ""
    assert layer_count([{"elevation_deg": -15}, {"elevation_deg": 10}, {"elevation_deg": 35}, {"elevation_deg": 60}]) == 4


def test_training_row_links_import_meta(tmp_path):
    imp = tmp_path / "models/opensplat/_imports/orbit_x/meta.json"
    imp.parent.mkdir(parents=True)
    imp.write_text(json.dumps({"meta": {
        "modelUrl": "RobotExpressive.glb", "clip": "Dance", "version": "S07",
        "source_zip": "4d-RobotExpressive-Dance-S07.zip", "moment": "0",
    }}), encoding="utf-8")
    run = tmp_path / "models/opensplat/run.meta.json"
    run.write_text(json.dumps({
        "uid": "run1", "import_uid": "orbit_x",
        "holdout_eval": {"psnr": 26.5, "ssim": 0.97, "psnr_full": 33.0, "ssim_full": 0.99},
        "quality": {"vertices": 150000, "steps_per_sec": 1.0},
        "telemetry": {"data": {"views": 24, "resolution": [1920, 1080], "seed": {"source": "mask-hull", "points": 19200}},
                      "env": {"script_args": {"iters": 1200, "res": 960, "densify_until": 1200,
                                               "densify_until_effective": 1200, "val_image": "cam_24.png"}}},
        "provenance_complete": True, "temporal_sequence": True,
    }), encoding="utf-8")
    row = training_row(run, tmp_path)
    assert row["model"] == "RobotExpressive"
    assert row["clip"] == "Dance"
    assert row["version"] == "S07"
    assert row["densify_requested"] == 1200 and row["densify_effective"] == 1200
    assert row["psnr"] == 26.5 and row["cams"] == 24
    assert row["provenance_complete"] is True

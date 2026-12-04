"""P3 single-view holdout metrics stay deterministic and honest."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys

import pytest
from PIL import Image

_SCRIPT = Path(__file__).resolve().parents[2] / "vendors" / "openSplat" / "eval_holdout.py"
_PIPELINE = Path(__file__).resolve().parents[2] / "vendors" / "openSplat" / "train_pipeline.py"
pytestmark = pytest.mark.skipif(
    not _SCRIPT.is_file(), reason="vendors/openSplat is not tracked in this repo (apply vendor patch)"
)


def _solid(path, color):
    Image.new("RGB", (32, 32), color).save(path)


def test_holdout_eval_identical_images(tmp_path):
    script = Path(__file__).resolve().parents[2] / "vendors" / "openSplat" / "eval_holdout.py"
    render = tmp_path / "render.png"
    gt = tmp_path / "gt.png"
    out = tmp_path / "result.json"
    _solid(render, (220, 40, 30))
    _solid(gt, (220, 40, 30))
    proc = subprocess.run(
        [sys.executable, str(script), "--render", str(render), "--gt", str(gt),
         "--out", str(out), "--holdout", "middle.png"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    assert proc.returncode == 0, proc.stderr
    result = json.loads(out.read_text(encoding="utf-8"))
    assert result["status"] == "ok"
    assert result["psnr"] == 100.0
    assert result["ssim"] == 1.0
    assert result["lpips"] is None
    assert result["holdout_image"] == "middle.png"
    assert result["metric_version"]


def test_holdout_eval_masks_background(tmp_path):
    import numpy as np

    script = Path(__file__).resolve().parents[2] / "vendors" / "openSplat" / "eval_holdout.py"
    render = tmp_path / "render.png"
    gt = tmp_path / "gt.png"
    mask = tmp_path / "mask.png"
    out = tmp_path / "result.json"
    Image.fromarray(np.full((32, 32, 3), (220, 40, 30), dtype=np.uint8)).save(gt)
    mixed = np.full((32, 32, 3), (0, 0, 0), dtype=np.uint8)
    mixed[:, :16] = (220, 40, 30)
    Image.fromarray(mixed).save(render)
    m = np.zeros((32, 32), dtype=np.uint8)
    m[:, :16] = 255
    Image.fromarray(m).save(mask)
    proc = subprocess.run(
        [sys.executable, str(script), "--render", str(render), "--gt", str(gt),
         "--out", str(out), "--holdout", "middle.png", "--mask", str(mask)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    assert proc.returncode == 0, proc.stderr
    result = json.loads(out.read_text(encoding="utf-8"))
    assert result["metric_region"] == "subject"
    assert result["psnr"] == 100.0
    assert result["ssim"] == 1.0
    assert result["psnr_full"] < 100.0


def test_holdout_eval_detects_difference(tmp_path):
    script = Path(__file__).resolve().parents[2] / "vendors" / "openSplat" / "eval_holdout.py"
    render = tmp_path / "render.png"
    gt = tmp_path / "gt.png"
    out = tmp_path / "result.json"
    _solid(render, (0, 0, 0))
    _solid(gt, (255, 255, 255))
    proc = subprocess.run(
        [sys.executable, str(script), "--render", str(render), "--gt", str(gt),
         "--out", str(out), "--holdout", "held.png"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    assert proc.returncode == 0, proc.stderr
    result = json.loads(out.read_text(encoding="utf-8"))
    assert result["psnr"] == 0.0
    assert result["ssim"] < 0.1
    assert result["lpips"] is None


def _load_pipeline():
    spec = importlib.util.spec_from_file_location("train_pipeline", _PIPELINE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_holdout_root_accepts_nerf_project_dir(tmp_path):
    work = tmp_path / "_work_x"
    (work / "nerf_project").mkdir(parents=True)
    mod = _load_pipeline()
    assert mod._holdout_root(str(work / "nerf_project")) == str(work)
    assert mod._holdout_root(str(work)) == str(work)

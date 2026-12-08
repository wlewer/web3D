"""Video frame QA thresholds separate low-texture frames from usable ones."""
import importlib.util
from pathlib import Path

import numpy as np
from PIL import Image

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "frame_qa.py"
spec = importlib.util.spec_from_file_location("frame_qa", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def test_verdict_thresholds():
    assert mod.verdict(599, 600, 1000) == "reject"
    assert mod.verdict(600, 600, 1000) == "warn"
    assert mod.verdict(1000, 600, 1000) == "ok"


def test_sift_count_separates_blank_and_texture(tmp_path):
    blank = tmp_path / "blank.png"
    Image.fromarray(np.full((512, 512), 200, dtype=np.uint8)).save(blank)
    rng = np.random.default_rng(7)
    noise = tmp_path / "noise.png"
    Image.fromarray(rng.integers(0, 255, (512, 512), dtype=np.uint8)).save(noise)
    assert mod.sift_count(blank) == 0
    assert mod.sift_count(noise) > 600

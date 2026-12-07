import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.seed_hull import build_hull_points


def _write_cam(root: Path, name: str) -> None:
    img_dir = root / "images"
    msk_dir = root / "masks"
    img_dir.mkdir(parents=True, exist_ok=True)
    msk_dir.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.full((40, 60, 3), 128, np.uint8)).save(img_dir / name)
    mask = np.zeros((40, 60), np.uint8)
    mask[10:30, 20:40] = 255
    Image.fromarray(mask).save(msk_dir / name)


def test_holdout_mask_is_excluded_from_seed(tmp_path):
    _write_cam(tmp_path, "a.png")
    _write_cam(tmp_path, "b.png")
    images = [
        {"name": "a.png", "position": [1, 0, 0], "target": [0, 0, 0], "up": [0, 1, 0]},
        {"name": "b.png", "position": [0, 0, 1], "target": [0, 0, 0], "up": [0, 1, 0]},
    ]
    hull = build_hull_points(
        tmp_path / "images", tmp_path / "masks", images,
        width=60, height=40, fov_deg=50, per_cam=10, exclude="b.png",
    )
    assert hull["cameras_used"] == 1
    assert len(hull["xyz"]) == 30

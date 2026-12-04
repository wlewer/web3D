import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.package_3dgs_sequence import filter_ply_by_opacity, package_sequence


def test_keyframe_sequence_manifest_and_names(tmp_path):
    frames = []
    for moment in (0, 3, 6, 9):
        source = tmp_path / f"m{moment:02d}.ply"
        source.write_bytes(b"ply\n")
        frames.append((moment, source))
    out = tmp_path / "seq"
    manifest = package_sequence(out, frames, fps=10, action="BrainStem-S06")
    assert manifest["schema"] == "web3d-3dgs-sequence/v1"
    assert manifest["frame_count"] == 4
    assert manifest["duration_sec"] == 0.9
    assert [entry["file"] for entry in manifest["frames"]] == [
        "time_00000.ply", "time_00001.ply", "time_00002.ply", "time_00003.ply"
    ]
    assert [entry["time_sec"] for entry in manifest["frames"]] == [0.0, 0.3, 0.6, 0.9]
    saved = json.loads((out / "sequence.json").read_text(encoding="utf-8"))
    assert saved["frames"][2]["moment"] == 6
    assert (out / "time_00003.ply").is_file()


def test_duplicate_or_missing_frames_are_rejected(tmp_path):
    source = tmp_path / "m00.ply"
    source.write_bytes(b"ply\n")
    with pytest.raises(ValueError):
        package_sequence(tmp_path / "seq", [(0, source), (0, source)], fps=10)
    with pytest.raises(FileNotFoundError):
        package_sequence(tmp_path / "seq", [(0, tmp_path / "missing.ply")], fps=10)


def _write_binary_ply(path, rows):
    header = (
        "ply\nformat binary_little_endian 1.0\n"
        f"element vertex {len(rows)}\n"
        "property float x\nproperty float y\nproperty float z\nproperty float opacity\n"
        "end_header\n"
    ).encode("ascii")
    path.write_bytes(header)
    with open(path, "ab") as handle:
        handle.write(np.asarray(rows, dtype="<f4").tobytes())


def test_opacity_filter_rewrites_vertex_count(tmp_path):
    source = tmp_path / "in.ply"
    destination = tmp_path / "out.ply"
    _write_binary_ply(source, [[0, 0, 0, 0.9], [1, 1, 1, 0.01], [2, 2, 2, 0.5]])
    original, kept = filter_ply_by_opacity(source, destination, 0.1)
    assert (original, kept) == (3, 2)
    header = destination.read_bytes().split(b"end_header\n", 1)[0].decode("ascii")
    assert "element vertex 2" in header

def test_fixed_points_writes_delivery_manifest(tmp_path):
    source = tmp_path / "m00.ply"
    _write_binary_ply(source, [[0, 0, 0, 0.9], [1, 1, 1, 0.5], [2, 2, 2, 0.01]])
    out = tmp_path / "seq"
    manifest = package_sequence(out, [(0, source)], fps=10, fixed_points=2)
    assert manifest["fixed_points"] == 2
    assert manifest["frames"][0]["vertices"] == 2
    delivery = json.loads((out / "delivery.json").read_text(encoding="utf-8"))
    assert delivery["points"] == 2
    assert delivery["frames"] == 1


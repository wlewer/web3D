import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.check_frame_swap_sequence import check_sequence

PROPS = [
    "x", "y", "z", "opacity", "f_dc_0", "f_dc_1", "f_dc_2",
    "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3",
]


def _write_ply(path, rows, props=PROPS):
    header = "ply\nformat binary_little_endian 1.0\n"
    header += f"element vertex {len(rows)}\n"
    header += "".join(f"property float {name}\n" for name in props)
    header += "end_header\n"
    path.write_bytes(header.encode("ascii"))
    with open(path, "ab") as handle:
        handle.write(np.asarray(rows, dtype="<f4").tobytes())


def _sequence(tmp_path, count=3):
    rows = [[0, 0, 0, 0.5] + [0] * (len(PROPS) - 4)]
    frames = []
    for index in range(count):
        name = f"time_{index:05d}.ply"
        _write_ply(tmp_path / name, rows)
        frames.append({"file": name, "time_sec": round(index / 10, 3)})
    (tmp_path / "sequence.json").write_text(json.dumps({"frames": frames}), encoding="utf-8")


def test_valid_frame_swap_sequence_has_no_problems(tmp_path):
    _sequence(tmp_path)
    report = check_sequence(tmp_path, deep=True)
    assert report["problems"] == []
    assert report["frames"] == 3
    assert report["sh_columns"] == [3]


def test_missing_property_and_nan_are_rejected(tmp_path):
    _sequence(tmp_path)
    bad = tmp_path / "time_00001.ply"
    _write_ply(bad, [[0, 0, 0, float("nan")] + [0] * (len(PROPS) - 4)])
    report = check_sequence(tmp_path, deep=True)
    assert any("NaN/Inf" in problem for problem in report["problems"])

    _write_ply(bad, [[0, 0, 0, 0.5] + [0] * (len(PROPS) - 4)], props=PROPS[:-1])
    report = check_sequence(tmp_path, deep=False)
    assert any("missing properties" in problem for problem in report["problems"])

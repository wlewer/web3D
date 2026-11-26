"""已知位姿 → COLMAP bin 的字节级校验（防 openSplat 读不出/位姿镜像错）。"""
import math
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "vendors" / "openSplat"))

try:
    from known_poses import write_colmap_project, world_to_camera_matrix, _quat_from_matrix  # noqa: E402
except ModuleNotFoundError:  # 引擎仓未升级到含 known_poses 的版本：跳过而不是收集期 ERROR
    import pytest
    pytest.skip("vendors/openSplat 缺少 known_poses（引擎未升级）", allow_module_level=True)


def _quat_to_rot(q):
    w, x, y, z = q
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ]


def test_write_project_roundtrip(tmp_path):
    images = [
        {"name": "cam_00.png", "position": [0, 0, 5], "target": [0, 1, 0]},
        {"name": "cam_01.png", "position": [5, 0, 0], "target": [0, 1, 0]},
    ]
    sparse = Path(write_colmap_project(tmp_path, images, points=[(0, 1, 0, 200, 100, 50)], width=1920, height=1080, fov_deg=50))
    cams = (sparse / "cameras.bin").read_bytes()
    n_cam = struct.unpack_from("<Q", cams, 0)[0]
    assert n_cam == 1
    img = (sparse / "images.bin").read_bytes()
    assert struct.unpack_from("<Q", img, 0)[0] == 2
    pts = (sparse / "points3D.bin").read_bytes()
    assert struct.unpack_from("<Q", pts, 0)[0] == 1

    off = 8
    for i in range(2):
        image_id = struct.unpack_from("<I", img, off)[0]; off += 4
        q = struct.unpack_from("<4d", img, off); off += 32
        t = struct.unpack_from("<3d", img, off); off += 24
        assert abs(math.sqrt(sum(v * v for v in q)) - 1.0) < 1e-9
        R = _quat_to_rot(q)
        # COLMAP: x_cam = R X + t → 相机中心 C = -R^T t
        center = [-sum(R[c][r] * t[c] for c in range(3)) for r in range(3)]
        exp = images[i]["position"]
        assert max(abs(a - b) for a, b in zip(center, exp)) < 1e-6
        cam_id = struct.unpack_from("<I", img, off)[0]; off += 4
        assert cam_id == 1
        while img[off] != 0:
            off += 1
        off += 1
        n2d = struct.unpack_from("<Q", img, off)[0]; off += 8
        assert n2d == 0


def test_lookat_opencv_convention():
    R, t = world_to_camera_matrix([0, 0, 5], [0, 0, 0])
    # 相机看向 -Z(世界)，OpenCV 下目标的 z 分量应为正深度
    p_cam = [sum(R[r][c] * 0 for c in range(3)) + t[r] for r in range(3)]
    assert p_cam[2] > 0
    q = _quat_from_matrix(R)
    assert abs(math.sqrt(sum(v * v for v in q)) - 1.0) < 1e-9

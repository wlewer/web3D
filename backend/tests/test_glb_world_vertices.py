"""GLB 种子点必须应用节点变换，否则多视角训练包与相机不在同一坐标系。"""
import importlib.util
import json
import struct
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "glb_to_training_pack.py"
spec = importlib.util.spec_from_file_location("glb_to_training_pack", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def _glb(node: dict, verts: list) -> bytes:
    blob = b"".join(struct.pack("<3f", *v) for v in verts)
    gltf = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [dict(node, mesh=0)],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(verts), "type": "VEC3"}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(blob)}],
        "buffers": [{"byteLength": len(blob)}],
    }
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    body = struct.pack("<II", len(js), 0x4E4F534A) + js
    body += struct.pack("<II", len(blob), 0x004E4942) + blob
    return struct.pack("<III", 0x46546C67, 2, 12 + len(body)) + body


def test_world_vertices_applies_node_rotation_and_translation(tmp_path):
    g = tmp_path / "t.glb"
    # 绕 X 轴 -90°: (x, y, z) -> (x, z, -y)；再平移 +10 x
    g.write_bytes(_glb(
        {"rotation": [-0.7071067811865476, 0.0, 0.0, 0.7071067811865476], "translation": [10.0, 0.0, 0.0]},
        [(1.0, 2.0, 3.0), (0.0, 0.0, 0.0), (0.0, 1.0, 0.0)],
    ))
    got = mod.world_vertices(str(g))
    want = [(11.0, 3.0, -2.0), (10.0, 0.0, 0.0), (10.0, 0.0, -1.0)]
    assert len(got) == 3
    for a, b in zip(got, want):
        assert all(abs(x - y) < 1e-5 for x, y in zip(a, b)), (got, want)


def test_world_vertices_identity_node_keeps_local_coords(tmp_path):
    g = tmp_path / "t.glb"
    verts = [(1.0, 2.0, 3.0), (-1.0, 0.5, 0.0), (0.0, 0.0, 4.0)]
    g.write_bytes(_glb({}, verts))
    got = mod.world_vertices(str(g))
    for a, b in zip(got, verts):
        assert all(abs(x - y) < 1e-6 for x, y in zip(a, b))


_BUILDER = Path(__file__).resolve().parents[2] / "scripts" / "build_static_pack_from_capture.py"
_bspec = importlib.util.spec_from_file_location("build_static_pack_from_capture", _BUILDER)
builder = importlib.util.module_from_spec(_bspec)
_bspec.loader.exec_module(builder)

_CAM = [{"position": [0.0, 0.0, 5.0], "target": [0.0, 0.0, 0.0], "up": [0.0, 1.0, 0.0]}]


def test_view_coverage_centered_seeds_are_inside():
    cov = builder.view_coverage(
        [[0.0, 0.0, 0.0], [0.2, 0.1, 0.0], [-0.2, -0.1, 0.0]], _CAM, 200, 200, 60.0)
    assert cov["seed_in_view_mean"] == 1.0
    assert cov["seed_in_view_min"] == 1.0
    assert cov["views_below_half"] == 0


def test_view_coverage_flags_off_axis_seeds():
    cov = builder.view_coverage([[100.0, 100.0, 0.0]], _CAM, 200, 200, 60.0)
    assert cov["seed_in_view_mean"] == 0.0
    assert cov["views_below_half"] == 1

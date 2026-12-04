"""P4 structural gate for GLB/KHR_gaussian_splatting exports."""
import json
import struct

from app.services.gltf_export import validate_glb


def _glb(tmp_path, document, magic=b"glTF"):
    payload = json.dumps(document).encode("utf-8")
    payload += b" " * ((4 - len(payload) % 4) % 4)
    total = 12 + 8 + len(payload)
    raw = magic + struct.pack("<II", 2, total)
    raw += struct.pack("<II", len(payload), 0x4E4F534A) + payload
    path = tmp_path / "model.glb"
    path.write_bytes(raw)
    return path


def test_structural_validator_accepts_gaussian_glb(tmp_path):
    path = _glb(tmp_path, {
        "asset": {"version": "2.0"},
        "extensionsUsed": ["KHR_gaussian_splatting"],
        "meshes": [{"primitives": [{
            "attributes": {},
            "extensions": {"KHR_gaussian_splatting": {"kernel": "ellipse"}},
        }]}],
    })
    result = validate_glb(path)
    assert result["ok"] is True
    assert result["has_gaussian_primitive"] is True
    assert result["validator"] == "structural-v1"


def test_structural_validator_rejects_plain_glb(tmp_path):
    path = _glb(tmp_path, {
        "asset": {"version": "2.0"},
        "meshes": [{"primitives": [{"attributes": {}}]}],
    })
    assert validate_glb(path)["ok"] is False


def test_structural_validator_rejects_bad_magic(tmp_path):
    path = _glb(tmp_path, {"asset": {"version": "2.0"}}, magic=b"NOPE")
    assert validate_glb(path)["ok"] is False

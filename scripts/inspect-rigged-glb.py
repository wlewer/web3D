"""Inspect a rigged GLB for stage use (pure Python, no dependencies).

Usage: python scripts/inspect-rigged-glb.py <model.glb>
Exit 0 only if the file has >=1 skin and >=1 animation.
Prints clip names and approximate durations (max of sampler input accessors).
"""
import json
import struct
import sys


def read_glb(path):
    with open(path, "rb") as f:
        data = f.read()
    magic, _ver, _length = struct.unpack("<III", data[:12])
    if magic != 0x46546C67:
        raise SystemExit("not a GLB file")
    off = 12
    json_chunk = None
    while off + 8 <= len(data):
        clen, ctype = struct.unpack("<II", data[off:off + 8])
        body = data[off + 8:off + 8 + clen]
        if ctype == 0x4E4F534A:  # JSON
            json_chunk = body
        off += 8 + clen
    if json_chunk is None:
        raise SystemExit("GLB has no JSON chunk")
    return json.loads(json_chunk.decode("utf-8"))


def main():
    if len(sys.argv) < 2:
        raise SystemExit("usage: python scripts/inspect-rigged-glb.py <model.glb>")
    doc = read_glb(sys.argv[1])
    anims = doc.get("animations", [])
    skins = doc.get("skins", [])
    meshes = doc.get("meshes", [])
    accessors = doc.get("accessors", [])
    print(f"meshes={len(meshes)} skins={len(skins)} animations={len(anims)}")
    for i, a in enumerate(anims):
        name = a.get("name") or f"clip_{i}"
        dur = 0.0
        for s in a.get("samplers", []):
            acc = accessors[s.get("input", -1)] if isinstance(s.get("input"), int) else None
            if acc and isinstance(acc.get("max"), list) and acc["max"]:
                try:
                    dur = max(dur, float(acc["max"][0]))
                except (TypeError, ValueError):
                    pass
        print(f"CLIP\t{i}\t{name}\t{dur:.3f}s")
    if not skins:
        print("FAIL: no skin (not a rigged character)")
        return 1
    if not anims:
        print("FAIL: no animation clip")
        return 1
    print("OK: rigged GLB can be used as a stage actor")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

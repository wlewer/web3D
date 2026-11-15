#!/usr/bin/env python3
"""生成小体积真实网格样本：cube.obj / cube.stl / demo.glb（带顶点色），用于离线演示多格式渲染。"""
import struct, json, os

OUT = r"d:\HBuilderProjects\web3D\mobile-apps/capacitor-app\www\models"
os.makedirs(OUT, exist_ok=True)

# 立方体 8 顶点
V = [
    (-1, -1, -1), (1, -1, -1), (1, 1, -1), (-1, 1, -1),
    (-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1),
]
# 12 三角形（36 索引）
IDX = [
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1,
    2, 3, 7, 2, 7, 6,
    1, 5, 6, 1, 6, 2,
    0, 3, 7, 0, 7, 4,
]
# 每顶点 RGBA 颜色（彩虹）
COL = [
    (231, 76, 153, 255), (168, 85, 247, 255), (59, 130, 246, 255), (16, 185, 129, 255),
    (249, 115, 22, 255), (234, 179, 8, 255), (236, 72, 153, 255), (34, 211, 238, 255),
]

# ── OBJ ──
with open(os.path.join(OUT, "cube.obj"), "w", encoding="utf-8") as f:
    f.write("# Generated cube (8 vertices, 12 triangles)\n")
    for (x, y, z) in V:
        f.write(f"v {x} {y} {z}\n")
    f.write("f")
    for i in range(0, len(IDX), 3):
        f.write(f" {IDX[i]+1} {IDX[i+1]+1} {IDX[i+2]+1}")
    f.write("\n")

# ── STL (binary) ──
def tri_normal(a, b, c):
    import math
    u = (b[0]-a[0], b[1]-a[1], b[2]-a[2])
    w = (c[0]-a[0], c[1]-a[1], c[2]-a[2])
    n = (u[1]*w[2]-u[2]*w[1], u[2]*w[0]-u[0]*w[2], u[0]*w[1]-u[1]*w[0])
    L = math.sqrt(n[0]**2+n[1]**2+n[2]**2) or 1
    return (n[0]/L, n[1]/L, n[2]/L)

with open(os.path.join(OUT, "cube.stl"), "wb") as f:
    f.write(b"\0" * 80)  # header
    f.write(struct.pack("<I", 12))  # triangle count
    for i in range(0, len(IDX), 3):
        a, b, c = V[IDX[i]], V[IDX[i+1]], V[IDX[i+2]]
        n = tri_normal(a, b, c)
        f.write(struct.pack("<3f", *n))
        for p in (a, b, c):
            f.write(struct.pack("<3f", *p))
        f.write(struct.pack("<H", 0))  # attribute byte count

# ── GLB (with COLOR_0) ──
positions = b"".join(struct.pack("<3f", *p) for p in V)          # 96 bytes
colors = b"".join(struct.pack("<4B", *c) for c in COL)           # 32 bytes
indices = b"".join(struct.pack("<I", i) for i in IDX)            # 144 bytes
bin_blob = positions + colors + indices                          # 272 bytes
assert len(bin_blob) == 272

mins = [min(p[i] for p in V) for i in range(3)]
maxs = [max(p[i] for p in V) for i in range(3)]

gltf = {
    "asset": {"version": "2.0", "generator": "web3d-capacitor-probe"},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"mesh": 0, "name": "Cube"}],
    "meshes": [{"name": "CubeMesh", "primitives": [
        {"attributes": {"POSITION": 0, "COLOR_0": 1}, "indices": 2, "material": 0}
    ]}],
    "materials": [{"name": "VertexColor", "pbrMetallicRoughness": {
        "baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0.1, "roughnessFactor": 0.7}}],
    "buffers": [{"byteLength": len(bin_blob)}],
    "bufferViews": [
        {"buffer": 0, "byteOffset": 0, "byteLength": 96, "target": 34962},
        {"buffer": 0, "byteOffset": 96, "byteLength": 32, "target": 34962},
        {"buffer": 0, "byteOffset": 128, "byteLength": 144, "target": 34963},
    ],
    "accessors": [
        {"bufferView": 0, "componentType": 5126, "count": 8, "type": "VEC3",
         "min": mins, "max": maxs},
        {"bufferView": 1, "componentType": 5121, "count": 8, "type": "VEC4", "normalized": True},
        {"bufferView": 2, "componentType": 5125, "count": 36, "type": "SCALAR"},
    ],
}
json_blob = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
# 4-byte align json
while len(json_blob) % 4 != 0:
    json_blob += b" "
while len(bin_blob) % 4 != 0:
    bin_blob += b"\0"

with open(os.path.join(OUT, "demo.glb"), "wb") as f:
    f.write(b"glTF\x02\x00\x00\x00")                      # magic + version
    total = 12 + 8 + len(json_blob) + 8 + len(bin_blob)
    f.write(struct.pack("<I", total))                    # total length
    f.write(struct.pack("<I", len(json_blob)))
    f.write(b"JSON")
    f.write(json_blob)
    f.write(struct.pack("<I", len(bin_blob)))
    f.write(b"BIN\x00")
    f.write(bin_blob)

print("samples generated:")
for name in ("cube.obj", "cube.stl", "demo.glb"):
    p = os.path.join(OUT, name)
    print(f"  {name}: {os.path.getsize(p)} bytes")
# 结构回读校验
with open(os.path.join(OUT, "demo.glb"), "rb") as f:
    head = f.read(12)
    assert head[:4] == b"glTF" and struct.unpack("<I", head[4:8])[0] == 2, "GLB header bad"
    jlen = struct.unpack("<I", f.read(4))[0]
    f.read(4)
    blob = f.read(jlen)
    parsed = json.loads(blob)
    assert parsed["accessors"][0]["count"] == 8
    print("GLB structure OK, accessors:", len(parsed["accessors"]))

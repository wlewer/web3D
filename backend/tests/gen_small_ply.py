"""生成 2 万点的合成 3DGS PLY，用于验证 LOD 官方转换链路（不依赖任何真实模型）。"""
import struct, numpy as np, os

N = 20000
rng = np.random.default_rng(42)

xyz = rng.normal(0, 1.0, (N, 3)).astype(np.float32)
nrm = rng.normal(0, 0.1, (N, 3)).astype(np.float32)
f_dc = rng.normal(0, 0.3, (N, 3)).astype(np.float32)
f_rest = rng.normal(0, 0.05, (N, 45)).astype(np.float32)
opacity = rng.normal(0, 1.0, (N, 1)).astype(np.float32)
scale = rng.normal(-2, 0.5, (N, 3)).astype(np.float32)
rot = rng.normal(0, 0.2, (N, 4)).astype(np.float32)
rot = rot / np.linalg.norm(rot, axis=1, keepdims=True)

props = [
    ("x", xyz[:, 0]), ("y", xyz[:, 1]), ("z", xyz[:, 2]),
    ("nx", nrm[:, 0]), ("ny", nrm[:, 1]), ("nz", nrm[:, 2]),
    ("f_dc_0", f_dc[:, 0]), ("f_dc_1", f_dc[:, 1]), ("f_dc_2", f_dc[:, 2]),
]
for i in range(45):
    props.append((f"f_rest_{i}", f_rest[:, i]))
props += [("opacity", opacity[:, 0])]
for i in range(3):
    props.append((f"scale_{i}", scale[:, i]))
for i in range(4):
    props.append((f"rot_{i}", rot[:, i]))

out = "D:/HBuilderProjects/web3D/models/_verify_small.ply"
with open(out, "wb") as f:
    f.write(b"ply\nformat binary_little_endian 1.0\n")
    f.write(f"element vertex {N}\n".encode())
    for name, _ in props:
        f.write(f"property float {name}\n".encode())
    f.write(b"end_header\n")
    for i in range(N):
        for _, arr in props:
            f.write(struct.pack("<f", float(arr[i])))
print("written", out, "points=", N)

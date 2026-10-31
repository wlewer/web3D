# -*- coding: utf-8 -*-
"""大场景 PLY 高斯密度诊断：单颗直径 vs 点间距 vs 场景尺度，量化马赛克根因"""
import numpy as np, sys, time

PLY = r"d:\HBuilderProjects\web3D\models\4aa7e495_output.ply"

with open(PLY, "rb") as f:
    header = b""
    while not header.endswith(b"end_header\n"):
        header += f.readline(1)
    lines = header.decode("ascii", "ignore").splitlines()
    n = int([l for l in lines if l.startswith("element vertex")][0].split()[-1])
    props = [l.split()[-1] for l in lines if l.startswith("property")]
    stride = len(props) * 4
    data_start = len(header)
print(f"points={n:,}  props={len(props)}  stride={stride}B  data={data_start}")

IDX = {p: i for i, p in enumerate(props)}
dt = np.dtype([(p, "<f4") for p in props])

t0 = time.time()
a = np.fromfile(PLY, dtype=dt, count=n, offset=data_start)
print(f"loaded in {time.time()-t0:.1f}s")

pos = np.stack([a["x"], a["y"], a["z"]], axis=1).astype(np.float64)
scales = np.stack([a["scale_0"], a["scale_1"], a["scale_2"]], axis=1)  # log
op = a["opacity"]

# 有效高斯（opacity 经 sigmoid > 0.5，剔除透明噪声）
opac = 1.0 / (1.0 + np.exp(-op))
valid = opac > 0.5
print(f"opacity>0.5 有效高斯: {valid.sum():,} ({valid.mean()*100:.1f}%)")

# 密集盒 [2%,98%] 分位（与 getDenseBBox 同口径）
lo = np.percentile(pos, 2, axis=0)
hi = np.percentile(pos, 98, axis=0)
diag = np.linalg.norm(hi - lo)
print(f"密集盒对角线 diag = {diag:.2f}  (min={lo.round(2)} max={hi.round(2)})")

# 单颗高斯直径：sigma = exp(scale)，可见直径 ≈ 2*3*sigma 取 sigma_max? 用 3 个轴平均
sig = np.exp(scales[valid])
d_eff = 2.0 * sig.max(axis=1)          # 保守：最大轴 sigma 的 2 倍
d_vis = 6.0 * sig.mean(axis=1)         # 可见范围 ~6 sigma（均值轴）
for name, d in [("2*sigma_max", d_eff), ("6*sigma_mean", d_vis)]:
    print(f"高斯直径({name}): 中位={np.median(d):.4f}  p90={np.percentile(d,90):.4f}  p99={np.percentile(d,99):.4f}")

# 点间距：密集盒 256³ 体素占用
V = np.prod(hi - lo)
gv = ((pos[valid] - lo) / (hi - lo) * 255).astype(np.int32)
gv = np.clip(gv, 0, 255)
key = (gv[:, 0] * 256 + gv[:, 1]) * 256 + gv[:, 2]
occ = len(np.unique(key))
spacing = (V / occ) ** (1 / 3)
print(f"256³ 体素占用: {occ:,} 格 → 平均点距 spacing = {spacing:.4f}")

# 我们的渲染点径定标
base = diag * 0.0058
cell = diag / 230
print(f"\n── 渲染侧尺度 ──")
print(f"baseSize = diag*0.0058 = {base:.4f}   (cell=diag/230={cell:.4f}, baseSize/cell={base/cell:.3f})")
print(f"hold 点径 ×3.0 = {base*3:.4f}")
r = np.median(d_vis) / spacing
print(f"\n── 模型本身密度 ──")
print(f"可见直径中位 / 平均点距 = {r:.2f}  (>1 高斯互相重叠=连续; <1 有缝)")
print(f"193万高斯摊在 {V:.0f} 立方单位 → 面密度参考: 每高斯负责 {V/valid.sum():.1f} 立方单位")

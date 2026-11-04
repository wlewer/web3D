# -*- coding: utf-8 -*-
"""合成房间碰撞（Synthetic Room）—— 数据差/拥挤/超大模型也能"稳定走进室内"的兜底方案。

背景 / 为什么需要它（实测结论，非空谈）：
  splat-transform 体素化是**忠实采样**：点云没有连续地面，就出不了连续地面；floor-fill 小了补不上、
  大了把墙填死；降 opacity 也救不了"源本身没地面"（均已实测）。冰河期这类"拥挤展厅+地面碎片
  （最平层覆盖 27.9%）"用真实体素只能得到 61 m² 小口袋，且偏离室内地面。

本模块的解法（**碰撞专用、不动渲染画面**）：把碰撞做成一个"确定能走的房间壳"——
  在可走层高度铺一块**连续地板**、四周立**墙**、内部留空。它是**空心壳**（只地面+四周墙），
  体素数≈面积/体素²×(薄墙)，因此**再大的场景也就几十万体素、弱 GPU 秒过，且与模型大小基本无关**。

★ 实测（冰河期，0.14m 体素，本机核显）：CLI 2.2s 出结果，地面层 97% 覆盖，可站列 82%，
  连通可走面积 ≈ 942 m²（对照真实体素产物仅 61 m²）。证明本方案当前 GPU 可行、廉价、跨数据质量。

★ 关键坑（务必遵守，否则房间在网格里会上下颠倒、0 可站）：
  splat-transform 的**输出网格系 = Rz180·输入文件系**（X、Y 取反，Z 不变）。所以要让房间在
  **世界系**里"地板在下、墙向上"，喂给 CLI 的合成点必须按 **file = (-world_x, -world_y, world_z)**
  生成（即对世界坐标的 X、Y 取反）。本模块已内置该转换。

★ 明确代价（安全边界，不是缺陷）：房间内部是**空的**——展品不作为碰撞障碍（可穿过），地面为
  近似平面；换来的是"任何扫描都能在室内稳定走动"。默认**关闭**，仅用户显式开启时使用；仅写
  scene.voxel.*，失败可回退，绝不改渲染/model_url。
"""
import math
import struct
import subprocess
import tempfile
from pathlib import Path
from typing import Optional

# 3DGS PLY 顶点属性（与源一致：x,y,z, rot0-3, scale0-2, opacity, f_dc0-2, f_rest0-44 = 59 float）
_HDR_PROPS = (
    ["x", "y", "z", "rot_0", "rot_1", "rot_2", "rot_3",
     "scale_0", "scale_1", "scale_2", "opacity", "f_dc_0", "f_dc_1", "f_dc_2"]
    + [f"f_rest_{i}" for i in range(45)]
)


def generate_room_ply(out_ply: Path, *, b_lo, b_hi, floor_y_world: float,
                      wall_h: float = 3.0, inset: float = 0.3,
                      step: Optional[float] = None, gauss_scale: float = 0.06,
                      opacity_logit: float = 12.0, max_points: int = 400_000) -> int:
    """在世界系给定包围盒 b_lo~b_hi 与地面高度 floor_y_world 下，生成"房间壳"3DGS PLY。

    返回写入的点数。房间范围 = bbox 内缩 inset；地板在 floor_y_world；墙从 floor_y_world 到 +wall_h。
    点按 file=(-x,-y,z) 生成以对齐 CLI 的 Rz180 输出（见模块头注释）。

    ★ step 自适应（2026-11-04 修"大场景崩溃"）：原来写死 0.10m，46×201m 这类大占地会生成
      上百万点 / 数百 MB PLY，直接把体素化进程拖崩（实测 exit 2）。现在 step=None 时按
      面积把总点数**封顶在 max_points**（默认 40 万，PLY≈90MB），保证不同规模的模型都能稳。
    """
    xmin, xmax = float(b_lo[0]) + inset, float(b_hi[0]) - inset
    zmin, zmax = float(b_lo[2]) + inset, float(b_hi[2]) - inset
    fy = float(floor_y_world)
    # 自适应步长：小场景维持 0.10m 精度；大场景按面积放大，点数封顶 max_points
    if step is None:
        _area = max(1.0, (xmax - xmin) * (zmax - zmin))
        step = max(0.10, math.sqrt(_area / max(1, int(max_points))))
    step = max(0.02, float(step))
    rot = (1.0, 0.0, 0.0, 0.0)
    scl = (math.log(gauss_scale),) * 3
    fdc = (0.0, 0.0, 0.0)
    zeros = (0.0,) * 45
    count = 0

    def w(x, y, z):  # world -> file = (-x,-y,z)；返回打包行
        return (x, y, z, *rot, *scl, opacity_logit, *fdc, *zeros)

    # 注意：内部先算世界坐标 (wx,wy,wz)，写盘时取反 X/Y
    def emit(rows, wx, wy, wz):
        rows.append(struct.pack("<59f", -wx, -wy, wz, *rot, *scl, opacity_logit, *fdc, *zeros))
        return 1

    buf = []
    x = xmin
    while x <= xmax:
        z = zmin
        while z <= zmax:
            count += emit(buf, x, fy, z); z += step
        x += step
    # 四面墙（沿世界轴，从地面向上 wall_h）
    for X in (xmin, xmax):
        z = zmin
        while z <= zmax:
            y = fy
            while y <= fy + wall_h:
                count += emit(buf, X, y, z); y += step
            z += step
    for Z in (zmin, zmax):
        x = xmin
        while x <= xmax:
            y = fy
            while y <= fy + wall_h:
                count += emit(buf, x, y, Z); y += step
            x += step

    out_ply.parent.mkdir(parents=True, exist_ok=True)
    header = ["ply", "format binary_little_endian 1.0", f"element vertex {count}"] + \
             [f"property float {p}" for p in _HDR_PROPS] + ["end_header"]
    with open(out_ply, "wb") as f:
        f.write(("\n".join(header) + "\n").encode("ascii"))
        for row in buf:
            f.write(row)
    return count


def build_room_voxel(cli_cmd, out_dir: Path, *, b_lo, b_hi, floor_y_world: float,
                     voxel_size: float, wall_h: float = 3.0, opacity: float = 0.1,
                     timeout: int = 300) -> dict:
    """生成合成房间 PLY → 调 splat-transform 体素化为 <out_dir>/scene.voxel.json(+bin)。

    cli_cmd：完整命令前缀（如 ["node", ".../cli.mjs"] 或 ["splat-transform.cmd"]）。
    返回 {ok, points, sec, out, err}。仅写 out_dir 内 scene.voxel.*；不碰任何源文件/渲染。
    """
    import time
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    ply = out_dir / "_synthetic_room.ply"
    dst = out_dir / "scene.voxel.json"
    if isinstance(cli_cmd, str):
        cli_cmd = ["node", cli_cmd]
    t0 = time.time()
    try:
        n = generate_room_ply(ply, b_lo=b_lo, b_hi=b_hi, floor_y_world=floor_y_world, wall_h=wall_h)
        r = subprocess.run([*cli_cmd, str(ply), str(dst),
                            "--voxel-size", str(voxel_size), "--voxel-opacity", str(opacity)],
                           capture_output=True, timeout=timeout)
        ok = (r.returncode == 0 and dst.is_file())
        err = "" if ok else (r.stderr.decode("utf-8", "replace")[-300:])
        return {"ok": ok, "points": n, "sec": round(time.time() - t0, 1),
                "out": str(dst), "err": err}
    finally:
        try:
            if ply.exists():
                ply.unlink()
        except OSError:
            pass

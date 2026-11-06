"""合成地面高度估计的**坐标系**契约（《千年处州入画来》画展真机教训）。

旧实现把文件系 y 直接当世界 y（按 `世界 y = −文件 y` 取反），那是 2026-10-31
世界系烘焙之前的镜像假设。真机后果不是报错而是**铺错高度的地板却全绿**：
地面估到 1.905m，而画面地面在 0.37m ⇒ 机位反在合成地板下方 0.56m，切行走人悬空，
`walk_verdict` 因为只看"连不连续/能不能走"而完全看不见这件事。
本文件把"地面必须在世界系里估、且必须落在机位下方一个合理站高"钉成可执行契约。
"""
import math

import numpy as np

from app.services.collision_convert import (
    _rot_mat,
    _to_world,
    detect_up_axis,
    pick_floor_world_y,
    upright_euler_for,
)


def _scene(floor_world_y=0.4, wall_y=1.9, n_floor=4000, n_wall=1200, cam_y=1.68):
    """世界系合成场景：一片连续地面（最密）+ 一道齐眼高的墙面带（次密）+ 机位。"""
    gx, gz = np.meshgrid(np.linspace(-10, 10, 50), np.linspace(-10, 10, 50))
    floor = np.column_stack([gx.ravel()[:n_floor],
                             np.full(min(n_floor, gx.size), floor_world_y),
                             gz.ravel()[:n_floor]])
    wall = np.column_stack([np.linspace(-10, 10, n_wall),
                            np.linspace(wall_y - 0.3, wall_y + 0.3, n_wall),
                            np.full(n_wall, 8.0)])
    pts = np.vstack([floor, wall])
    return pts, cam_y


def test_floor_is_picked_in_world_frame_not_wall_band():
    """世界系入参 ⇒ 候选带（≥峰值 50%）里取不高于机位+0.5 的最高一层 = 地面，不是墙面。"""
    pts, cam_y = _scene()
    x, y, z = pts[:, 0], pts[:, 1], pts[:, 2]
    xlo, xhi = np.percentile(x, [2, 98])
    zlo, zhi = np.percentile(z, [2, 98])
    got = pick_floor_world_y(y, float(xlo), float(xhi), float(zlo), float(zhi), x, z, cam_y)
    assert abs(got - 0.4) < 0.15, f"地面应估到 0.4m 附近，实得 {got}"


def test_zup_source_needs_the_transform_before_picking():
    """Z-up 源：先在文件系估（旧路径）必然错；搬进世界系（新路径）才回到真地面。"""
    floor_file_z, wall_file_z = 0.4, 1.9
    gx, gy = np.meshgrid(np.linspace(-25, 25, 60), np.linspace(-25, 25, 60))
    rng = np.random.default_rng(5)
    floor = np.column_stack([gx.ravel(), gy.ravel(),
                             np.full(gx.size, floor_file_z) + rng.normal(0, 0.02, gx.size)])
    exhibits = np.column_stack([rng.uniform(-20, 20, 1500), rng.uniform(-20, 20, 1500),
                                rng.uniform(0.4, 1.6, 1500)])
    wall = np.column_stack([np.linspace(-25, 25, 600), np.full(600, 20.0),
                            np.linspace(wall_file_z - 0.3, wall_file_z + 0.3, 600)])
    file_pts = np.vstack([floor, exhibits, wall])
    assert detect_up_axis([tuple(p) for p in file_pts])["best"] == 2   # 源是 Z-up

    tf = {"mat": _rot_mat(upright_euler_for(2, [0.0, 0.0, 0.0])), "pos": [0.0, 0.0, 0.0], "scale": 1.0}
    world = np.asarray(_to_world([tuple(p) for p in file_pts], tf), dtype=float)
    truth = float(_to_world([(0.0, 0.0, floor_file_z)], tf)[0][1])

    X, Y, Z = world[:, 0], world[:, 1], world[:, 2]
    xlo, xhi = np.percentile(X, [2, 98])
    zlo, zhi = np.percentile(Z, [2, 98])
    fixed = pick_floor_world_y(Y, float(xlo), float(xhi), float(zlo), float(zhi), X, Z,
                               float(_to_world([(0.0, 0.0, 1.68)], tf)[0][1]))
    assert abs(fixed - truth) < 0.15, f"世界系应估到 {round(truth, 2)}，实得 {fixed}"

    # 反证（旧口径）：把**文件系**的 y/z 当世界系喂进来。Z-up 源的文件 y 是一根水平轴，
    # 分布被摊平 ⇒ "最高且不高于机位+0.5 的密集层"落在场景中部，估出来的根本不是地面。
    fX, fY, fZ = file_pts[:, 0], file_pts[:, 1], file_pts[:, 2]
    old = pick_floor_world_y(fY, float(np.percentile(fX, 2)), float(np.percentile(fX, 98)),
                             float(np.percentile(fZ, 2)), float(np.percentile(fZ, 98)),
                             fX, fZ, truth + 1.3)
    assert abs(old - truth) > 0.5, f"旧口径（文件系当世界系）竟也对了？差={round(old - truth, 2)}"


def test_standing_height_below_camera_is_the_experience_gate():
    """站高（机位y − 地面y）必须为正且在 [0.2, 2.2]：负数=人在地板下方，大数=悬空。"""
    pts, cam_y = _scene(floor_world_y=1.905, wall_y=0.4)     # 反例：地面铺到齐眼高
    x, y, z = pts[:, 0], pts[:, 1], pts[:, 2]
    xlo, xhi = np.percentile(x, [2, 98])
    zlo, zhi = np.percentile(z, [2, 98])
    bad = pick_floor_world_y(y, float(xlo), float(xhi), float(zlo), float(zhi), x, z, cam_y)
    assert not (0.2 <= cam_y - bad <= 2.2), f"1.905m 的错地面本该被站高闸门拦下（站高={round(cam_y - bad, 3)}）"

    pts2, cam_y2 = _scene()
    x2, y2, z2 = pts2[:, 0], pts2[:, 1], pts2[:, 2]
    ok = pick_floor_world_y(y2, float(np.percentile(x2, 2)), float(np.percentile(x2, 98)),
                            float(np.percentile(z2, 2)), float(np.percentile(z2, 98)), x2, z2, cam_y2)
    assert 0.2 <= cam_y2 - ok <= 2.2
    assert math.isfinite(ok)

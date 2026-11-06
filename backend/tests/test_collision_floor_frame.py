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
    STAND_EYE_MAX,
    STAND_EYE_MIN,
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
    """站高（机位y − 地面y）必须落在闸门区间：为负=人在地板下方，过大=与画面严重不符。"""
    pts, cam_y = _scene(floor_world_y=1.905, wall_y=0.4)     # 反例：地面铺到齐眼高
    x, y, z = pts[:, 0], pts[:, 1], pts[:, 2]
    xlo, xhi = np.percentile(x, [2, 98])
    zlo, zhi = np.percentile(z, [2, 98])
    bad = pick_floor_world_y(y, float(xlo), float(xhi), float(zlo), float(zhi), x, z, cam_y)
    assert not (STAND_EYE_MIN <= cam_y - bad <= STAND_EYE_MAX), \
        f"1.905m 的错地面本该被站高闸门拦下（站高={round(cam_y - bad, 3)}）"

    pts2, cam_y2 = _scene()
    x2, y2, z2 = pts2[:, 0], pts2[:, 1], pts2[:, 2]
    ok = pick_floor_world_y(y2, float(np.percentile(x2, 2)), float(np.percentile(x2, 98)),
                            float(np.percentile(z2, 2)), float(np.percentile(z2, 98)), x2, z2, cam_y2)
    assert STAND_EYE_MIN <= cam_y2 - ok <= STAND_EYE_MAX
    assert math.isfinite(ok)


def test_floor_prefers_wider_plane_over_denser_wall_band():
    """覆盖度判别：墙带"每 0.1m 都密集"但只覆盖一条线；地面点更少却铺满整个 footprint。

    实测来源（丽水摄影 2026-11-06）：地面 y=0.34 覆盖 63%、墙带 1.74~2.44 覆盖仅 22~23%，
    但墙带点数更多 ⇒ 旧规则（取不高于机位+0.5 的最高密集层）选到墙带，站高只剩 0.13m。
    """
    gx, gz = np.meshgrid(np.linspace(-10, 10, 40), np.linspace(-10, 10, 40))
    # 地面：铺满 footprint（1600 格）× 20 层点；y 不平整（5 个 0.1m 箱）⇒ 单箱点数被摊薄，
    #   但每箱仍有 6400 点（与实测丽水"地面峰值 9791 / 墙带 8242~9703"同一量级关系）。
    jitter = (np.arange(gx.size) % 5) * 0.1 - 0.2
    floor = np.column_stack([
        np.tile(gx.ravel(), 20), np.tile(0.4 + jitter, 20), np.tile(gz.ravel(), 20),
    ])
    # 墙带：位于 z≈9 的一条线，2 个箱里各 9000 点（单箱比地面峰值还高）
    wall = np.vstack([
        np.column_stack([np.linspace(-10, 10, 9000), np.full(9000, 1.85), np.full(9000, 9.0)]),
        np.column_stack([np.linspace(-10, 10, 9000), np.full(9000, 1.95), np.full(9000, 9.0)]),
    ])
    pts = np.vstack([floor, wall])
    x, y, z = pts[:, 0], pts[:, 1], pts[:, 2]
    got = pick_floor_world_y(y, -10.0, 10.0, -10.0, 10.0, x, z, 1.68)
    assert abs(got - 0.4) <= 0.3, f"应判为地面(≈0.4)，实得 {got}（说明又选了墙带）"

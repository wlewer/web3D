"""碰撞体参数推导（measure_open_span / capsule_floor / derive_ladder）单测。

这些用例存在的理由：旧实现把 carve/opacity/fill 写死成「丽水莲都 200k 源」单机标定的常数，
既让界面参数全部失效，又对其它尺度的模型给出错误参数（户外大场景地面补不出来）。
本文件把「按模型尺度推导」这条规则钉成可执行的契约，不需要跑 GPU 就能验。
"""
import math

from app.services.collision_convert import (
    CARVE_VOXEL_MIN,
    FILL_DILATE_MAX,
    _CARVE_MIN_H,
    _CARVE_MIN_R,
    capsule_floor,
    derive_ladder,
    measure_open_span,
    sanitize_opts,
)


def _opts(**kw):
    """走一遍真实入口的 sanitize，保证测的是实际下发的参数形态。"""
    return sanitize_opts(kw)


# ==================== 胶囊下限：人的尺寸 + 体素可解析 ====================
def test_capsule_never_below_runtime_human():
    """用户填多小都不许低于运行时 walk-controller 的 1.5+0.2 / 0.2（低于它必然穿模）。"""
    h, r = capsule_floor(_opts(carve_h=0.5, carve_r=0.01, voxel_size=0.05))
    assert (h, r) == (_CARVE_MIN_H, _CARVE_MIN_R)


def test_capsule_scales_with_voxel_resolution():
    """体素被预算放宽后，胶囊半径必须 ≥ CARVE_VOXEL_MIN 个体素，否则泛洪表达不出来。"""
    vs = 0.27
    _h, r = capsule_floor(_opts(voxel_size=vs))
    assert r >= round(CARVE_VOXEL_MIN * vs, 2), "半径小于 3 个体素时 carve 挖不出可走空间"


def test_capsule_grows_beyond_human_when_grid_is_coarse():
    """大场景被迫用粗体素 ⇒ 半径必须涨过人体 0.2m（这是"该提高体素预算"的信号）。"""
    _h, r = capsule_floor(_opts(voxel_size=0.5))
    assert r > _CARVE_MIN_R


# ==================== 阶梯：用户参数必须真的生效 ====================
def test_first_tier_is_the_users_own_parameters():
    """第 1 档 = 界面填的值原样下发（旧实现在这里被写死值覆盖，用户调参完全无效）。"""
    o = _opts(voxel_opacity=0.42, carve_h=2.4, carve_r=0.5, fill_size=7.0)
    p1 = derive_ladder(o, "indoor", open_span=4.0)[0]
    assert p1["opacity"] == "0.42"
    h, r = (float(v) for v in p1["carve"].split(","))
    assert (h, r) == (2.4, 0.5)
    assert float(p1["fill"][1]) >= 7.0, "fill 不许低于用户填的值"


def test_no_tier_violates_the_capsule_floor():
    """旧阶梯的第 2/3 档用 1.5,0.22 和 1.2,0.15 —— 低于运行时胶囊，属于越界。"""
    for scene in ("indoor", "outdoor", "object"):
        for p in derive_ladder(_opts(), scene, open_span=6.0):
            h, r = (float(v) for v in p["carve"].split(","))
            assert h >= _CARVE_MIN_H and r >= _CARVE_MIN_R, f"{scene}/{p['label']} 胶囊越界"


def test_opacity_relaxes_upward_to_thin_walls():
    """体素变粗会把墙判厚（官方着色器取"到高斯最近点"的距离）⇒ 放宽方向必须是调高阈值。"""
    o = _opts(voxel_opacity=0.1)
    ladder = derive_ladder(o, "outdoor", open_span=10.0)
    ops = [float(p["opacity"]) for p in ladder]
    assert ops[0] == 0.1
    assert max(ops) > ops[0], "阶梯里必须有一档往'更不实心/墙更薄'的方向放宽"
    assert min(ops) >= ops[0], "不许往降低阈值的方向放宽（那只会把墙加厚的同时堵死路）"


def test_fill_is_bounded():
    ladder = derive_ladder(_opts(), "outdoor", open_span=900.0)
    for p in ladder:
        if p.get("fill"):
            assert float(p["fill"][1]) <= 20.0


# ==================== 室内/室外按尺度分流 ====================
def test_outdoor_uses_floor_fill_and_indoor_uses_external_fill():
    """官方语义：external-fill = interior scenes，floor-fill = exterior scenes，不能反。"""
    indoor = derive_ladder(_opts(), "indoor", open_span=8.0)[0]
    outdoor = derive_ladder(_opts(), "outdoor", open_span=8.0)[0]
    assert indoor["fill"][0] == "--voxel-external-fill"
    assert outdoor["fill"][0] == "--voxel-floor-fill"


def test_object_scene_carves_without_any_fill():
    p = derive_ladder(_opts(), "object", open_span=2.0)[0]
    assert p["fill"] is None


def test_ladder_falls_back_to_the_other_fill_strategy():
    """场景类型只是粗判；判错必须能在同一次任务里救回来（旧实现压根没有跨类型回退）。"""
    def flags(scene):
        return {p["fill"][0] for p in derive_ladder(_opts(), scene, open_span=8.0) if p.get("fill")}
    assert flags("indoor") == {"--voxel-external-fill", "--voxel-floor-fill"}
    assert flags("outdoor") == {"--voxel-floor-fill", "--voxel-external-fill"}
    # 兜底档排在最后，不能抢在用户参数之前改变默认行为
    assert derive_ladder(_opts(), "indoor", open_span=8.0)[-1]["label"].startswith("兜底-")


# ==================== 回归：户外大场景地面补不出来 ====================
def test_wide_street_gets_a_wide_floor_fill():
    """丽水莲都 213×108m 街区：街道开放跨度实测约 10m。

    官方 floorFillDilation 语义 = 距实心柱 > 2×size 的空柱判为外部、不补地面。
    ★ 2026-10-31 实测修正（刘祠堂背）：floor-fill 的 dilation **只在 XZ** 生效，
      半径一大就会把贴墙的镜头列连同附近的墙一起填死 ⇒ 主档必须封顶（FILL_DILATE_MAX），
      "盖得住大跨度"由阶梯后面的档位负责（小半径 floor-fill → 大半径 → ext-fill 兜底）。
      旧断言写在 [0] 上，等于要求"主档既要盖 10m 又不填死机位"——两者不可兼得，故已推翻。
    """
    open_span = 10.0
    ladder = derive_ladder(_opts(), "outdoor", open_span=open_span)
    fills = [float(p["fill"][1]) for p in ladder if p.get("fill")]
    assert fills[0] <= FILL_DILATE_MAX, "主档不许被跨度推导放大（会填死贴墙机位）"
    assert any(2 * f >= open_span for f in fills), "阶梯里必须有一档真能盖住实际开放跨度"
    # 反向也必须成立：小房间不许被无脑灌一个巨大的主档 fill
    small = float(derive_ladder(_opts(), "indoor", open_span=3.0)[0]["fill"][1])
    assert small <= 3.0, "小场景的主档 fill 不该被尺度推导放大到离谱"


def test_seed_sits_high_enough_for_the_capsule():
    """seed 离地高度必须 ≥ 胶囊半高，否则胶囊放不下、carve 直接空转。"""
    o = _opts(carve_h=4.0)
    ladder = derive_ladder(o, "indoor", open_span=4.0)
    assert all(p["dy"] >= 2.0 for p in ladder)


# ==================== measure_open_span ====================
def _walls(x_positions, z_range, step=0.5):
    """在若干 x 处各造一道沿 z 的实心墙（点云）。"""
    z, pts = z_range[0], []
    while z <= z_range[1]:
        for x in x_positions:
            pts.append((x, 0.0, z))
        z += step
    return pts


def test_open_span_measures_the_corridor_middle():
    """两道 x=0 / x=10 的墙之间，最空的柱子离最近实心墙 5m。"""
    pts = _walls([0.0, 10.0], (0.0, 10.0))
    span = measure_open_span(pts, [0.0, 0.0, 0.0], [10.0, 3.0, 10.0])
    assert span is not None
    assert 4.0 <= span <= 6.0, f"实测开放跨度应≈5m，得到 {span}"


def test_open_span_scales_with_the_scene():
    """同一套推导，跨度必须随模型尺寸单调变大——这才是"动态"的依据。

    ★ 与上一条同理：单调性看**整条阶梯的最大档**，不看主档（主档被 FILL_DILATE_MAX 封顶，
      这是 2026-10-31 实测"XZ 膨胀会填死贴墙机位"之后的定稿口径）。
    """
    narrow = measure_open_span(_walls([0.0, 6.0], (0.0, 10.0)),
                              [0, 0, 0], [6.0, 3.0, 10.0])
    wide = measure_open_span(_walls([0.0, 20.0], (0.0, 20.0)),
                            [0, 0, 0], [20.0, 3.0, 20.0])
    assert narrow is not None and wide is not None
    assert wide > narrow

    def _max_fill(span):
        return max(float(p["fill"][1]) for p in derive_ladder(_opts(), "outdoor", open_span=span)
                   if p.get("fill"))

    f_narrow, f_wide = _max_fill(narrow), _max_fill(wide)
    assert f_wide > f_narrow, "大场景的补全距离必须比小场景更大（按阶梯最大档比）"
    assert 2 * f_wide >= wide


def test_open_span_ignores_points_outside_the_box():
    """丽水莲都真机教训：96.5% 的点在包围盒外（远尾噪声），不能被算进跨度。"""
    pts = _walls([0.0, 8.0], (0.0, 10.0)) + [(900.0, -159.0, 900.0)] * 50
    span = measure_open_span(pts, [0, 0, 0], [8.0, 3.0, 10.0])
    assert span is not None and span <= 5.0


def test_open_span_degrades_to_none_without_inputs():
    assert measure_open_span(None, [0, 0, 0], [1, 1, 1]) is None
    assert measure_open_span([(0, 0, 0)], None, None) is None
    assert measure_open_span([(0, 0, 0)], [0, 0, 0], [0, 1, 0]) is None


def test_open_span_survives_a_huge_scene_without_exploding():
    """超大场景靠放大 cell 封顶栅格规模；不许抛异常，也不许返回离谱值。"""
    pts = _walls([0.0, 2000.0], (0.0, 2000.0), step=2.0)
    span = measure_open_span(pts, [0, 0, 0], [2000.0, 3.0, 2000.0])
    assert span is None or math.isfinite(span)

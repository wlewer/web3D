"""室内阻挡率（interior_obstacle_ratio）判据测试（2026-11-07）。

它要区分两件事，而 walk_verdict 原来只判前一件：
  · 能不能走（walk_area / plane / floor_continuity）
  · 室内挡不挡（本指标）：空壳房间 ≈0；真实几何明显 >0

纯只读、采样封顶，异常返回 ratio=None（不影响主流程）。
"""
import math

from app.services import collision_convert as cc


class FakeGrid:
    """最小网格替身：只实现 _VoxelGrid 被本指标用到的字段与 solid_ix。"""

    def __init__(self, res=0.1, num=(100, 40, 100), solid=None):
        self.res = res
        self.min = [0.0, 0.0, 0.0]
        self.num = list(num)
        self._solid = solid or (lambda ix, iy, iz: False)

    def solid_ix(self, ix, iy, iz):
        if ix < 0 or iy < 0 or iz < 0 or \
                ix >= self.num[0] or iy >= self.num[1] or iz >= self.num[2]:
            return False
        return self._solid(ix, iy, iz)


def _shell(nx, ny, nz):
    """地板(iy=0) + 四周外墙（与合成房间同构）。"""
    return lambda ix, iy, iz: iy == 0 or ix in (0, nx - 1) or iz in (0, nz - 1)


def test_empty_room_shell_has_zero_interior_obstacle():
    g = FakeGrid(num=(100, 40, 100), solid=_shell(100, 40, 100))
    r = cc.interior_obstacle_ratio(g, floor_y=0.0)
    assert r["sampled"] > 0
    assert r["ratio"] == 0.0, r


def test_real_geometry_interior_is_detected():
    nx, ny, nz = 100, 40, 100
    base = _shell(nx, ny, nz)

    def with_column(ix, iy, iz):
        # 室内一根 2~13 体素高的柱子（0.2~1.3m）⇒ 落在 0.35~1.9m 净空带内
        if 45 <= ix <= 47 and 15 <= iz <= 17 and 2 <= iy <= 13:
            return True
        return base(ix, iy, iz)

    g = FakeGrid(num=(nx, ny, nz), solid=with_column)
    r = cc.interior_obstacle_ratio(g, floor_y=0.0)
    assert r["ratio"] is not None and r["ratio"] > 0, r
    # 一根 3x3 体素的柱子只占内区很小比例：必须 >0 但不能被当成"满屋障碍"
    assert 0 < r["ratio"] < 0.2, r


def test_floor_layer_alone_does_not_count_as_obstacle():
    # 只有地板（iy=0）、没有墙：净空带从 floor+0.35 起 ⇒ 地板不得计入阻挡
    g = FakeGrid(num=(60, 30, 60), solid=lambda ix, iy, iz: iy == 0)
    r = cc.interior_obstacle_ratio(g, floor_y=0.0)
    assert r["ratio"] == 0.0, r


def test_sampling_is_capped_for_large_grids():
    g = FakeGrid(res=0.1, num=(1200, 40, 1200))   # 120m × 120m 大场景
    r = cc.interior_obstacle_ratio(g, floor_y=0.0, max_samples=1200)
    # 采样点允许因取整略超，但要被压在同一量级（不是百万级）
    assert r["sampled"] <= 1200 * 2, r


def test_bad_input_returns_none_without_raising():
    class Broken:
        res = 0.1
        min = [0, 0, 0]
        num = [100, 40, 100]      # 足够大，保证不会先命中"内区为空"的早退分支

        def solid_ix(self, *a):
            raise RuntimeError("boom")

    r = cc.interior_obstacle_ratio(Broken(), 0.0)
    assert r["ratio"] is None and str(r.get("skipped", "")).startswith("error:"), r

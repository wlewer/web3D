"""scene_manifest.build_panels 单测（纯函数，无需数据库/异步夹具）。

★ 为什么单独测它：这是「编辑器文档 → 发布快照」的**唯一转换点**。
   漏字段的症状是「编辑器里配了 X，发布后展厅没有 X」——症状在远端、根因在这里，
   排查成本极高。本轮补的字段是 rotationY（面板朝向）：漏了它，侧墙上的面板
   会因前台 side=FrontSide 背面剔除**整块消失**。
"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.scene_manifest import MAX_PANELS, build_panels


def _panel(**over):
    base = {
        "id": "p1",
        "title": "展陈实时态势",
        "component": "kpi",
        "instanceId": None,
        "anchor": [0.0, 1.6, 0.02],
        "size": {"w": 0.66, "h": 0.4},
        "binding": {
            "datasourceId": "ds-1",
            "fields": [{"label": "温度", "path": "env.temperature"}],
            "refreshMs": 3000,
        },
    }
    base.update(over)
    return base


def _build(panels):
    return build_panels(SimpleNamespace(panels=panels), [])


def test_rotation_y_passthrough_and_normalization():
    """rotationY 归一 [0,360) 并透传；缺省 / 非法 / bool → None（前台按 +Z 渲染）"""
    out = _build([
        _panel(id="p0"),
        _panel(id="p1", rotationY=450),       # → 90
        _panel(id="p2", rotationY=-90),       # → 270
        _panel(id="p3", rotationY="bad"),     # 非法 → None
        _panel(id="p4", rotationY=True),      # bool 不是角度 → None
    ])
    by_id = {i["id"]: i for i in out}
    assert by_id["p0"]["rotationY"] is None
    assert by_id["p1"]["rotationY"] == 90.0
    assert by_id["p2"]["rotationY"] == 270.0
    assert by_id["p3"]["rotationY"] is None
    assert by_id["p4"]["rotationY"] is None


def test_component_whitelist_and_binding_guard():
    """组件白名单（4 类）降级 kpi；缺 id / 缺数据源静默剔除——发布不因面板阻断"""
    out = _build([
        _panel(id="p1", component="table"),
        _panel(id="p2", component="weird"),                                             # → kpi
        _panel(id="", component="kpi"),                                                  # 缺 id → 剔除
        _panel(id="p3", binding={"datasourceId": "", "fields": [], "refreshMs": 3000}),  # 缺数据源 → 剔除
    ])
    assert [i["id"] for i in out] == ["p1", "p2"]
    assert out[0]["component"] == "table"
    assert out[1]["component"] == "kpi"


def test_image_panel_without_datasource_is_published():
    """S3.3 放行规则：有媒体资源（无数据源）的图片面板必须进快照。

    旧规则「缺数据源即剔除」会把图片面板连快照一起丢掉——编辑器配了、展厅里却没有，
    是「远端症状、本地根因」的典型。无数据源**且**无资源才是真垃圾，仍应剔除。
    """
    out = _build([
        _panel(id="img1", component="image", binding={
            "datasourceId": "", "fields": [], "refreshMs": 5000, "resource": "/uploads/banner.png",
        }),
        _panel(id="img2", component="image", binding={"datasourceId": "", "fields": [], "refreshMs": 5000}),
        _panel(id="p3"),   # 纯数据源面板照旧放行
    ])
    assert [i["id"] for i in out] == ["img1", "p3"]
    assert out[0]["component"] == "image"
    assert out[0]["binding"]["resource"] == "/uploads/banner.png"


def test_max_panels_guard():
    """数量护栏：超过 MAX_PANELS 直接截断（与前端 MAX_SCENE_PANELS 同值）"""
    out = _build([_panel(id=f"p{i}") for i in range(MAX_PANELS + 3)])
    assert len(out) == MAX_PANELS


def test_binding_fields_guard():
    """字段：path 空的行剔除、unit 可缺省——快照不背垃圾（先取前 6 槽位再过滤，与前端同序）"""
    out = _build([
        _panel(binding={
            "datasourceId": "ds-1",
            "refreshMs": 3000,
            "fields": [
                {"label": "有效", "path": "a.b", "unit": "℃"},
                {"label": "空路径", "path": "   "},
                *[{"label": f"f{i}", "path": f"p{i}"} for i in range(8)],
            ],
        }),
    ])
    fields = out[0]["binding"]["fields"]
    # 前 6 槽位（有效 + 空路径 + f0..f3）→ 剔除空路径后剩 5 条
    assert len(fields) == 5
    assert fields[0] == {"label": "有效", "path": "a.b", "unit": "℃"}
    assert all(f["path"] for f in fields)


def test_binding_fields_cap_is_six():
    """上限独立断言：8 条**有效**字段 → 截断为 6（与前端 sanitizePanels 同为 6）"""
    out = _build([
        _panel(binding={
            "datasourceId": "ds-1",
            "refreshMs": 3000,
            "fields": [{"label": f"f{i}", "path": f"p{i}"} for i in range(8)],
        }),
    ])
    assert len(out[0]["binding"]["fields"]) == 6

"""scene_manifest 卡片/悬浮层/作业空间装配单测（纯函数，无需数据库）。

★ 为什么必须单独钉这一层：`build_manifest` 是「编辑器文档 → 发布快照」的唯一转换点。
   漏字段的症状永远在远端（"编辑器配了、展厅没有"），根因在这里，排查成本极高。
   本仓已经为 panelCullM 付过一次学费：后端去读一个**不存在的列**
   （`getattr(scene, "panelCullM")`），于是编辑器设的值恒为 None、前台恒回退 30m，
   且全链路零报错。修复前的失败证据见 tests/verify_scene_settings_roundtrip.py。

   这里同时锁三件事：
     ① 真源位置（scenes.data）与出键条件（空则不下发 ⇒ 旧清单零破坏）；
     ② 卡片与面板共用同一把尺子（绑定归一、锚点链、放行规则的差异是刻意的）；
     ③ 域与上限与前端 types.ts 同值（两端不一致时表现为"清单里少了几页"）。
"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.scene_manifest import (
    MAX_CARD_ROWS,
    MAX_CARDS,
    MAX_CARDS_PER_INSTANCE,
    _CARD_KINDS,
    build_cards,
    build_manifest,
    build_overlay,
    build_twin,
)


def _scene(data=None, panels=None):
    """最小 Scene 替身：真源一律走 scenes.data（Scene 表没有 panelCullM 这一列，永远别再去读它）"""
    return SimpleNamespace(
        id="s-1", name="探针", room=None, cruise=None,
        cover_url=None, panels=panels, data=data,
    )


def _card(**over):
    base = {
        "id": "crd-1",
        "kind": "gauge",
        "instanceId": None,
        "anchor": [1.0, 1.5, -2.0],
        "sizePx": {"w": 88, "h": 88},
        "priority": 30,
        "binding": {"datasourceId": "ds-1", "fields": [{"label": "温度", "path": "t"}], "refreshMs": 3000},
    }
    base.update(over)
    return base


# ── ① 真源与出键条件 ────────────────────────────────────────────────────────

def test_panel_cull_m_reads_scenes_data_not_a_missing_column():
    """★ panelCullM 案回归：值来自 scenes.data.panel.cullM，且不再要求"必须有面板"。"""
    m = build_manifest(_scene(data={"panel": {"cullM": 12}}), [])
    assert m.get("panelCullM") == 12.0


def test_panel_cull_m_absent_key_when_unset():
    """未设置 → 不出键（前台按缺省 30 兜底），旧清单零破坏。"""
    assert "panelCullM" not in build_manifest(_scene(data=None), [])
    assert "panelCullM" not in build_manifest(_scene(data={"panel": {}}), [])


def test_panel_cull_m_illegal_value_does_not_emit_key():
    """非法值不出键，而不是出一个 NaN/0 把看板全剔掉。"""
    m = build_manifest(_scene(data={"panel": {"cullM": "abc"}}), [])
    assert "panelCullM" not in m


def test_panel_cull_m_clamped_to_domain():
    m = build_manifest(_scene(data={"panel": {"cullM": 9001}}), [])
    assert m["panelCullM"] == 500.0
    m2 = build_manifest(_scene(data={"panel": {"cullM": -5}}), [])
    assert m2["panelCullM"] == 0.0      # 0 = 不剔除（与前端 sanitizePanelCullM 同口径）


def test_empty_new_sections_emit_no_keys():
    """空则不下发：没配卡片/悬浮层/空间时清单键集不变 ⇒ 已发布场景零视觉变化。"""
    m = build_manifest(_scene(data={"cards": [], "overlay": {}, "twin": {"spaces": []}}), [])
    assert "cards" not in m and "overlay" not in m and "twin" not in m


# ── ② 卡片装配 ──────────────────────────────────────────────────────────────

def test_card_passthrough_and_world_anchor():
    out = build_cards(_scene(data={"cards": [_card()]}), [])
    assert len(out) == 1
    c = out[0]
    assert c["kind"] == "gauge"
    assert c["sizePx"] == {"w": 88, "h": 88}
    assert c["priority"] == 30
    # 场景级卡：anchor 即世界坐标
    assert c["anchor"] == [1.0, 1.5, -2.0]
    assert c["worldAnchor"] == [1.0, 1.5, -2.0]
    assert c["binding"]["datasourceId"] == "ds-1"


def test_card_anchor_follows_instance_transform():
    """挂实例的卡与面板同一条链（摆放 ∘ 资产基准 ∘ 枢轴），不许另写一份。"""
    inst = {"instanceId": "i1", "transform": {"position": [10, 0, 0], "rotation": [0, 0, 0], "scale": 2}}
    out = build_cards(_scene(data={"cards": [_card(instanceId="i1", anchor=[1, 1, 1])]}), [inst])
    assert out[0]["worldAnchor"] == [12.0, 2.0, 2.0]      # 10 + 2·1, 0 + 2·1, 0 + 2·1


def test_card_pass_rule_accepts_static_only_but_rejects_empty_shell():
    """放行规则与面板**刻意不同**：文字/提醒/SOP 卡本就不取数，
       沿用"必须有数据源"会把它们整批静默丢掉。"""
    scene = _scene(data={"cards": [
        _card(id="c-text", kind="text", binding={}, text="注意高温"),
        _card(id="c-tbl", kind="table", binding={}, content={"rows": [{"cells": ["1", "R2辊道"]}]}),
        _card(id="c-empty", kind="gauge", binding={}),
    ]})
    ids = [c["id"] for c in build_cards(scene, [])]
    assert ids == ["c-text", "c-tbl"]


def test_card_kind_whitelist_rejects_unknown():
    out = build_cards(_scene(data={"cards": [_card(kind="pie-chart"), _card(id="ok")]}), [])
    assert [c["id"] for c in out] == ["ok"]


def test_card_kind_list_matches_frontend_contract():
    """★ 三方同源的第一方：后端白名单。另两方由
       overlay/cardKindContract.test.ts 与前端 types.ts 对账。"""
    assert _CARD_KINDS == ("gauge", "sop", "reminder", "alert", "text", "entity", "table", "kpi")


def test_card_caps_domain_and_counts():
    """上限与域必须与前端 sanitizeCards 同值，否则"编辑器配了 12 页、清单只剩 4 页"。"""
    many = [_card(id=f"c{i}") for i in range(MAX_CARDS + 30)]
    assert len(build_cards(_scene(data={"cards": many}), [])) == MAX_CARDS

    per_inst = [_card(id=f"p{i}", instanceId="i1") for i in range(MAX_CARDS_PER_INSTANCE + 6)]
    assert len(build_cards(_scene(data={"cards": per_inst}), [])) == MAX_CARDS_PER_INSTANCE

    sized = build_cards(_scene(data={"cards": [_card(sizePx={"w": 1, "h": 99999}, priority=500)]}), [])
    assert sized[0]["sizePx"] == {"w": 24, "h": 1200}
    assert sized[0]["priority"] == 100


def test_card_content_truncation_and_threshold_sort():
    rows = [{"cells": [f"r{i}"]} for i in range(MAX_CARD_ROWS + 50)]
    out = build_cards(_scene(data={"cards": [
        _card(kind="table", content={"rows": rows, "tabs": [{"id": f"t{i}"} for i in range(9)]}),
        _card(id="c2", kind="gauge", content={"thresholds": [40, 35]}),
    ]}), [])
    assert len(out[0]["content"]["rows"]) == MAX_CARD_ROWS
    assert len(out[0]["content"]["tabs"]) == 4
    assert out[1]["content"]["thresholds"] == [35.0, 40.0]


def test_card_declutter_semantics_passthrough():
    """Mapbox/OL 避让词汇要能透传（前端 overlay/declutter.ts 直接吃这几个键）。"""
    out = build_cards(_scene(data={"cards": [
        _card(allowOverlap=True, ignorePlacement=True, paddingPx=20,
              placement="screen-edge", occlusion="none", offsetPx=[12, -8],
              distanceDisplay=[2, 40], unit="℃"),
    ]}), [])
    c = out[0]
    assert c["allowOverlap"] is True and c["ignorePlacement"] is True
    assert c["paddingPx"] == 20
    assert c["placement"] == "screen-edge" and c["occlusion"] == "none"
    assert c["offsetPx"] == [12.0, -8.0]
    assert c["distanceDisplay"] == [2.0, 40.0]
    assert c["unit"] == "℃"


def test_card_illegal_placement_and_occlusion_fall_back_not_dropped():
    out = build_cards(_scene(data={"cards": [_card(placement="css3d", occlusion="blur")]}), [])
    assert out[0]["placement"] == "world"
    assert out[0]["occlusion"] == "dim"


def test_card_binding_shares_panel_normalizer():
    """refreshMs 下限 2s、fields≤6、entityScope 只认 'selected' —— 与面板同一把尺子。"""
    out = build_cards(_scene(data={"cards": [
        _card(binding={"datasourceId": "ds", "refreshMs": 100,
                        "fields": [{"label": f"f{i}", "path": f"p{i}"} for i in range(10)],
                        "entityScope": "everything"}),
    ]}), [])
    b = out[0]["binding"]
    assert b["refreshMs"] == 2000
    assert len(b["fields"]) == 6
    assert "entityScope" not in b          # 脏值不落键（否则匿名者可拿任意实体探测数据源）


# ── ③ 悬浮层设置与作业空间 ──────────────────────────────────────────────────

def test_overlay_only_whitelisted_keys():
    o = build_overlay(_scene(data={"overlay": {
        "panelMode": "overlay", "cardMode": "overlay", "declutter": False,
        "maxExpanded": 4, "whatever": "x",
    }}))
    assert o == {"panelMode": "overlay", "cardMode": "overlay", "declutter": False, "maxExpanded": 4}


def test_overlay_bad_mode_drops_key():
    assert build_overlay(_scene(data={"overlay": {"panelMode": "css3d"}})) is None
    assert build_overlay(_scene(data=None)) is None


def test_twin_space_passthrough_and_default_id_validation():
    t = build_twin(_scene(data={"twin": {
        "defaultSpaceId": "sp-a",
        "spaces": [
            {"id": "sp-a", "name": "点检作业", "walk": {"speedMps": 1.6, "eyeHeightM": 1.65},
             "showCards": ["crd-1"], "cruiseOverride": {"mode": "path", "waypointIds": ["w1"], "loop": True}},
            {"id": "sp-b", "name": "维修作业", "camera": {"position": [1, 2, 3], "target": [0, 0, 0]}},
            {"name": "缺 id 的空间"},
        ],
    }}))
    assert len(t["spaces"]) == 2
    assert t["defaultSpaceId"] == "sp-a"
    assert t["spaces"][0]["cruiseOverride"]["waypointIds"] == ["w1"]
    assert t["spaces"][1]["camera"]["position"] == [1, 2, 3]


def test_twin_default_space_must_exist():
    """defaultSpaceId 指向不存在的空间 → 不出键（否则前台开局就崩在一个空机位上）"""
    t = build_twin(_scene(data={"twin": {"defaultSpaceId": "ghost", "spaces": [{"id": "sp-a", "name": "A"}]}}))
    assert "defaultSpaceId" not in t
    assert build_twin(_scene(data={"twin": {"spaces": []}})) is None


def test_manifest_emits_card_count_in_stats():
    m = build_manifest(_scene(data={"cards": [_card(), _card(id="c2")]}), [])
    assert m["stats"]["cardCount"] == 2
    assert len(m["cards"]) == 2


# ── 逐面板渲染方式（2026-11-07 M3）──────────────────────────────────────────

def test_panel_render_mode_passthrough_and_whitelist():
    """renderMode 只透传白名单三值；脏值不出键（缺省 = 跟随全局，旧快照零变化）"""
    from app.services.scene_manifest import build_panels
    panels = [
        {"id": "p-ov", "component": "table", "anchor": [0, 1, 0], "size": {"w": 2, "h": 1},
         "renderMode": "overlay", "binding": {"datasourceId": "ds", "fields": []}},
        {"id": "p-sf", "component": "table", "anchor": [0, 1, 0], "size": {"w": 2, "h": 1},
         "renderMode": "surface", "binding": {"datasourceId": "ds", "fields": []}},
        {"id": "p-bad", "component": "table", "anchor": [0, 1, 0], "size": {"w": 2, "h": 1},
         "renderMode": "css3d", "binding": {"datasourceId": "ds", "fields": []}},
        {"id": "p-none", "component": "table", "anchor": [0, 1, 0], "size": {"w": 2, "h": 1},
         "binding": {"datasourceId": "ds", "fields": []}},
    ]
    out = {p["id"]: p for p in build_panels(_scene(panels=panels), [])}
    assert out["p-ov"]["renderMode"] == "overlay"
    assert out["p-sf"]["renderMode"] == "surface"
    assert "renderMode" not in out["p-bad"], "脏值必须不出键（否则前台会当成合法值）"
    assert "renderMode" not in out["p-none"], "缺省不出键 ⇒ 跟随全局，旧快照零变化"

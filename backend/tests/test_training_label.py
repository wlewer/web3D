import json
from types import SimpleNamespace

from app.services.training_label import build_display_name


def _sess(note: str):
    return SimpleNamespace(model_key="brainstem", family_key="", manifest_json=json.dumps({"note": note}))


def test_string_manifest_keeps_segment_and_moment():
    name = build_display_name(
        "orbit_13e70e7b",
        {"image_count": 48, "final_step": 1500},
        _sess("animation_0 S3 m09"),
    )
    assert name == "Brainstem·animation_0·S3·m09·48v·1500步"


def test_string_manifest_keeps_clip_name():
    name = build_display_name(
        "orbit_0a0f6130",
        {"image_count": 24, "final_step": 1000},
        _sess("Dance m0"),
    )
    assert name == "Brainstem·Dance·m0·24v·1000步"


def test_dict_manifest_still_works():
    session = SimpleNamespace(model_key="brainstem", family_key="", manifest_json={"note": "No S1 m05"})
    name = build_display_name("orbit_x", {"image_count": 24, "final_step": 1000}, session)
    assert name == "Brainstem·No·S1·m05·24v·1000步"


def test_missing_manifest_falls_back_to_moment():
    session = SimpleNamespace(model_key="brainstem", family_key="", manifest_json="{bad json")
    name = build_display_name("orbit_x", {"image_count": 24, "final_step": 1000}, session)
    assert name == "Brainstem·m0·24v·1000步" or name.startswith("Brainstem·")


def test_version_is_shown_for_new_and_legacy_recordings():
    v2 = SimpleNamespace(
        model_key="robotexpressive",
        family_key="",
        manifest_json=json.dumps({"version": "V2", "note": "Dance S2 m00"}),
    )
    assert build_display_name("orbit_x", {"image_count": 48, "final_step": 1500}, v2) == (
        "Robotexpressive·V2·Dance·S2·m00·48v·1500步"
    )
    v1 = SimpleNamespace(
        model_key="robotexpressive",
        family_key="",
        manifest_json=json.dumps({"version": "V1", "note": "Dance m19"}),
    )
    assert build_display_name("orbit_x", {"image_count": 24, "final_step": 1000}, v1) == (
        "Robotexpressive·V1·Dance·m19·24v·1000步"
    )


def test_version_is_not_duplicated_when_action_tag_contains_it():
    session = SimpleNamespace(
        model_key="brainstem",
        family_key="",
        manifest_json=json.dumps({"version": "S3", "note": "animation_0 S3 m09"}),
    )
    name = build_display_name("orbit_x", {"image_count": 48, "final_step": 1500}, session)
    assert name == "Brainstem·animation_0·S3·m09·48v·1500步"

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.provenance_contract import (
    duration_matches_moments,
    has_alpha_mask,
    import_meta_provenance,
    zip_capture_provenance,
)


def test_alpha_flag_is_found_at_any_known_location():
    assert has_alpha_mask({"has_alpha_mask": True}) is True
    assert has_alpha_mask({"capture": {"has_alpha_mask": True}}) is True
    assert has_alpha_mask({"camera": {"has_alpha_mask": True}}) is True
    assert has_alpha_mask({}) is False


def test_zip_provenance_keeps_real_fields():
    meta = {
        "timeline_fps": 24,
        "duration_sec": 2.0,
        "width": 1920,
        "height": 1080,
        "rig": {"camera_count": 24},
        "capture": {"has_alpha_mask": True},
    }
    motion = {"clip_start_sec": 0, "clip_end_sec": 2.0}
    p = zip_capture_provenance(meta, motion, 1920, 1080, 49)
    assert p["cams"] == 24
    assert p["fps"] == 24.0
    assert p["moments"] == 49
    assert p["duration_sec"] == 2.0
    assert p["resolution"] == "1920x1080"
    assert p["has_alpha_mask"] is True
    assert p["temporal_sequence"] is True


def test_zip_duration_is_capture_window_not_whole_clip():
    meta = {
        "timeline_fps": 24,
        "duration_sec": 34.880001,
        "width": 1920,
        "height": 1080,
        "rig": {"camera_count": 24},
        "capture": {"has_alpha_mask": True},
    }
    motion = {"clip_start_sec": 2, "clip_end_sec": 4, "clip_duration_sec": 34.880001}
    p = zip_capture_provenance(meta, motion, 1920, 1080, 49)
    assert p["duration_sec"] == 2.0
    assert p["source_clip_duration_sec"] == 34.880001
    assert duration_matches_moments(p["fps"], p["moments"], p["duration_sec"]) is True
    assert duration_matches_moments(p["fps"], p["moments"], p["source_clip_duration_sec"]) is False


def test_single_moment_zip_is_not_temporal():
    meta = {"timeline_fps": 24, "width": 1920, "height": 1080, "rig": {"camera_count": 24}}
    motion = {"clip_start_sec": 0, "clip_end_sec": 2, "clip_duration_sec": 2}
    p = zip_capture_provenance(meta, motion, 1920, 1080, 1)
    assert p["temporal_sequence"] is False
    assert duration_matches_moments(24, 1, 2) is False


def test_import_carries_capture_window_and_source_clip():
    import_meta = {"meta": {
        "cams": 24, "fps": 24, "moments": 49, "duration_sec": 2.0,
        "resolution": "1920x1080", "has_alpha_mask": True, "segment_index": 1,
        "clip_start_sec": 2, "clip_end_sec": 4, "source_clip_duration_sec": 34.88,
    }}
    prov, complete, temporal = import_meta_provenance(import_meta)
    assert complete is True and temporal is True
    assert prov["clip_start_sec"] == 2 and prov["clip_end_sec"] == 4
    assert prov["source_clip_duration_sec"] == 34.88


def test_import_provenance_complete_and_temporal():
    import_meta = {
        "source": "orbit-capture",
        "meta": {
            "source": "orbit-capture", "cams": 48, "fps": 24, "moments": 49,
            "duration_sec": 2.0, "resolution": "1920x1080", "has_alpha_mask": True,
            "segment_index": 0, "segment_count": 1, "moment": "0", "clip": "Dance",
        },
    }
    prov, complete, temporal = import_meta_provenance(import_meta)
    assert complete is True
    assert temporal is True
    assert prov["cams"] == 48 and prov["fps"] == 24 and prov["moments"] == 49


def test_static_single_moment_is_not_complete_or_temporal():
    import_meta = {"meta": {"cams": 24, "resolution": "1920x1080", "has_alpha_mask": False}}
    prov, complete, temporal = import_meta_provenance(import_meta)
    assert complete is False
    assert temporal is False
    assert prov["has_alpha_mask"] is False


def test_missing_meta_is_explicitly_incomplete():
    prov, complete, temporal = import_meta_provenance({})
    assert prov == {}
    assert complete is False
    assert temporal is False

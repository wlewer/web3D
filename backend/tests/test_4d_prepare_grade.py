import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.prepare_4d_training import training_grade_summary


def test_t0_is_not_training_ok_and_keeps_warnings():
    meta = {"training_grade": {
        "grade": "T0",
        "warnings": ["取景质检合格率未达 T1：96.6% < 99%"],
        "metrics": {"qualityPassRatePct": 96.6},
    }}
    summary = training_grade_summary(meta)
    assert summary["training_grade"] == "T0"
    assert summary["training_grade_ok"] is False
    assert summary["quality_pass_rate_pct"] == 96.6
    assert "96.6%" in summary["training_grade_warnings"][0]


def test_t1_is_training_ok():
    assert training_grade_summary({"training_grade": {"grade": "T1"}})["training_grade_ok"] is True
    assert training_grade_summary({"training_grade": {"grade": "T2"}})["training_grade_ok"] is True


def test_missing_grade_is_explicit():
    summary = training_grade_summary({})
    assert summary["training_grade"] is None
    assert summary["training_grade_ok"] is False
    assert summary["training_grade_warnings"] == []

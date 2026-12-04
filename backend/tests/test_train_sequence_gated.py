import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.train_sequence_gated import validate_meta


def _meta(psnr=30.0, ssim=0.97, provenance=True):
    return {"holdout_eval": {"psnr": psnr, "ssim": ssim}, "provenance_complete": provenance}


def test_validate_meta_accepts_ok_run():
    ok, reason = validate_meta(_meta(), 27.0, 0.93)
    assert ok is True and reason == "ok"


def test_validate_meta_rejects_low_metrics_or_provenance():
    assert validate_meta(_meta(psnr=26.9), 27.0, 0.93)[0] is False
    assert validate_meta(_meta(ssim=0.92), 27.0, 0.93)[0] is False
    assert validate_meta(_meta(provenance=False), 27.0, 0.93)[0] is False

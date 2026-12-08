import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from scripts.training_schedule import effective_densify_until


def test_zero_uses_native_ninety_percent_default():
    assert effective_densify_until(0, 1000) == 900
    assert effective_densify_until(0, 10) == 9


def test_request_above_iters_is_clipped():
    assert effective_densify_until(1200, 1000) == 1000


def test_explicit_stop_below_iters_is_preserved():
    assert effective_densify_until(800, 1200) == 800


def test_missing_iters_keeps_explicit_request():
    assert effective_densify_until(1200, 0) == 1200
    assert effective_densify_until(0, 0) == 0
    assert effective_densify_until("800", "1000") == 800

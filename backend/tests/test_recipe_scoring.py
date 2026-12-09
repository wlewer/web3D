# -*- coding: utf-8 -*-
"""选配方六维评分（select_best_recipe）+ 内存预估（train_memory）回归单测。

R3 审查补齐（2026-12-08）：此前评分逻辑只有一次性审计脚本，无 pytest 回归。
评分函数是纯函数（除 D5 时效读 meta mtime——用 backfilled=True 绕开文件系统），
全部离线可跑，不依赖 DB/后端。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.modules.hongyang.pipeline import select_best_recipe
from app.services.train_memory import check_memory_budget, estimate_train_memory_mb


def row(uid="a", psnr=30.0, ssim=0.96, res=960, densify=800, iters=1000,
        seed="auto", rec_mode="4dgs", complete=True, backfilled=True,
        model_key="", shape=""):
    return {
        "uid": uid, "psnr": psnr, "ssim": ssim, "res": res,
        "densify_until": densify, "iters": iters, "seed_mode": seed,
        "rec_mode": rec_mode, "provenance_complete": complete,
        "backfilled": backfilled, "model_key": model_key, "shape_kind": shape,
    }


# ── 采信门槛与硬否决 ──────────────────────────────────────────────

def test_empty_rows_default_recipe():
    r = select_best_recipe([], "4dgs")
    assert r["source"] == "default" and r["iters"] == 0 and r["score"] == 0.0


def test_incomplete_provenance_excluded():
    r = select_best_recipe([row(complete=False)], "4dgs")
    assert r["source"] == "default"


def test_non_numeric_psnr_excluded():
    r = select_best_recipe([row(psnr="30.0")], "4dgs")
    assert r["source"] == "default"


def test_veto_preview_iters():
    r = select_best_recipe([row(iters=100)], "4dgs")
    assert r["source"] == "default"
    assert any("500" in v for v in r["vetoed"])


def test_veto_res_out_of_range_is_transparent():
    """R2-T5 回归：480/1920 群组必须进否决清单，不允许静默消失。"""
    r = select_best_recipe([row(res=1920, iters=1500)], "4dgs")
    assert r["source"] == "default"
    assert any("1920" in v for v in r["vetoed"])
    r2 = select_best_recipe([row(res=480, iters=1000)], "4dgs")
    assert any("480" in v for v in r2["vetoed"])


def test_veto_memory_1440p():
    """1440p 按 48 帧最坏估超 9152MB 必须出局（V2）。"""
    r = select_best_recipe([row(res=1440, iters=1500)], "4dgs")
    assert r["source"] == "default"
    assert any("内存不可行" in v for v in r["vetoed"])


# ── 六维评分 ──────────────────────────────────────────────────────

def _score_of(rows, rec_mode="4dgs", model_key="", shape=""):
    return select_best_recipe(rows, rec_mode, model_key=model_key,
                              shape_kind=shape)["score"]


def test_d1_sample_size_tiers():
    solo = _score_of([row()])
    pair = _score_of([row("a"), row("b", psnr=30.1)])
    five = _score_of([row(str(i), psnr=30.0 + 0.01 * i) for i in range(5)])
    assert solo < pair < five  # 孤证 < n=2 < n≥5


def test_d2_extreme_psnr_clamped():
    """极端值不得爆分：-5dB 与 999dB 的画质分都落在 [0, 30]。"""
    lo = select_best_recipe([row(psnr=-5.0, ssim=0.0)], "4dgs")
    hi = select_best_recipe([row(psnr=999.0, ssim=1.5)], "4dgs")
    assert 0 <= lo["detail"]["画质"] <= 30.001
    assert 0 <= hi["detail"]["画质"] <= 30.001


def test_d2_missing_ssim_no_nan():
    r = select_best_recipe([row(ssim=None), row("b", psnr=31.0, ssim=None)], "4dgs")
    assert r["score"] > 0  # 只按 PSNR 打分，不 NaN 不崩


def test_d3_high_variance_penalized():
    stable = select_best_recipe([row("a", psnr=30.0), row("b", psnr=30.2)], "4dgs")
    wild = select_best_recipe([row("a", psnr=25.0), row("b", psnr=32.0)], "4dgs")
    assert stable["detail"]["一致性"] > wild["detail"]["一致性"]
    assert wild["detail"]["一致性"] == 0  # std 3.5 > 1.5


def test_d4_model_match_bonus():
    same = _score_of([row(model_key="heart")], model_key="Heart")
    other = _score_of([row(model_key="other")], model_key="Heart")
    assert round(same - other, 1) == 15.0  # _norm_mk 大小写不敏感


def test_d5_backfilled_neutral():
    """回填记录时效记中性 5 分（禁止 mtime 冒充训练时间）。"""
    r = select_best_recipe([row(backfilled=True)], "4dgs")
    assert r["detail"]["时效"] == 5
    assert r.get("age_note")


# ── 分组与胜者 ────────────────────────────────────────────────────

def test_grouping_by_full_key():
    """res/densify/iters/seed 任一不同即不同组。"""
    r = select_best_recipe([row("a"), row("b", densify=1200)], "4dgs")
    assert r["n"] == 1
    assert len(r["candidates"]) == 1


def test_rec_mode_isolation():
    r = select_best_recipe([row(rec_mode="3dgs")], "4dgs")
    assert r["source"] == "default"


def test_winner_sorted_by_score():
    rows = [row("weak", psnr=25.0, iters=1500),
            row("strong", psnr=32.0, iters=1500)]
    r = select_best_recipe(rows, "4dgs")
    assert r["source"] == "strong"


# ── 内存预估（M3/M7 同源）─────────────────────────────────────────

def test_estimate_floor():
    assert estimate_train_memory_mb(1, 480, 0) >= 1200.0  # BASE_MB 下限


def test_estimate_monotonic():
    a = estimate_train_memory_mb(24, 960, 800)
    b = estimate_train_memory_mb(96, 960, 800)
    c = estimate_train_memory_mb(96, 960, 1200)
    assert a < b < c


def test_budget_check_reject_and_suggest():
    chk = check_memory_budget(200, 960, 1200)  # 200 帧必超
    assert chk["ok"] is False and chk["suggestions"]
    ok = check_memory_budget(24, 960, 800)
    assert ok["ok"] is True

from app.services.training_verdict import assess_training_result


def run(**kw):
    base = dict(status="completed", cams=48, iters=1500, psnr=32.0, ssim=0.99, has_ply=True, has_meta=True,
                has_duration=True, has_seed=True, gate={"checks": []})
    base.update(kw)
    return assess_training_result(**base)


def test_delivery():
    v = run()
    assert v["verdict"] == "delivery"


def test_24v_is_preview_even_high_psnr():
    v = run(cams=24, psnr=30)
    assert v["verdict"] == "preview"
    assert any("48v" in a for a in v["next_actions"])


def test_low_psnr_needs_improve_before_more_iters():
    v = run(psnr=23.9)
    assert v["verdict"] == "needs_improve"
    assert any("掩码" in a or "取景" in a for a in v["next_actions"])


def test_missing_evidence_is_incomplete():
    v = run(has_ply=False, has_duration=False)
    assert v["verdict"] == "incomplete"
    assert "ply" in v["missing"]


def test_gate_warnings_add_actions_but_delivery_kept():
    v = run(gate={"checks": [{"code": "stability_repeats_missing", "status": "warn"},
                             {"code": "holdout_low_resolution", "status": "warn"}]})
    assert v["verdict"] == "delivery"
    assert any("重复训练" in a for a in v["next_actions"])
    assert any("1080p" in a for a in v["next_actions"])

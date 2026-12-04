from app.services.hardware_audit import recommend_config


def _hw(logical=8, cores=None, wsl_mb=9947, vram=4096, wsl_gpu=True):
    return {
        "cpu": {"cores": cores if cores is not None else logical // 2, "logical": logical},
        "wsl": {"memory_mb": wsl_mb, "gpu_visible": wsl_gpu},
        "gpus": [{"vram_mb": vram}],
    }


def test_this_machine_10gb_4gb_is_1500_no_gpu_training():
    r = recommend_config(_hw())
    assert r["threads"] == 6
    assert r["iters_24v"] == 1000
    assert r["iters_48v"] == 1500
    assert r["max_iters"] == 1500
    assert r["gpu_training"] is False


def test_12gb_24gb_gpu_allows_2000_and_gpu():
    r = recommend_config(_hw(wsl_mb=12288, vram=24576))
    assert r["max_iters"] == 2000
    assert r["gpu_training"] is True


def test_four_logical_threads_use_four():
    r = recommend_config(_hw(logical=4, cores=4, wsl_mb=8192, vram=2048))
    assert r["threads"] == 4
    assert r["max_iters"] == 1500

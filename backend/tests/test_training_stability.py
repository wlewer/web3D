"""Stability grouping must separate identical configs trained on different inputs."""
import importlib.util
import json
import sqlite3
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "training_stability.py"
spec = importlib.util.spec_from_file_location("training_stability", SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def _db(tmp_path, rows):
    db = tmp_path / "s.db"
    con = sqlite3.connect(db)
    con.execute("create table dev_model_runs (uid text, config_hash text, import_uid text,"
                " artifact_sha256 text, duration_sec real, snapshot_json text)")
    for uid, cfg, imp, snap in rows:
        con.execute("insert into dev_model_runs values (?,?,?,?,?,?)",
                    (uid, cfg, imp, "", 100, json.dumps(snap)))
    con.commit()
    con.close()
    return str(db)


def _snap(psnr, gauss=1000):
    return {"params": {"source": "known_poses", "iters": 500},
            "quality": {"vertices": gauss, "rel_outliers": 10, "d50": 1},
            "holdout_eval": {"status": "ok", "psnr": psnr, "ssim": 0.5}}


def test_same_config_different_inputs_are_separate_groups(tmp_path):
    db = _db(tmp_path, [
        ("a1", "cfg", "pack-a", _snap(10.0)), ("a2", "cfg", "pack-a", _snap(10.2)),
        ("a3", "cfg", "pack-a", _snap(10.1)),
        ("b1", "cfg", "pack-b", _snap(20.0)), ("b2", "cfg", "pack-b", _snap(20.2)),
        ("b3", "cfg", "pack-b", _snap(20.1)),
    ])
    report = mod.summarize(mod.load_runs(db), 3)
    assert len(report) == 2
    by_input = {g["input_id"]: g for g in report}
    assert set(by_input) == {"pack-a", "pack-b"}
    assert by_input["pack-a"]["metrics"]["psnr"]["mean"] == 10.1
    assert by_input["pack-b"]["metrics"]["psnr"]["mean"] == 20.1

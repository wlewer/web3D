"""Model-history archive: snapshot import, notes, search, compare and RBAC."""
import json

import pytest

from app.api.v1 import dev_knowledge as dev_knowledge_api
from app.dependencies import get_current_user
from app.main import app
from app.models.user import User
from app.services.dev_model_history import sync_model_runs


def _user(role="admin"):
    user = User()
    user.id = "model-history-user"
    user.username = "history-tester"
    user.role = role
    user.status = "active"
    return user


def _use_tmp_models(monkeypatch, tmp_path):
    async def fake_sync(db, uids=None):
        return await sync_model_runs(db, uids=uids, models_dir=tmp_path)
    monkeypatch.setattr(dev_knowledge_api, "sync_model_runs", fake_sync)


def _artifact(root, uid, *, outliers, d50, vertices, note=""):
    (root / f"{uid}.ply").write_bytes(
        b"ply\nformat binary_little_endian 1.0\nelement vertex "
        + str(vertices).encode()
        + b"\nproperty float x\nend_header\n"
    )
    meta = {
        "uid": uid, "created_at": "2026-11-27 10:00:00", "source": "colmap",
        "image_count": 107, "colmap_registered": 83, "colmap_points": 8600,
        "its": 2000, "train_iters": 2000, "final_step": 2000,
        "densify_from": 200, "densify_until": 1800, "mask_count": 107,
        "device": "cpu", "duration_sec": 3000,
        "quality": {"vertices": vertices, "rel_outliers": outliers, "d50": d50, "p99": 3.5, "abs3m": 8.0},
        "note": note,
    }
    (root / f"{uid}.meta.json").write_text(json.dumps(meta), encoding="utf-8")


@pytest.mark.asyncio
async def test_model_history_sync_edit_search_compare(client, monkeypatch, tmp_path):
    _use_tmp_models(monkeypatch, tmp_path)
    _artifact(tmp_path, "base", outliers=14.7, d50=1.40, vertices=55000)
    _artifact(tmp_path, "alpha", outliers=16.9, d50=1.49, vertices=150000)
    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        sync = await client.post("/api/v1/dev-knowledge/model-runs/sync", json={"uids": []})
        assert sync.status_code == 200, sync.json()
        assert sync.json()["imported"] == 2

        listed = await client.get("/api/v1/dev-knowledge/model-runs")
        assert listed.status_code == 200
        runs = {row["uid"]: row for row in listed.json()["runs"]}
        assert set(runs) == {"base", "alpha"}
        assert runs["alpha"]["snapshot"]["quality"]["vertices"] == 150000
        assert runs["alpha"]["lineage_status"] == "legacy"

        patched = await client.patch(f"/api/v1/dev-knowledge/model-runs/{runs['alpha']['id']}", json={
            "family_key": "dragon", "version_label": "v2 alpha",
            "memory": "组合配方跑通", "defects": "背景浮点增加",
            "correction": "matcher=exhaustive", "next_step": "先给离群占比设门禁",
            "verdict": "mixed", "expected_version": runs["alpha"]["version"],
        })
        assert patched.status_code == 200, patched.json()
        assert patched.json()["version"] == runs["alpha"]["version"] + 1

        found = await client.get("/api/v1/dev-knowledge/model-runs", params={"q": "背景浮点"})
        assert [row["uid"] for row in found.json()["runs"]] == ["alpha"]

        comparison = await client.get("/api/v1/dev-knowledge/model-runs/compare", params={
            "left_id": runs["base"]["id"], "right_id": runs["alpha"]["id"],
        })
        assert comparison.status_code == 200
        changes = {row["key"]: row for row in comparison.json()["changes"]}
        assert changes["rel_outliers"]["delta"] == pytest.approx(2.2)
        assert changes["vertices"]["delta"] == 95000

        _artifact(tmp_path, "refine_alpha", outliers=13.5, d50=1.35, vertices=120000)
        await client.post("/api/v1/dev-knowledge/model-runs/sync", json={"uids": []})
        refreshed = (await client.get("/api/v1/dev-knowledge/model-runs")).json()["runs"]
        refine = next(row for row in refreshed if row["uid"] == "refine_alpha")
        assert refine["family_key"] == "dragon"
        assert refine["task_type"] == "refine"
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_capture_lineage_is_archived_from_meta(client, monkeypatch, tmp_path):
    _use_tmp_models(monkeypatch, tmp_path)
    _artifact(tmp_path, "captured", outliers=12.5, d50=1.2, vertices=90000)
    meta_path = tmp_path / "captured.meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    meta.update({
        "capture_session_id": "session-123",
        "import_uid": "orbit_deadbeef",
        "capture_family_key": "dragon",
        "capture_manifest_sha256": "m" * 64,
        "import_artifact_sha256": "a" * 64,
        "input_kind": "known_poses",
    })
    meta_path.write_text(json.dumps(meta), encoding="utf-8")

    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        await client.post("/api/v1/dev-knowledge/model-runs/sync", json={"uids": []})
        row = next(
            r for r in (await client.get("/api/v1/dev-knowledge/model-runs")).json()["runs"]
            if r["uid"] == "captured"
        )
        assert row["family_key"] == "dragon"
        assert row["capture_session_id"] == "session-123"
        assert row["import_uid"] == "orbit_deadbeef"
        assert row["lineage_status"] == "linked"
        assert row["artifact_sha256"] == "a" * 64
        assert row["config_hash"]
        assert row["capture"]["manifest_sha256"] == "m" * 64
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_model_history_write_requires_admin(client, monkeypatch, tmp_path):
    _use_tmp_models(monkeypatch, tmp_path)
    _artifact(tmp_path, "locked", outliers=12, d50=1.2, vertices=1000)
    app.dependency_overrides[get_current_user] = lambda: _user("admin")
    try:
        await client.post("/api/v1/dev-knowledge/model-runs/sync", json={"uids": []})
        run = (await client.get("/api/v1/dev-knowledge/model-runs")).json()["runs"][0]
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    app.dependency_overrides[get_current_user] = lambda: _user("editor")
    try:
        denied = await client.patch(f"/api/v1/dev-knowledge/model-runs/{run['id']}", json={"verdict": "improved"})
        assert denied.status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_user, None)

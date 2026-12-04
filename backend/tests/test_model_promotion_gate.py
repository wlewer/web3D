"""P2 gate + promotion state machine with shadow-mode safety."""
from datetime import datetime, timedelta
import hashlib

import pytest
from sqlalchemy import select

from app.api.v1 import dev_knowledge as dev_knowledge_api
from app.dependencies import get_current_user
from app.main import app
from app.models.dev_knowledge import DevModelRun
from app.models.model import Model3D
from app.models.user import User
from app.services import model_promotion, quality_gate


def _user(role="admin"):
    user = User()
    user.id = "promotion-user"
    user.username = "promotion-admin"
    user.role = role
    user.status = "active"
    return user


def _artifact(root, uid, outliers):
    (root / f"{uid}.ply").write_bytes(
        b"ply\nformat ascii 1.0\nelement vertex 100000\nend_header\n"
    )
    (root / f"{uid}.meta.json").write_text("{}", encoding="utf-8")
    return {
        "quality": {"vertices": 100000, "rel_outliers": outliers, "d50": 1.2, "p99": 3.0},
        "params": {"final_step": 2000, "train_iters": 2000},
        "task": {"status": "completed", "task_type": "train"},
        "capture": {},
    }


@pytest.mark.asyncio
async def test_gate_shadow_then_candidate_approve_publish(client, db_session, monkeypatch, tmp_path):
    real_evaluate = quality_gate.evaluate_model_run
    real_publish = model_promotion.publish_model_version

    async def fake_evaluate(db, run):
        return await real_evaluate(db, run, models_dir=tmp_path)

    async def fake_publish(db, run, *, actor_id):
        return await real_publish(db, run, actor_id=actor_id, models_dir=tmp_path)

    monkeypatch.setattr(dev_knowledge_api, "evaluate_model_run", fake_evaluate)
    monkeypatch.setattr(dev_knowledge_api, "publish_model_version", fake_publish)

    now = datetime.utcnow()
    baseline = DevModelRun(
        uid="gate-base", family_key="gate-family", version_label="base",
        status="completed", source_method="colmap", promotion_stage="published",
        is_baseline=True, snapshot_json=_artifact(tmp_path, "gate-base", 10.0),
        created_at=now - timedelta(days=1),
    )
    candidate_snapshot = _artifact(tmp_path, "gate-candidate", 10.8)
    candidate_snapshot["holdout_eval"] = {
        "status": "ok", "holdout_image": "middle.png",
        "psnr": 24.5, "ssim": 0.82, "lpips": None,
    }
    candidate = DevModelRun(
        uid="gate-candidate", family_key="gate-family", version_label="candidate",
        status="completed", source_method="colmap", promotion_stage="experimental",
        snapshot_json=candidate_snapshot,
        created_at=now,
    )
    db_session.add_all([baseline, candidate])
    await db_session.commit()
    await db_session.refresh(candidate)

    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        evaluated = await client.post(f"/api/v1/dev-knowledge/model-runs/{candidate.id}/evaluate")
        assert evaluated.status_code == 200, evaluated.text
        assert evaluated.json()["gate_status"] == "warn"
        assert evaluated.json()["gate"]["mode"] == "warn"

        candidate_stage = await client.post(
            f"/api/v1/dev-knowledge/model-runs/{candidate.id}/promotion",
            json={"target_stage": "candidate", "expected_version": candidate.version},
        )
        assert candidate_stage.status_code == 200, candidate_stage.text
        assert candidate_stage.json()["promotion_stage"] == "candidate"

        blocked = await client.post(
            f"/api/v1/dev-knowledge/model-runs/{candidate.id}/promotion",
            json={"target_stage": "approved", "expected_version": candidate_stage.json()["version"]},
        )
        assert blocked.status_code == 409

        approved = await client.post(
            f"/api/v1/dev-knowledge/model-runs/{candidate.id}/promotion",
            json={
                "target_stage": "approved",
                "expected_version": candidate_stage.json()["version"],
                "override_reason": "warn 来自客户端等级待复核，视觉无回退",
                "evidence_uri": "evidence://gate-test",
            },
        )
        assert approved.status_code == 200, approved.text
        assert approved.json()["promotion_stage"] == "approved"

        published = await client.post(
            f"/api/v1/dev-knowledge/model-runs/{candidate.id}/promotion",
            json={
                "target_stage": "published",
                "expected_version": approved.json()["version"],
                "evidence_uri": "evidence://gate-test",
            },
        )
        assert published.status_code == 200, published.text
        assert published.json()["promotion_stage"] == "published"
        assert published.json()["published_model_id"]

        models = (await db_session.execute(select(Model3D))).scalars().all()
        assert len(models) == 1
        model_hash = hashlib.sha256(
            (tmp_path / "gate-candidate.ply").read_bytes()
        ).hexdigest()
        assert models[0].metadata_json["model_run_uid"] == "gate-candidate"
        assert models[0].metadata_json["model_sha256"] == model_hash
        assert models[0].metadata_json["artifact_sha256"] == model_hash
        assert models[0].metadata_json["scale_known"] is False
        assert models[0].metadata_json["license_review_required"] is True
        assert models[0].metadata_json["input_artifact_sha256"] == ""
        assert published.json()["model_sha256"] == model_hash

        snapshot = await client.get(
            f"/api/v1/models/{published.json()['published_model_id']}/published"
        )
        assert snapshot.status_code == 200, snapshot.text
        assert snapshot.json()["published"]["version"] == 1

        card = await client.get(f"/api/v1/dev-knowledge/model-runs/{candidate.id}/model-card")
        assert card.status_code == 200, card.text
        markdown = card.json()["markdown"]
        assert "Model Card" in markdown
        assert "PSNR 24.5" in markdown
        assert f"模型 SHA256: `{model_hash}`" in markdown

        markdown_file = await client.get(
            f"/api/v1/dev-knowledge/model-runs/{candidate.id}/model-card",
            params={"format": "markdown"},
        )
        assert markdown_file.status_code == 200
        assert "attachment;" in markdown_file.headers["content-disposition"]
        assert "Model Card" in markdown_file.text

        manifest = await client.get(f"/api/v1/dev-knowledge/model-runs/{candidate.id}/manifest")
        assert manifest.status_code == 200
        assert manifest.json()["schema"] == "web3d-model-manifest/v1"
        assert manifest.json()["model"]["uid"] == "gate-candidate"

        provenance = await client.get(f"/api/v1/dev-knowledge/model-runs/{candidate.id}/provenance")
        assert provenance.status_code == 200
        graph = provenance.json()["@graph"]
        assert any(node.get("@id") == "web3d:model/gate-candidate" for node in graph)
        assert any(node.get("@type") == "prov:Activity" for node in graph)
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_promotion_requires_admin(client, db_session):
    run = DevModelRun(uid="gate-rbac", family_key="gate-rbac", status="completed")
    db_session.add(run)
    await db_session.commit()
    await db_session.refresh(run)
    app.dependency_overrides[get_current_user] = lambda: _user("editor")
    try:
        denied = await client.post(
            f"/api/v1/dev-knowledge/model-runs/{run.id}/promotion",
            json={"target_stage": "candidate"},
        )
        assert denied.status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_publish_helper_rejects_unapproved_run(db_session, tmp_path):
    _artifact(tmp_path, "not-approved", 10.0)
    run = DevModelRun(
        uid="not-approved", family_key="gate-family", status="completed",
        promotion_stage="experimental", snapshot_json=_artifact(tmp_path, "not-approved", 10.0),
    )
    db_session.add(run)
    await db_session.commit()
    with pytest.raises(ValueError, match="approved"):
        await model_promotion.publish_model_version(
            db_session, run, actor_id="promotion-user", models_dir=tmp_path,
        )

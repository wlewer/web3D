"""Capture passport: authenticated import, content idempotency and lineage."""
import json

import pytest
from sqlalchemy import select

from app.api.v1 import generation
from app.dependencies import get_current_user
from app.main import app
from app.models.orbit_capture import OrbitCaptureSession
from app.models.user import User


def _user(user_id="capture-user", role="admin"):
    user = User()
    user.id = user_id
    user.username = user_id
    user.role = role
    user.status = "active"
    return user


@pytest.mark.asyncio
async def test_import_creates_idempotent_capture_and_lineage(client, db_session, monkeypatch, tmp_path):
    monkeypatch.setattr(generation, "IMPORTS_DIR", tmp_path)
    app.dependency_overrides[get_current_user] = lambda: _user()
    files = [
        ("files", ("a.png", b"frame-a", "image/png")),
        ("files", ("b.png", b"frame-b", "image/png")),
    ]
    payload = {
        "meta": json.dumps({"trainCams": 18, "trainTiers": 4, "sceneId": "scene-1", "clientGrade": "T1"}),
        "poses": json.dumps({"images": [{"name": "a.png"}, {"name": "b.png"}]}),
        "capture_token": "token-test-1",
        "profile_id": "",
        "model_key": "dragon",
        "family_key": "dragon",
    }
    try:
        first = await client.post("/api/v1/generation/opensplat/import-frames", files=files, data=payload)
        assert first.status_code == 200, first.text
        first_data = first.json()["data"]
        assert first_data["captureSessionId"]
        assert first_data["artifactSha256"]

        second = await client.post("/api/v1/generation/opensplat/import-frames", files=files, data=payload)
        assert second.status_code == 200
        assert second.json()["data"]["uid"] == first_data["uid"]
        assert second.json()["data"]["captureSessionId"] == first_data["captureSessionId"]

        conflict = await client.post(
            "/api/v1/generation/opensplat/import-frames",
            files=[("files", ("c.png", b"different", "image/png")), ("files", ("d.png", b"content", "image/png"))],
            data=payload,
        )
        assert conflict.status_code == 409

        rows = (await db_session.execute(select(OrbitCaptureSession))).scalars().all()
        assert len(rows) == 1
        assert rows[0].family_key == "dragon"
        assert rows[0].grade == "T1"

        listed = await client.get("/api/v1/orbit-capture/sessions")
        assert listed.status_code == 200
        assert len(listed.json()["sessions"]) == 1

        detail = await client.get(f"/api/v1/orbit-capture/sessions/{first_data['captureSessionId']}")
        assert detail.status_code == 200
        assert detail.json()["import_uid"] == first_data["uid"]

        lineage = await client.get(f"/api/v1/orbit-capture/sessions/{first_data['captureSessionId']}/lineage")
        assert lineage.status_code == 200
        assert lineage.json()["models"] == []
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_capture_is_owner_isolated(client, db_session, monkeypatch, tmp_path):
    monkeypatch.setattr(generation, "IMPORTS_DIR", tmp_path)
    app.dependency_overrides[get_current_user] = lambda: _user("owner-a")
    try:
        created = await client.post(
            "/api/v1/generation/opensplat/import-frames",
            files=[("files", ("a.png", b"a", "image/png")), ("files", ("b.png", b"b", "image/png"))],
            data={"meta": "{}", "poses": json.dumps({"images": [{"name": "a.png"}]}), "model_key": "m1"},
        )
        assert created.status_code == 200, created.text
        session_id = created.json()["data"]["captureSessionId"]
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    app.dependency_overrides[get_current_user] = lambda: _user("owner-b", "editor")
    try:
        denied = await client.get(f"/api/v1/orbit-capture/sessions/{session_id}")
        assert denied.status_code == 404
        files = await client.get(f"/api/v1/generation/opensplat/imports/{created.json()['data']['uid']}")
        assert files.status_code == 404
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    # Legacy imports without a session row must still enforce the recorded owner.
    session_row = (await db_session.execute(select(OrbitCaptureSession))).scalars().first()
    await db_session.delete(session_row)
    await db_session.commit()

    app.dependency_overrides[get_current_user] = lambda: _user("owner-b", "editor")
    try:
        denied = await client.get(f"/api/v1/generation/opensplat/imports/{created.json()['data']['uid']}")
        assert denied.status_code == 404
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    app.dependency_overrides[get_current_user] = lambda: _user("owner-a")
    try:
        allowed = await client.get(f"/api/v1/generation/opensplat/imports/{created.json()['data']['uid']}")
        assert allowed.status_code == 200
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_import_rejects_reject_grade(client, db_session, monkeypatch, tmp_path):
    monkeypatch.setattr(generation, "IMPORTS_DIR", tmp_path)
    app.dependency_overrides[get_current_user] = lambda: _user()
    files = [
        ("files", ("a.png", b"frame-a", "image/png")),
        ("files", ("b.png", b"frame-b", "image/png")),
    ]
    payload = {
        "meta": json.dumps({"clientGrade": "reject", "clientBlockers": ["机位不足：8 < 18"]}),
        "capture_token": "reject-token-1",
    }
    try:
        denied = await client.post(
            "/api/v1/generation/opensplat/import-frames", files=files, data=payload
        )
        assert denied.status_code == 400, denied.text
        assert "reject" in denied.text
        rows = (await db_session.execute(select(OrbitCaptureSession))).scalars().all()
        assert rows == []
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_gpu_capabilities_commercial_96_threshold(client, monkeypatch):
    monkeypatch.setattr(generation, "_detect_gpu", lambda: {
        "available": True, "info": "NVIDIA RTX 4090, 24564 MiB", "backend": "nvidia-cuda",
    })
    ok = await client.get("/api/v1/generation/opensplat/gpu")
    assert ok.status_code == 200
    assert ok.json()["gpu_vram_mb"] == 24564
    assert ok.json()["commercial_96_supported"] is True

    monkeypatch.setattr(generation, "_detect_gpu", lambda: {
        "available": True, "info": "NVIDIA GTX 960M, 4096 MiB", "backend": "nvidia-cuda",
    })
    weak = await client.get("/api/v1/generation/opensplat/gpu")
    assert weak.json()["commercial_96_supported"] is False

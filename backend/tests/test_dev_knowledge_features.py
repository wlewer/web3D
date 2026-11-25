"""功能清单自动接入、幂等、资产门禁与决策修订的隔离测试。"""
from dataclasses import replace
from pathlib import Path
from urllib.parse import urlparse

import pytest
from sqlalchemy import select

from app.dependencies import get_current_user
from app.main import app
from app.models.dev_knowledge import DevAttempt, DevItem
from app.models.user import User
from app.services.dev_knowledge import stage_errors
from app.services.dev_knowledge_catalog import FEATURE_MANIFESTS
from app.services.dev_knowledge_features import (
    FeatureAsset, FeatureManifest, stable, sync_features,
)


def feature() -> FeatureManifest:
    return FeatureManifest(
        key="test-feature",
        title="测试功能",
        summary="验证功能自动闭环",
        project_key="test-feature-project",
        project_name="测试功能项目",
        route="/admin/test-feature",
        manifest_version="v1",
        tags=("前端", "工程规范"),
        required_assets=("frontend", "backend_api", "data_model", "test", "doc", "repo"),
        assets=(
            FeatureAsset("page", "功能页面", "frontend", "code", path="src/frontend/TestPage.tsx"),
            FeatureAsset("api", "功能接口", "backend_api", "code", path="backend/api/feature.py"),
            FeatureAsset("models", "功能数据表", "data_model", "code", path="backend/models/feature.py"),
            FeatureAsset("regression", "回归测试", "test", "test", path="tests/test_feature.py"),
            FeatureAsset("guide", "接入规范", "doc", "doc", path="docs/feature.md"),
            FeatureAsset("upstream", "官方实现", "repo", "repo", url="https://github.com/example/feature", relation_type="uses_plugin"),
        ),
        acceptance=("页面可访问", "正负对照通过"),
        verification=("隔离数据库测试", "真实页面验收"),
        prevention_rule="功能未接入清单不得合并",
        prevention_check="检查 required_assets 全部 linked",
    )


def test_builtin_manifests_resolve_real_assets_and_https_repositories():
    root = Path(__file__).resolve().parents[2]
    for definition in FEATURE_MANIFESTS.values():
        assert definition.route.startswith("/admin/")
        assert set(definition.required_assets) <= {asset.asset_kind for asset in definition.assets}
        for asset in definition.assets:
            if asset.path:
                target = root / asset.path
                assert target.is_file(), f"{definition.key}: {asset.path}"
                if asset.symbol:
                    source = target.read_text(encoding="utf-8")
                    for symbol in asset.symbol.split("/"):
                        assert symbol in source, f"{definition.key}: {asset.path} missing {symbol}"
            else:
                parsed = urlparse(asset.url)
                assert parsed.scheme == "https" and parsed.netloc == "github.com", asset.url


@pytest.mark.asyncio
async def test_feature_sync_is_idempotent_and_preserves_manual_history(db_session):
    definition = feature()
    first = await sync_features(db_session, [definition], "feature-sync")
    await db_session.commit()
    assert first["created"] == 1
    assert first["relations_added"] == 6
    assert first["features"][0]["missing_assets"] == []

    item = (await db_session.execute(
        select(DevItem).where(DevItem.feature_key == definition.key)
    )).scalar_one()
    assert item.id == stable("item:test-feature")
    assert item.stage == "scope"
    item.decision = "人工确认的技术决策"
    item.attempts.append(DevAttempt(item_id=item.id, sequence=1, approach="人工试错", outcome="failed"))
    await db_session.commit()

    second = await sync_features(db_session, [definition], "feature-sync")
    await db_session.commit()
    assert second["created"] == 0
    assert second["updated"] == 0
    assert second["unchanged"] == 1
    assert second["relations_added"] == 0
    await db_session.refresh(item, ["decision", "attempts", "relations"])
    assert item.decision == "人工确认的技术决策"
    assert len(item.attempts) == 1
    assert len(item.relations) == 6


@pytest.mark.asyncio
@pytest.mark.parametrize("asset_key", ["page", "api", "models", "regression", "guide", "upstream"])
async def test_missing_required_asset_blocks_feature_stage(db_session, monkeypatch, asset_key):
    definition = feature()
    monkeypatch.setitem(FEATURE_MANIFESTS, definition.key, definition)
    await sync_features(db_session, [definition], "feature-sync")
    await db_session.commit()
    item = (await db_session.execute(
        select(DevItem).where(DevItem.feature_key == definition.key)
    )).scalar_one()
    relation = next(row for row in item.relations if (row.metadata_json or {}).get("asset_key") == asset_key)
    await db_session.delete(relation)
    await db_session.commit()
    await db_session.refresh(item, ["relations"])
    errors = stage_errors(item, "decision")
    expected_kind = next(asset.asset_kind for asset in definition.assets if asset.key == asset_key)
    assert any(expected_kind in error for error in errors if "功能闭环资产关联不完整" in error)


@pytest.mark.asyncio
async def test_manifest_version_change_is_recorded_once(db_session):
    definition = feature()
    await sync_features(db_session, [definition], "feature-sync")
    await db_session.commit()
    changed = replace(definition, manifest_version="v2")
    result = await sync_features(db_session, [changed], "feature-sync")
    await db_session.commit()
    assert result["updated"] == 1
    item = (await db_session.execute(
        select(DevItem).where(DevItem.feature_key == definition.key)
    )).scalar_one()
    assert sum(row.event_type == "feature_manifest_changed" for row in item.activities) == 1
    assert all((row.metadata_json or {}).get("manifest_version") == "v2" for row in item.relations)
    again = await sync_features(db_session, [changed], "feature-sync")
    await db_session.commit()
    assert again["unchanged"] == 1
    assert sum(row.event_type == "feature_manifest_changed" for row in item.activities) == 1


def _user(role="admin"):
    user = User()
    user.id = "feature-test-user"
    user.username = "tester"
    user.role = role
    user.status = "active"
    return user


@pytest.mark.asyncio
async def test_feature_catalog_requires_auth_and_admin_for_sync(client):
    response = await client.get("/api/v1/dev-knowledge/features")
    assert response.status_code == 401
    app.dependency_overrides[get_current_user] = lambda: _user("editor")
    try:
        readable = await client.get("/api/v1/dev-knowledge/features")
        assert readable.status_code == 200
        forbidden = await client.post("/api/v1/dev-knowledge/features/sync", json={})
        assert forbidden.status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_user, None)
    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        unknown = await client.post("/api/v1/dev-knowledge/features/sync", json={"feature_keys": ["not-registered"]})
        assert unknown.status_code == 404
        synced = await client.post("/api/v1/dev-knowledge/features/sync", json={})
        assert synced.status_code == 200
        assert synced.json()["created"] == 2
        assert len(synced.json()["features"]) == 2
        by_feature = await client.get("/api/v1/dev-knowledge/items", params={"feature_key": "orbit-capture"})
        assert by_feature.status_code == 200
        assert len(by_feature.json()["items"]) == 1
        assert by_feature.json()["items"][0]["feature_key"] == "orbit-capture"
        other_feature = await client.get("/api/v1/dev-knowledge/items", params={"feature_key": "gaussian-generation"})
        assert len(other_feature.json()["items"]) == 1
        assert other_feature.json()["items"][0]["id"] != by_feature.json()["items"][0]["id"]
        again = await client.post("/api/v1/dev-knowledge/features/sync", json={})
        assert again.status_code == 200
        assert again.json()["created"] == 0
        assert again.json()["unchanged"] == 2
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_verified_decision_revision_requires_note_and_keeps_history(client):
    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        project_id = (await client.post("/api/v1/dev-knowledge/projects", json={"name": "决策修订项目"})).json()["id"]
        item_id = (await client.post("/api/v1/dev-knowledge/items", json={
            "project_id": project_id, "title": "已验证决策", "kind": "decision",
            "context": "背景", "acceptance_criteria": "口径",
        })).json()["id"]
        initialized = await client.patch(f"/api/v1/dev-knowledge/items/{item_id}", json={"decision": "旧决策"})
        assert initialized.status_code == 200
        current = await client.get(f"/api/v1/dev-knowledge/items/{item_id}")
        assert current.status_code == 200
        assert current.json()["context"] == "背景"
        assert current.json()["decision"] == "旧决策"
        attempt = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/attempts", json={
            "approach": "验证旧决策", "outcome": "succeeded",
        })
        assert attempt.status_code == 201, attempt.json()
        moved = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={"stage": "verify"})
        assert moved.status_code == 200, moved.json()
        blocked = await client.patch(f"/api/v1/dev-knowledge/items/{item_id}", json={"decision": "新决策"})
        assert blocked.status_code == 422
        revised = await client.patch(f"/api/v1/dev-knowledge/items/{item_id}", json={
            "decision": "新决策", "change_note": "回归发现旧决策不满足边界",
        })
        assert revised.status_code == 200
        activity = next(row for row in reversed(revised.json()["activities"]) if row["event_type"] == "decision_revised")
        assert activity["detail"]["before_decision"] == "旧决策"
        assert activity["detail"]["after_decision"] == "新决策"
        assert activity["detail"]["note"] == "回归发现旧决策不满足边界"
    finally:
        app.dependency_overrides.pop(get_current_user, None)

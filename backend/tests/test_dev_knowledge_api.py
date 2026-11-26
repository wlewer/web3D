"""开发经验闭环 API：项目/标签、试错、证据门禁、关联、审计与权限。"""
import pytest
from sqlalchemy import select

from app.dependencies import get_current_user
from app.main import app
from app.models.audit_log import AuditLog
from app.models.user import User


def _user(role="admin"):
    user = User()
    user.id = "devkb-test-user"
    user.username = "tester"
    user.role = role
    user.status = "active"
    return user


@pytest.mark.asyncio
async def test_write_requires_authentication(client):
    response = await client.post("/api/v1/dev-knowledge/projects", json={"name": "测试项目"})
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_editor_cannot_write(client):
    app.dependency_overrides[get_current_user] = lambda: _user("editor")
    try:
        response = await client.post("/api/v1/dev-knowledge/projects", json={"name": "测试项目"})
        assert response.status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_project_tag_and_closed_loop_gates(client, db_session):
    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        project = await client.post("/api/v1/dev-knowledge/projects", json={
            "name": "录制与生成高斯", "key": "orbit-gaussian", "description": "历史闭环"
        })
        assert project.status_code == 201
        project_id = project.json()["id"]

        tag = await client.post(f"/api/v1/dev-knowledge/projects/{project_id}/tags", json={
            "name": "4DGS", "color": "purple"
        })
        assert tag.status_code == 201
        tag_id = tag.json()["id"]

        item = await client.post("/api/v1/dev-knowledge/items", json={
            "project_id": project_id, "title": "有效运动时长门禁", "kind": "decision",
            "context": "过滤静止片段", "acceptance_criteria": "有效运动不少于 2 秒",
            "tag_ids": [tag_id]
        })
        assert item.status_code == 201
        item_id = item.json()["id"]
        assert item.json()["public_id"].startswith("KB-")

        blocked = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={"stage": "verify"})
        assert blocked.status_code == 422
        assert len(blocked.json()["detail"]["errors"]) >= 2

        await client.post(f"/api/v1/dev-knowledge/items/{item_id}/attempts", json={
            "approach": "按视频总时长筛选", "outcome": "failed",
            "observation": "长视频仍可能全程静止"
        })
        patched = await client.patch(f"/api/v1/dev-knowledge/items/{item_id}", json={
            "decision": "改用骨架关节位移计算有效运动",
            "verification_plan": "静止负对照必须拒绝，真实运动正对照必须通过"
        })
        assert patched.status_code == 200

        verify = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={"stage": "verify"})
        assert verify.status_code == 200

        await client.post(f"/api/v1/dev-knowledge/items/{item_id}/evidence", json={
            "title": "真实 Robot 片段", "kind": "metric", "result": "passed",
            "summary": "有效运动 3.1 秒"
        })
        await client.post(f"/api/v1/dev-knowledge/items/{item_id}/evidence", json={
            "title": "静止负对照", "kind": "test", "result": "failed",
            "summary": "0.2 秒，正确拒绝"
        })
        document_evidence = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/evidence", json={
            "title": "训练素材技术规范", "kind": "document", "result": "passed",
            "summary": "前后端技术文档证据契约一致"
        })
        assert document_evidence.status_code == 201
        await client.post(f"/api/v1/dev-knowledge/items/{item_id}/relations", json={
            "title": "4DGS 官方仓库", "relation_type": "uses_plugin", "target_type": "repo",
            "url": "https://github.com/example/4dgs"
        })
        await client.patch(f"/api/v1/dev-knowledge/items/{item_id}", json={
            "prevention_rule": "有效运动与时长的门禁必须同时提供正负对照"
        })

        reuse_blocked = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={"stage": "reuse"})
        assert reuse_blocked.status_code == 200
        detail = reuse_blocked.json()
        assert detail["stage"] == "reuse"
        assert detail["completion"] == 100
        assert len(detail["attempts"]) == 1
        assert len(detail["evidence"]) == 3
        assert any(row["kind"] == "document" and row["result"] == "passed" for row in detail["evidence"])
        assert len(detail["relations"]) == 1
        assert any(event["event_type"] == "stage_changed" for event in detail["activities"])

        filtered = await client.get("/api/v1/dev-knowledge/items", params={"project_id": project_id, "tag_id": tag_id})
        assert filtered.status_code == 200
        assert [row["id"] for row in filtered.json()["items"]] == [item_id]

        audits = (await db_session.execute(select(AuditLog).where(
            AuditLog.target_type == "dev_knowledge"
        ))).scalars().all()
        assert any(row.action == "stage_change" for row in audits)
        assert all(isinstance(row.detail, str) for row in audits)
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_reuse_requires_passed_evidence_and_backward_note(client):
    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        project_id = (await client.post("/api/v1/dev-knowledge/projects", json={"name": "门禁项目"})).json()["id"]
        item_id = (await client.post("/api/v1/dev-knowledge/items", json={
            "project_id": project_id, "title": "未验证规范", "kind": "standard",
            "context": "目标", "acceptance_criteria": "口径", "decision": "决策"
        })).json()["id"]
        await client.post(f"/api/v1/dev-knowledge/items/{item_id}/attempts", json={
            "approach": "检查实现", "outcome": "succeeded"
        })
        await client.patch(f"/api/v1/dev-knowledge/items/{item_id}", json={"decision": "采用统一门禁"})
        verify = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={"stage": "verify"})
        assert verify.status_code == 200, verify.json()
        await client.patch(f"/api/v1/dev-knowledge/items/{item_id}", json={
            "verification_plan": "运行测试", "prevention_rule": "失败必须阻断"
        })
        blocked = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={"stage": "reuse"})
        assert blocked.status_code == 422
        assert any("通过" in error for error in blocked.json()["detail"]["errors"])
        backward = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={"stage": "decision"})
        assert backward.status_code == 422
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_duplicate_project_key_and_tag_are_rejected(client, db_session):
    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        first = await client.post("/api/v1/dev-knowledge/projects", json={"name": "项目A", "key": "same"})
        assert first.status_code == 201
        await db_session.commit()
        duplicate = await client.post("/api/v1/dev-knowledge/projects", json={"name": "项目B", "key": "same"})
        assert duplicate.status_code == 409
        project_id = first.json()["id"]
        await client.post(f"/api/v1/dev-knowledge/projects/{project_id}/tags", json={"name": "重复标签"})
        await db_session.commit()
        duplicate_tag = await client.post(f"/api/v1/dev-knowledge/projects/{project_id}/tags", json={"name": "重复标签"})
        assert duplicate_tag.status_code == 409
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_external_relation_version_conflict_and_project_isolation(client):
    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        first_id = (await client.post("/api/v1/dev-knowledge/projects", json={"name": "隔离项目A"})).json()["id"]
        second_id = (await client.post("/api/v1/dev-knowledge/projects", json={"name": "隔离项目B"})).json()["id"]
        tag_id = (await client.post(f"/api/v1/dev-knowledge/projects/{second_id}/tags", json={"name": "他项目标签"})).json()["id"]
        blocked = await client.post("/api/v1/dev-knowledge/items", json={
            "project_id": first_id, "title": "跨项目标签必须拒绝", "tag_ids": [tag_id]
        })
        assert blocked.status_code == 422

        item_id = (await client.post("/api/v1/dev-knowledge/items", json={
            "project_id": first_id, "title": "关联与版本", "context": "背景", "acceptance_criteria": "口径"
        })).json()["id"]
        relation = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/relations", json={
            "title": "外部技术资料", "relation_type": "relates_to", "target_type": "external",
            "url": "https://example.com/technical-notes"
        })
        assert relation.status_code == 201

        stale = await client.patch(f"/api/v1/dev-knowledge/items/{item_id}", json={
            "summary": "旧版本写入", "expected_version": 1
        })
        assert stale.status_code == 409
        current = await client.get(f"/api/v1/dev-knowledge/items/{item_id}")
        assert current.json()["summary"] == ""

        await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={"stage": "decision"})
        backward = await client.post(f"/api/v1/dev-knowledge/items/{item_id}/stage", json={
            "stage": "scope", "note": "验收口径需要重新确认"
        })
        assert backward.status_code == 200
        assert backward.json()["activities"][-1]["detail"]["note"] == "验收口径需要重新确认"
    finally:
        app.dependency_overrides.pop(get_current_user, None)

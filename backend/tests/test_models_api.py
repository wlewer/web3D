"""
3D Model API Tests
Covers public listing (no auth) and protected endpoints.
"""
import pytest


@pytest.mark.asyncio
async def test_list_models_unauthorized(client):
    """
    Test that the protected model list endpoint returns 401 without authentication.
    """
    response = await client.get("/api/v1/models/")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_list_public_models_no_auth(client):
    """
    Test that the public models endpoint is accessible without authentication.
    """
    response = await client.get("/api/v1/models/public")
    assert response.status_code == 200

    data = response.json()
    assert "data" in data
    assert "total" in data
    assert "page" in data
    assert "page_size" in data
    assert "total_pages" in data


@pytest.mark.asyncio
async def test_get_homepage_models_no_auth(client):
    """
    Test that the homepage models endpoint is accessible without authentication.
    """
    response = await client.get("/api/v1/models/homepage")
    assert response.status_code == 200

    data = response.json()
    assert "data" in data
    assert "total" in data


@pytest.mark.asyncio
async def test_get_homepage_version_no_auth(client):
    """
    Test that the homepage version endpoint is accessible without authentication.
    """
    response = await client.get("/api/v1/models/homepage/version")
    assert response.status_code == 200

    data = response.json()
    assert "version" in data
    assert isinstance(data["version"], int)


@pytest.mark.asyncio
async def test_delete_model_cascades_convert_tasks(db_session):
    """删除模型必须级联清理 convert_tasks（否则孤儿任务永远 running → 巡检报僵尸）。"""
    from sqlalchemy import text
    from app.api.v1.models import _cascade_convert_tasks
    from app.models.convert_task import ConvertTask

    db_session.add_all([
        ConvertTask(id="t-a", file_name="a.ply", source_format="ply", target_format="lod-sog",
                    status="completed", progress=100, task_id="auto-lod-a", model_id="m-1"),
        ConvertTask(id="t-b", file_name="b.ply", source_format="ply", target_format="lod-sog",
                    status="failed", progress=0, task_id="auto-lod-b", model_id="m-1"),
        ConvertTask(id="t-c", file_name="c.ply", source_format="ply", target_format="lod-sog",
                    status="completed", progress=100, task_id="auto-lod-c", model_id="m-2"),
    ])
    await db_session.commit()

    n, canceled = await _cascade_convert_tasks(db_session, "m-1")
    await db_session.commit()
    assert (n, canceled) == (2, 0)
    rest = [r[0] for r in (await db_session.execute(text("SELECT model_id FROM convert_tasks"))).fetchall()]
    assert rest == ["m-2"], "只应清理目标模型的任务，别误删其它模型"

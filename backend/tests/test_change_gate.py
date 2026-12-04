"""Change Gate 投影/API：幂等、缺失、越界、无仓库降级。"""
import json
import subprocess
from pathlib import Path

import pytest

from app.dependencies import get_current_user
from app.main import app
from app.models.user import User
from app.services import change_gate


def _user(role="admin"):
    user = User()
    user.id = "gate-test-user"
    user.username = "tester"
    user.role = role
    user.status = "active"
    return user


def _write(path: Path, value: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def _manifest(change_id="CG-20261128-A1B2C3", **overrides):
    value = {
        "version": 1,
        "id": change_id,
        "title": "自测变更",
        "tier": "L1",
        "status": "closed",
        "owner": "tester",
        "scope": {"files": ["src/demo.txt"]},
        "gates": ["typecheck"],
        "baseCommit": "abc",
        "headCommit": "def",
    }
    value.update(overrides)
    return value


def _evidence(change_id="CG-20261128-A1B2C3", exit_code=0):
    return {
        "version": 1,
        "changeId": change_id,
        "tier": "L1",
        "headCommit": "def",
        "commands": [{"id": "typecheck", "cmd": "npm run typecheck", "exit": exit_code, "ms": 1}],
        "checks": [{"id": "typecheck", "required": True, "status": "pass" if exit_code == 0 else "fail"}],
        "filesHash": {"src/demo.txt": "sha256:abc"},
    }


@pytest.fixture()
def gate_env(tmp_path, monkeypatch):
    db = tmp_path / "gate.db"
    db.touch()
    work = tmp_path / ".change-gate"
    monkeypatch.setenv("CHANGE_GATE_DB", str(db))
    monkeypatch.setenv("CHANGE_GATE_ROOT", str(tmp_path))
    monkeypatch.setenv("CHANGE_GATE_WORKDIR", str(work))
    change_gate.reset_for_tests()
    yield tmp_path, work
    change_gate.reset_for_tests()


def test_sync_idempotent_missing_and_scope_guard(gate_env):
    root, work = gate_env
    _write(work / "changes" / "CG-20261128-A1B2C3" / "manifest.json", _manifest())
    _write(work / "evidence" / "CG-20261128-A1B2C3.json", _evidence())

    first = change_gate.sync()
    assert first["ok"] and first["inserted"] == 1 and first["updated"] == 0
    second = change_gate.sync()
    assert second["unchanged"] == 1 and second["inserted"] == 0

    page = change_gate.list_changes()
    assert page["total"] == 1
    row = page["items"][0]
    assert row["tier"] == "L1" and row["evidence_status"] == "pass"
    assert row["gates"] == ["typecheck"]

    detail = change_gate.get_change("CG-20261128-A1B2C3")
    assert detail and detail["manifest"]["title"] == "自测变更"
    assert 1 <= len(detail["events"]) <= 3

    _write(work / "changes" / "CG-20261128-A1B2C3" / "manifest.json", _manifest(title="改名"))
    third = change_gate.sync()
    assert third["updated"] == 1
    assert change_gate.get_change("CG-20261128-A1B2C3")["title"] == "改名"

    # 范围越界必须被拒，且不影响其他单
    _write(work / "changes" / "CG-20261128-B2C3D4" / "manifest.json",
           _manifest(change_id="CG-20261128-B2C3D4", scope={"files": ["../evil.txt"]}))
    fourth = change_gate.sync()
    assert any(item["error"] == "path_traversal" for item in fourth["errors"])

    # 文件消失：不删投影，标 source_missing
    import shutil
    shutil.rmtree(work / "changes" / "CG-20261128-A1B2C3")
    fifth = change_gate.sync()
    assert fifth["source_missing"] == 1
    row = change_gate.get_change("CG-20261128-A1B2C3")
    assert row and row["source_missing"] is True


def test_no_workspace_is_skipped(gate_env):
    _root, work = gate_env
    import shutil
    shutil.rmtree(work, ignore_errors=True)
    result = change_gate.sync()
    assert result["ok"] and result["skipped"] is True
    assert result["reason"] == "workspace_not_found"


def test_audit_detects_failed_stale_and_drift(gate_env):
    root, work = gate_env

    def git(*args):
        subprocess.run(["git", *args], cwd=root, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if args[0] in ("init", "config", "add"):
            return ""
        return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root).decode().strip()

    (root / "src").mkdir(parents=True, exist_ok=True)
    (root / "config").mkdir(exist_ok=True)
    (root / "config" / "change-gate.json").write_text(json.dumps({
        "scopeIgnore": [".change-gate/**"],
        "openTooLongHours": {"L1": 72, "L2": 168, "L3": 168},
    }), encoding="utf-8")
    (root / "src" / "a.txt").write_text("a1\n", encoding="utf-8")
    (root / "src" / "b.txt").write_text("b1\n", encoding="utf-8")
    git("init")
    git("config", "user.name", "Gate Test")
    git("config", "user.email", "gate@example.invalid")
    git("add", ".")
    base = git("commit", "-m", "base")

    (root / "src" / "a.txt").write_text("a2\n", encoding="utf-8")
    (root / "src" / "b.txt").write_text("b2\n", encoding="utf-8")
    git("add", ".")
    head = git("commit", "-m", "change")
    a_hash = change_gate._file_hash(root, "src/a.txt")

    # 1) closed 但范围外改了 b → scope_drift
    _write(work / "changes" / "CG-20261128-D1D1D1" / "manifest.json",
           _manifest(change_id="CG-20261128-D1D1D1", tier="L2", status="closed",
                     baseCommit=base, headCommit=head,
                     scope={"files": ["src/a.txt"]},
                     review={"reviewer": "reviewer-bot", "verdict": "pass"}))
    _write(work / "evidence" / "CG-20261128-D1D1D1.json",
           _evidence(change_id="CG-20261128-D1D1D1", exit_code=0))
    evidence = _evidence(change_id="CG-20261128-D1D1D1", exit_code=0)
    evidence["headCommit"] = head
    evidence["filesHash"] = {"src/a.txt": a_hash}
    _write(work / "evidence" / "CG-20261128-D1D1D1.json", evidence)

    # 2) review 状态但 evidence 停在 base → stale_evidence
    _write(work / "changes" / "CG-20261128-E2E2E2" / "manifest.json",
           _manifest(change_id="CG-20261128-E2E2E2", status="review",
                     baseCommit=base, headCommit=base, scope={"files": ["src/a.txt"]}))
    stale = _evidence(change_id="CG-20261128-E2E2E2", exit_code=0)
    stale["headCommit"] = base
    stale["filesHash"] = {"src/a.txt": a_hash}
    _write(work / "evidence" / "CG-20261128-E2E2E2.json", stale)

    # 3) required 失败
    _write(work / "changes" / "CG-20261128-F3F3F3" / "manifest.json",
           _manifest(change_id="CG-20261128-F3F3F3", status="blocked",
                     baseCommit=base, headCommit=head, scope={"files": ["src/a.txt"]}))
    _write(work / "evidence" / "CG-20261128-F3F3F3.json",
           _evidence(change_id="CG-20261128-F3F3F3", exit_code=1))

    assert change_gate.sync(root=root)["inserted"] == 3
    report = change_gate.audit(root=root)
    codes = report["counts"]
    assert codes.get("scope_drift", 0) >= 1
    assert codes.get("stale_evidence", 0) >= 1
    assert codes.get("verify_failed") == 1
    assert report["clean"] is False
    assert report["coverage"]["checked"] >= 2
    assert report["coverage"]["with_gate"] == 0
    summary = change_gate.summary()
    assert summary["audit_fail"] >= 1
    assert summary["coverage"]["checked"] >= 2


@pytest.mark.asyncio
async def test_api_list_detail_summary_and_sync(client, gate_env):
    _root, work = gate_env
    _write(work / "changes" / "CG-20261128-A1B2C3" / "manifest.json", _manifest())
    _write(work / "evidence" / "CG-20261128-A1B2C3.json", _evidence())
    unauth = await client.get("/api/v1/system/change-gate/changes")
    assert unauth.status_code == 401
    app.dependency_overrides[get_current_user] = lambda: _user("admin")
    try:
        synced = await client.post("/api/v1/system/change-gate/sync", json={"dry_run": False})
        assert synced.status_code == 200
        assert synced.json()["inserted"] == 1

        listed = await client.get("/api/v1/system/change-gate/changes")
        assert listed.status_code == 200
        assert listed.json()["total"] == 1

        detail = await client.get("/api/v1/system/change-gate/changes/CG-20261128-A1B2C3")
        assert detail.status_code == 200
        assert detail.json()["events"]

        summary = await client.get("/api/v1/system/change-gate/summary")
        assert summary.status_code == 200
        assert summary.json()["total"] == 1

        missing = await client.get("/api/v1/system/change-gate/changes/CG-20261128-ZZZZZZ")
        assert missing.status_code == 404
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_sync_requires_admin(client, gate_env):
    app.dependency_overrides[get_current_user] = lambda: _user("editor")
    try:
        response = await client.post("/api/v1/system/change-gate/sync", json={})
        assert response.status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_user, None)


def test_health_plugin_reports_failed(gate_env):
    root, work = gate_env
    _write(work / "changes" / "CG-20261128-F3F3F3" / "manifest.json",
           _manifest(change_id="CG-20261128-F3F3F3", status="blocked",
                     scope={"files": ["src/demo.txt"]}))
    _write(work / "evidence" / "CG-20261128-F3F3F3.json",
           _evidence(change_id="CG-20261128-F3F3F3", exit_code=1))
    change_gate.sync()
    change_gate.audit()
    from app.services.health_plugins.change_gate import check_change_gate
    issues = check_change_gate(None)
    assert any(item["kind"] == "change_gate_failed" for item in issues)
    assert all(item.get("severity") in ("high", "medium", "low") for item in issues)


def test_ops_handlers_are_registered_and_wrapped(monkeypatch):
    from app.services import ops_center

    assert "change_gate_sync" in ops_center.HANDLERS
    assert "change_gate_audit" in ops_center.HANDLERS
    seeds = {row[0] for row in ops_center._SEED_TASKS}
    assert {"change_gate_sync", "change_gate_audit"} <= seeds

    monkeypatch.setattr(change_gate, "sync", lambda **kwargs: {"ok": True, "skipped": True})
    assert ops_center.HANDLERS["change_gate_sync"][1]({})["skipped"] is True

    monkeypatch.setattr(change_gate, "audit", lambda **kwargs: {"ok": True, "clean": False, "counts": {"x": 1}})
    assert ops_center.HANDLERS["change_gate_audit"][1]({})["clean"] is False

    monkeypatch.setattr(change_gate, "sync", lambda **kwargs: {"ok": False, "error": "db_missing"})
    with pytest.raises(RuntimeError):
        ops_center.HANDLERS["change_gate_sync"][1]({})


def test_ops_seed_contains_change_gate(tmp_path, monkeypatch):
    from app.services import ops_center

    db = tmp_path / "ops.db"
    db.touch()
    monkeypatch.setattr(ops_center, "DB", db)
    monkeypatch.setattr(ops_center, "TASK_LOG_DIR", tmp_path / "tasks")
    monkeypatch.setattr(ops_center, "_inited", False)
    assert ops_center.init() is True
    codes = {row["code"] for row in ops_center.list_tasks()}
    assert {"change_gate_sync", "change_gate_audit"} <= codes

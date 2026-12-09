"""历史种子的字段契约、稳定 ID、增量保护与阶段门禁。"""
import importlib.util
from pathlib import Path

import pytest
from sqlalchemy import select

from app.models.dev_knowledge import DevAttempt, DevEvidence, DevItem, DevProject
from app.services.dev_knowledge import STAGES, stage_errors
from app.services.dev_knowledge_catalog import FEATURE_MANIFESTS
from app.services.dev_knowledge_features import sync_features


SPEC = importlib.util.spec_from_file_location(
    "seed_dev_knowledge_gaussian",
    Path(__file__).resolve().parents[1] / "database" / "migrations" / "seed_dev_knowledge_gaussian.py",
)
seed = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(seed)

# orbit-capture 闭环 relation 数 = catalog 资产 relation + 闭环记录自身 relations（勿硬编码，挂载新资产自动适配）
EXPECTED_ORBIT_RELATIONS = len(FEATURE_MANIFESTS["orbit-capture"].assets) + len(seed.ORBIT_FEATURE_CLOSURE["relations"])

MODULE_SPEC = importlib.util.spec_from_file_location(
    "seed_dev_knowledge_module",
    Path(__file__).resolve().parents[1] / "database" / "migrations" / "seed_dev_knowledge_module.py",
)
module_seed = importlib.util.module_from_spec(MODULE_SPEC)
MODULE_SPEC.loader.exec_module(module_seed)


def assert_seed_gate(source, data):
    item = DevItem(
        id=source.stable(f"item:{data['key']}"),
        title=data["title"],
        kind=data["kind"],
        stage="scope",
        context=data["context"],
        acceptance_criteria=data.get("acceptance_criteria", data.get("acceptance")),
        failure_facts=data.get("failure_facts", data.get("failure")),
        root_cause=data.get("root_cause", ""),
        decision=data["decision"],
        verification_plan=data["verification_plan"],
        prevention_rule=data["prevention_rule"],
        attempts=[DevAttempt(approach=row["approach"], outcome=row["outcome"]) for row in data["attempts"]],
        evidence=[DevEvidence(title=row["title"], kind=row["kind"], result=row["result"]) for row in data["evidence"]],
        relations=[], comments=[], activities=[],
    )
    assert stage_errors(item, data["stage"]) == [], f"{data['key']}: {stage_errors(item, data['stage'])}"


def test_seed_records_have_unique_ids_and_complete_field_contract():
    keys = [row["key"] for row in seed.RECORDS]
    ids = [seed.stable(f"item:{key}") for key in keys]
    assert len(keys) == len(set(keys))
    assert len(ids) == len(set(ids))
    assert len(seed.RECORDS) >= 41
    required = {
        "orbit-user-persistence", "ztx-work-binding", "4d-full-dome-and-fullscreen",
        "official-review-buildable-prs", "engine-upgrade-quality-gate",
        "stage-jobs-state-not-executor", "browser-video-encoding",
        "capture-preflight-1080p", "capture-quality-audit-five-fixes",
        "capture-quality-audit-lifecycle",
    }
    assert required <= set(keys)
    for row in seed.RECORDS:
        assert {"context", "acceptance_criteria", "decision", "verification_plan", "prevention_rule"} <= row.keys()
        assert row["stage"] in STAGES
        assert row["tags"]


def test_capture_lifecycle_contains_thumbnail_cancellation_history():
    row = next(item for item in seed.RECORDS if item["key"] == "capture-quality-audit-lifecycle")
    assert len(row["attempts"]) == 14
    assert len(row["evidence"]) == 8
    assert any(
        ("缩略图" in item["approach"] or "canvas.toBlob" in item["observation"])
        and item["outcome"] == "failed"
        for item in row["attempts"]
    )
    assert any("缩略图编码接入" in item["approach"] and item["outcome"] == "succeeded" for item in row["attempts"])
    assert any(item["title"] == "缩略图永不返回取消负向回归" and item["result"] == "passed" for item in row["evidence"])
    assert any(item["title"] == "历史种子增量保护与真实库幂等" and item["result"] == "passed" for item in row["evidence"])
    assert any(item["title"] == "最终前端全量复跑与构建" and item["result"] == "passed" for item in row["evidence"])
    assert "缩略图 toBlob" in row["failure_facts"]
    assert "历史种子对既有记录直接跳过" in row["failure_facts"]


@pytest.mark.asyncio
async def test_incremental_seed_only_appends_missing_children_and_is_idempotent(db_session):
    project = DevProject(id=seed.stable("test-project"), key="incremental-seed-test", name="增量测试")
    db_session.add(project)
    await db_session.flush()
    item_id = seed.stable("item:incremental-seed-test")
    item = DevItem(
        id=item_id, project_id=project.id, title="人工修订标题", summary="人工摘要",
        kind="postmortem", priority="P0", stage="verify", owner="human",
        context="人工背景", acceptance_criteria="人工验收", failure_facts="人工失败事实",
        root_cause="人工根因", decision="人工最终决策", verification_plan="人工验证计划",
        prevention_rule="人工防范规则", created_by="human",
        attempts=[], evidence=[], relations=[], comments=[], activities=[],
    )
    old_attempt = DevAttempt(
        id=seed.stable("incremental-seed-test:attempt:1"), item_id=item_id, sequence=7,
        approach="既有尝试", outcome="failed", observation="人工观察", created_by="human",
    )
    item.attempts.append(old_attempt)
    db_session.add(item)
    await db_session.flush()
    data = {
        "key": "incremental-seed-test", "title": "种子标题不得覆盖", "provenance": "测试来源",
        "attempts": [
            seed.attempt("既有尝试", "failed", "不得覆盖人工观察"),
            seed.attempt("新增尝试", "succeeded", "追加成功"),
        ],
        "evidence": [seed.evidence("新增证据", "test", "passed", "覆盖验收")],
        "relations": [],
    }

    assert await seed.append_missing_history(db_session, item_id, data) == 3
    assert await seed.append_missing_history(db_session, item_id, data) == 0
    loaded = await seed.load_item(db_session, item_id)
    assert loaded.title == "人工修订标题"
    assert loaded.decision == "人工最终决策"
    assert loaded.failure_facts == "人工失败事实"
    assert len(loaded.attempts) == 2
    assert [child.sequence for child in loaded.attempts] == [7, 8]
    assert loaded.attempts[0].observation == "人工观察"
    assert loaded.attempts[1].approach == "新增尝试"
    assert [child.title for child in loaded.evidence] == ["新增证据"]
    assert len(loaded.comments) == 1
    assert stage_errors(loaded, "verify") == []


@pytest.mark.asyncio
async def test_orbit_feature_closure_imports_real_history_once(db_session):
    await sync_features(db_session, [FEATURE_MANIFESTS["orbit-capture"]], "feature-test")
    project = (await db_session.execute(
        select(DevProject).where(DevProject.key == "orbit-gaussian")
    )).scalar_one()
    for key in ("capture-preflight-1080p", "capture-quality-audit-five-fixes", "capture-quality-audit-lifecycle"):
        db_session.add(DevItem(
            id=seed.stable(f"item:{key}"), project_id=project.id,
            title=key, kind="postmortem", context="背景", acceptance_criteria="口径",
        ))
    await db_session.flush()
    row = (await db_session.execute(
        select(DevItem).where(DevItem.feature_key == "orbit-capture")
    )).scalar_one()
    original_title = row.title
    original_context = row.context

    assert await seed.seed_orbit_feature_closure(db_session, project) is True
    loaded = await seed.load_item(db_session, row.id)
    assert loaded.stage == "verify"
    assert loaded.decision == seed.ORBIT_FEATURE_CLOSURE["decision"]
    assert loaded.title == original_title
    assert loaded.context == original_context
    assert len(loaded.attempts) == 5
    assert len(loaded.evidence) == 5
    assert sum(item.result == "passed" for item in loaded.evidence) == 4
    assert any(item.result == "inconclusive" and "4D" in item.title for item in loaded.evidence)
    assert len(loaded.relations) == EXPECTED_ORBIT_RELATIONS  # 动态推导（orbit-capture 资产数，挂载新资产自动适配）
    assert stage_errors(loaded, "verify") == []
    assert await seed.seed_orbit_feature_closure(db_session, project) is False
    await db_session.refresh(loaded, ["attempts", "evidence", "relations"])
    assert len(loaded.attempts) == 5
    assert len(loaded.evidence) == 5
    assert len(loaded.relations) == EXPECTED_ORBIT_RELATIONS


@pytest.mark.asyncio
async def test_orbit_feature_closure_does_not_override_human_decision_or_stage(db_session):
    await sync_features(db_session, [FEATURE_MANIFESTS["orbit-capture"]], "feature-test")
    project = (await db_session.execute(
        select(DevProject).where(DevProject.key == "orbit-gaussian")
    )).scalar_one()
    for key in ("capture-preflight-1080p", "capture-quality-audit-five-fixes", "capture-quality-audit-lifecycle"):
        db_session.add(DevItem(
            id=seed.stable(f"item:{key}"), project_id=project.id,
            title=key, kind="postmortem", context="背景", acceptance_criteria="口径",
        ))
    row = (await db_session.execute(
        select(DevItem).where(DevItem.feature_key == "orbit-capture")
    )).scalar_one()
    row.title = "人工修订标题"
    row.decision = "人工确认决策"
    row.owner = "human"
    await db_session.flush()

    assert await seed.seed_orbit_feature_closure(db_session, project) is True
    loaded = await seed.load_item(db_session, row.id)
    assert loaded.stage == "scope"
    assert loaded.title == "人工修订标题"
    assert loaded.decision == "人工确认决策"
    assert loaded.owner == "human"
    assert len(loaded.attempts) == 5


def test_every_seed_stage_passes_the_real_server_gate():
    for data in seed.RECORDS:
        assert_seed_gate(seed, data)


def test_module_history_is_stable_complete_and_passes_real_gate():
    keys = [row["key"] for row in module_seed.RECORDS]
    ids = [module_seed.stable(f"item:{key}") for key in keys]
    assert keys == [
        "platform-architecture",
        "delivery-and-rollback",
        "delivery-evidence-and-repeat-mistakes",
        "feature-closure-auto-integration",
    ]
    assert len(ids) == len(set(ids))
    final = module_seed.RECORDS[-1]
    previous = module_seed.RECORDS[2]
    assert final["failure_facts"] and final["root_cause"]
    assert final["prevention_rule"] and final["prevention_check"]
    assert len(final["attempts"]) >= 18
    assert {row["approach"] for row in final["attempts"]} >= {
        "仅在 feature 深链中设置 selectedId",
        "按 tr 总数和 tr:first-child 操作清单",
        "用 !querySelector 判断录制模型弹窗关闭",
        "点击函数在模板字符串中写单层 \\s",
        "审计 SQL 假设 public_id 是数据库列",
        "把长逐项审计脚本内联进 Bash heredoc",
        "将长审计落盘为独立 Python 脚本后执行并保留 JSON",
        "未先确认测试解释器、工作目录与日志编码",
        "按既往日志锁定 .venv312 并用独立 UTF-8 脚本核对种子",
        "补记：仅以资产数量判断自动功能任务已闭环",
        "补记：把真实录制历史幂等汇总到功能任务",
        "补记：用 replace_all 替换通用 dispose 尾锚点",
        "补记：补全新库部署顺序与人工字段保护回归",
    }
    assert any(row["title"] == "推送后需求逐项审计" and row["result"] == "passed" for row in final["evidence"])
    assert any(row["title"] == "真实库模块史册追加与幂等" and row["result"] == "passed" for row in final["evidence"])
    assert any(row["title"] == "自动功能任务真实库闭环" and row["result"] == "passed" for row in final["evidence"])
    assert any(row["title"] == "当前完成审计与浏览器边界" and row["result"] == "inconclusive" for row in final["evidence"])
    assert any(row["approach"] == "补记：纠正业务徽标遮挡根因" for row in previous["attempts"])
    screenshot = [row for row in previous["evidence"] if row["kind"] == "screenshot"]
    assert any(row["title"] == "最终列表纯视觉截图" and row["result"] == "passed" for row in screenshot)
    assert any(row["title"] == "最终列表纯视觉截图" and row["result"] == "inconclusive" for row in screenshot)
    assert {row["target_item_id"] for row in previous["relations"] if row["target_type"] == "item"} == {
        module_seed.stable("item:platform-architecture"),
        module_seed.stable("item:delivery-and-rollback"),
    }
    assert any(row["result"] == "failed" for row in final["evidence"])
    assert any(row["title"] == "真实 Edge 完整功能闭环验收" and row["result"] == "passed" for row in final["evidence"])
    for data in module_seed.RECORDS:
        assert data["tags"]
        assert data["attempts"]
        assert data["evidence"]
        assert data["provenance"]
        assert_seed_gate(module_seed, data)

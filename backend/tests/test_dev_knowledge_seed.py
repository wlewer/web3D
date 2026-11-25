"""历史种子的字段契约、稳定 ID 与阶段门禁。"""
import importlib.util
from pathlib import Path

from app.models.dev_knowledge import DevAttempt, DevEvidence, DevItem
from app.services.dev_knowledge import STAGES, stage_errors


SPEC = importlib.util.spec_from_file_location(
    "seed_dev_knowledge_gaussian",
    Path(__file__).resolve().parents[1] / "database" / "migrations" / "seed_dev_knowledge_gaussian.py",
)
seed = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(seed)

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
    }
    assert required <= set(keys)
    for row in seed.RECORDS:
        assert {"context", "acceptance_criteria", "decision", "verification_plan", "prevention_rule"} <= row.keys()
        assert row["stage"] in STAGES
        assert row["tags"]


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
    assert len(final["attempts"]) >= 14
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
    }
    assert any(row["title"] == "推送后需求逐项审计" and row["result"] == "passed" for row in final["evidence"])
    assert any(row["title"] == "真实库模块史册追加与幂等" and row["result"] == "passed" for row in final["evidence"])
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

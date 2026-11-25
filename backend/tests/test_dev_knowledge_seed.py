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
    assert keys == ["platform-architecture", "delivery-and-rollback", "delivery-evidence-and-repeat-mistakes"]
    assert len(ids) == len(set(ids))
    final = module_seed.RECORDS[-1]
    assert final["failure_facts"] and final["root_cause"]
    assert final["prevention_rule"] and final["prevention_check"]
    assert len(final["attempts"]) >= 12
    assert {row["approach"] for row in final["attempts"]} >= {
        "补记：用局部尾锚点插入第三条记录",
        "补记：从仓库根目录生成临时验收令牌",
        "补记：未读 exact 行就误判证据类型契约缺失",
        "补记：手工抄写任务 ID 导致证据复制连续失败",
    }
    screenshot = [row for row in final["evidence"] if row["kind"] == "screenshot"]
    assert any(row["title"] == "最终列表纯视觉截图" and row["result"] == "passed" for row in screenshot)
    assert any(row["title"] == "最终列表纯视觉截图" and row["result"] == "inconclusive" for row in screenshot)
    assert {row["target_item_id"] for row in final["relations"] if row["target_type"] == "item"} == {
        module_seed.stable("item:platform-architecture"),
        module_seed.stable("item:delivery-and-rollback"),
    }
    assert any(row["result"] == "failed" for row in final["evidence"])
    assert any(row["result"] == "passed" for row in final["evidence"])
    for data in module_seed.RECORDS:
        assert data["tags"]
        assert data["attempts"]
        assert data["evidence"]
        assert data["provenance"]
        assert_seed_gate(module_seed, data)

"""开发经验闭环的阶段门禁与完成度计算。"""
from __future__ import annotations

from app.models.dev_knowledge import DevItem
from app.services.dev_knowledge_catalog import FEATURE_MANIFESTS
from app.services.dev_knowledge_features import missing_assets

STAGES = ("scope", "decision", "verify", "reuse")


def stage_errors(item: DevItem, target: str) -> list[str]:
    if target not in STAGES:
        return ["未知阶段"]
    errors: list[str] = []
    if item.feature_key and target != "scope":
        feature = FEATURE_MANIFESTS.get(item.feature_key)
        if feature is None:
            errors.append(f"功能清单未注册：{item.feature_key}")
        else:
            missing = missing_assets(feature, item)
            if missing:
                errors.append("功能闭环资产关联不完整：" + "、".join(missing))
    if target == "decision":
        if not item.context.strip():
            errors.append("请填写背景与目标")
        if not item.acceptance_criteria.strip():
            errors.append("请填写验收口径")
    elif target == "verify":
        errors.extend(stage_errors(item, "decision"))
        if not item.decision.strip():
            errors.append("请记录最终技术决策")
        if not item.attempts:
            errors.append("至少记录一次试错或验证尝试")
        if item.kind == "postmortem":
            if not item.failure_facts.strip():
                errors.append("缺陷复盘必须记录失败事实")
            if not item.root_cause.strip():
                errors.append("缺陷复盘必须记录根因")
    elif target == "reuse":
        errors.extend(stage_errors(item, "verify"))
        if not item.verification_plan.strip():
            errors.append("请填写验证方法")
        if not any(evidence.result == "passed" for evidence in item.evidence):
            errors.append("至少需要一条通过（passed）的验证证据")
        if not item.prevention_rule.strip():
            errors.append("请填写可复用的防范规则或工程规范")
    return list(dict.fromkeys(errors))


def completion(item: DevItem) -> int:
    checks = [
        bool(item.context.strip() and item.acceptance_criteria.strip()),
        bool(item.decision.strip()),
        bool(item.attempts),
        bool(item.verification_plan.strip()),
        any(evidence.result == "passed" for evidence in item.evidence),
        bool(item.prevention_rule.strip()),
    ]
    return round(sum(checks) / len(checks) * 100)

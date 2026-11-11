# -*- coding: utf-8 -*-
"""智能体离线评测门禁（零模型调用、零 token）

覆盖"我们自己的硬契约"（可确定性验证）：
  1. 系统提示包含 领域边界 / 3D·4D / 不得凭记忆 / 推断 / kb.search / 不可信数据
  2. 领域知识卡检索 top1 正确（5 个典型问题）
  3. 巡检默认不含全量扫描，且如实披露 skipped_full
  4. 错误可重试分类正确（429/5xx=true；400/401=false）
  5. 错误体脱敏（不回显 sk-*/Bearer）
  6. 审计摘要脱敏（api_key → ***）

不覆盖（需在线评测，另跑）：模型"拒答质量/回答准确性"——那要真实调用大模型。

用法：python scripts/agent_eval.py        （退出码 0=全过）
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

RESULTS = []


def check(name, fn):
    try:
        detail = fn()
        RESULTS.append((True, name, detail or ""))
    except Exception as e:  # noqa: BLE001
        RESULTS.append((False, name, f"{type(e).__name__}: {e}"))


def t_prompt_contract():
    src = (ROOT / "src/web-frontend/src/agent/agent/ReActAgent.ts").read_text(encoding="utf-8")
    need = ["领域边界", "3D / 4D", "不得凭记忆", "推断", "kb.search", "不可信数据"]
    missing = [k for k in need if k not in src]
    assert not missing, f"系统提示缺少约束：{missing}"
    return f"6/{len(need)} 约束齐备"


def t_kb_retrieval():
    from app.services import knowledge_cards as kb
    cases = {
        "LOD 分块 多大": "lod-chunk-cost",
        "碰撞 走不动 地面": "collision-voxel",
        "模型 进来 倒立 朝向": "3dgs-orientation",
        "尺寸 单位 门槛": "units-and-bounds",
        "巡检 全量 扫描": "health-checks",
    }
    bad = []
    for q, want in cases.items():
        r = kb.search(q)
        got = r[0]["id"] if r else None
        if got != want:
            bad.append(f"{q}→{got}(期望{want})")
    assert not bad, "；".join(bad)
    return f"{len(cases)}/{len(cases)} top1 命中"


def t_full_scan_default_off():
    import asyncio
    from app.services import platform_health as ph
    rep = asyncio.run(ph.run_checks(deep=False, persist=False))
    full = {c["name"] for c in ph._CHECKS.values() if c.get("full_scan")}
    assert rep["full_scan"] is False
    assert not (set(rep["checks_run"]) & full), "默认巡检不应含全量项"
    assert full <= set(rep["skipped_full"]), "被跳过的全量项必须披露"
    return f"默认 {len(rep['checks_run'])} 项，跳过 {len(rep['skipped_full'])} 项已披露"


def t_retryable_classification():
    from app.services.llm.llm_client import _is_retryable
    assert _is_retryable(429) and _is_retryable(503) and _is_retryable(408)
    assert not _is_retryable(400) and not _is_retryable(401) and not _is_retryable(422)
    return "429/5xx/408=true；400/401/422=false"


def t_error_masking():
    from app.api.v1.llm_models import _mask_text
    s = _mask_text("Incorrect API key provided: sk-ABC123456789 | Authorization: Bearer abc.def")
    assert "sk-ABC123456789" not in s and "abc.def" not in s and "***" in s
    return "厂商回显 key 已抹除"


def t_audit_digest():
    from app.services import agent_audit as audit
    s = audit.digest({"api_key": "sk-SHOULD-MASK", "token": "t0ken", "ok": 1})
    assert "sk-SHOULD-MASK" not in s and "t0ken" not in s and "***" in s
    return "审计摘要已脱敏"


def main() -> int:
    check("系统提示契约（边界/出处/不可信）", t_prompt_contract)
    check("领域知识卡检索 top1", t_kb_retrieval)
    check("巡检默认不全量 + 如实披露", t_full_scan_default_off)
    check("错误可重试分类", t_retryable_classification)
    check("连通测试错误脱敏", t_error_masking)
    check("审计摘要脱敏", t_audit_digest)

    ok = sum(1 for r in RESULTS if r[0])
    print("=" * 64)
    for passed, name, detail in RESULTS:
        print(f"{'✅' if passed else '❌'} {name}  —— {detail}")
    print("=" * 64)
    print(f"通过 {ok}/{len(RESULTS)}（离线门禁；模型行为质量需在线评测）")
    return 0 if ok == len(RESULTS) else 1


if __name__ == "__main__":
    raise SystemExit(main())

# -*- coding: utf-8 -*-
"""i18n 覆盖率巡检 —— 防止"中文改了、多语言忘了补"

数据源：src/web-frontend/src/i18n/_coverage.json
        （由 `node scripts/i18n/i18n-sync.mjs coverage` 生成；质量真源仍是各语言包本身）

判据：某语言完整度 < 95% 报 low，< 70% 报 medium，< 30% 报 high；
      报告文件不存在报 low（提示先跑 coverage），不误报为高危。

边界：只读 JSON，不执行翻译、不写任何文件、不联网。
修复建议：`npm run i18n:sync`（本地缓存 → 术语表 → 可选 API），结果落本地语言包。
"""
from __future__ import annotations

import json
from pathlib import Path

from app.services.platform_health import register_check, Ctx

# backend/app/services/health_plugins/i18n_coverage.py → parents[4] = 项目根
REPORT = Path(__file__).resolve().parents[4] / "src/web-frontend/src/i18n/_coverage.json"


def _severity(percent: float) -> str | None:
    if percent >= 95:
        return None
    if percent >= 70:
        return "low"
    if percent >= 30:
        return "medium"
    return "high"


@register_check(
    "i18n_coverage",
    scope="frontend",
    order=520,
    title="多语言文案覆盖率（中/英/日/韩）",
    default_severity="low",
    module="国际化",
    route="/admin/settings/platform-health",
    entry="",
    fixable=False,
    fixer="",
    description="检查各语言包与真源中文的相对完整度，避免新增中文文案后英文/日文/韩文长期缺失。",
    boundary="只读 _coverage.json 报告，不执行翻译、不联网、不修改语言包；补全请手动跑 npm run i18n:sync。",
)
def check_i18n_coverage(ctx: Ctx) -> list:
    issues: list = []
    if not REPORT.is_file():
        issues.append({
            "kind": "i18n_report_missing",
            "severity": "low",
            "subject": "_coverage.json",
            "detail": "还没有生成多语言覆盖率报告，跑一次 `node scripts/i18n/i18n-sync.mjs coverage` 即可。",
            "action": "cd src/web-frontend && node ../../scripts/i18n/i18n-sync.mjs coverage",
        })
        return issues

    try:
        data = json.loads(REPORT.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        issues.append({
            "kind": "i18n_report_unreadable",
            "severity": "low",
            "subject": "_coverage.json",
            "detail": f"覆盖率报告无法解析：{e}",
        })
        return issues

    # 未启用的语言（译文未达标、界面上不暴露）不报警：避免"半成品语言"刷屏
    enabled_map = {l.get("code"): l.get("enabled", True) for l in (data.get("languages") or [])}

    # 前端命名空间
    for ns, info in (data.get("namespaces") or {}).items():
        for lang, st in (info.get("languages") or {}).items():
            if st.get("enabled") is False or enabled_map.get(lang) is False:
                continue
            sev = _severity(float(st.get("percent") or 0))
            if sev:
                issues.append({
                    "kind": "i18n_incomplete",
                    "severity": sev,
                    "subject": f"{ns}/{lang}",
                    "detail": f"{info.get('label', ns)} 的 {lang} 完整度 {st.get('percent')}%（缺 {st.get('missing')} 条，共 {st.get('total')} 条），缺失条目运行时回落中文。",
                    "action": "npm run i18n:sync",
                })

    # 后端固定文案
    for lang, st in (data.get("backend") or {}).items():
        if st.get("enabled") is False or enabled_map.get(lang) is False:
            continue
        sev = _severity(float(st.get("percent") or 0))
        if sev:
            issues.append({
                "kind": "i18n_backend_incomplete",
                "severity": sev,
                "subject": f"backend/{lang}",
                "detail": f"后端固定文案 {lang} 完整度 {st.get('percent')}%（缺 {st.get('missing')} 条），接口错误信息会回落中文。",
                "action": "node scripts/i18n/backend-sync.mjs",
            })

    return issues

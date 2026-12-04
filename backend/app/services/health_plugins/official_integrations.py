# -*- coding: utf-8 -*-
"""插件：官方代码对接守卫（pipeline）。

★ 2026-11-24（编辑器 SOG v3 事故后建立）：官方组件（editor / viewer / splat-transform / engine）
  与自研扩展之间有 4 个对接点，各自的契约与版本钉子登记在
  `docs/09-规范标准/official-integrations.json`，由 `scripts/official-merge-guard.mjs` 校验。
  本项把这条守卫接到平台健康巡检里：任何「登记缺失 / 守卫命令失效 / 文档不在册 /
  版本钉子被降回 / 编辑器产物丢失 SOG v3 分支 / VIEWER_VERSION 与 m15 _cb 不同步」
  都会在健康面板亮出来，避免下次升级官方代码时静默打坏自研逻辑。

只读：运行 node 守卫脚本（不写库、不改文件）。
"""
from __future__ import annotations

import shutil
import subprocess

from app.services.platform_health import register_check, Ctx, ROOT

_SCRIPT = ROOT / "scripts" / "official-merge-guard.mjs"


def _tail(text: str, n: int = 6) -> str:
    lines = [ln for ln in (text or "").splitlines() if ln.strip()]
    return " / ".join(lines[-n:])[:800]


@register_check("official_integrations", scope="pipeline", order=31,
                title="官方代码对接守卫", default_severity="high",
                module="平台工程 / 官方代码对接", route="/admin/experimental/supersplat",
                entry="SuperSplatPage",
                description="运行 scripts/official-merge-guard.mjs：校验官方对接登记表、守卫命令、文档在册、"
                            "版本钉子（splat-transform≥3.12.0、编辑器产物含 SOG v3 分支、VIEWER_VERSION=m15 _cb）。",
                boundary="只读：执行一次 node 守卫（60s 超时）；不写库、不改任何文件。")
def check_official_integrations(ctx: Ctx) -> list:
    if not _SCRIPT.is_file():
        return [{"kind": "official_guard_missing", "severity": "high", "subject": "scripts",
                 "detail": f"守卫脚本不存在：{_SCRIPT}", "hint": "恢复 scripts/official-merge-guard.mjs"}]
    node = shutil.which("node")
    if not node:
        return [{"kind": "official_guard_unavailable", "severity": "low", "subject": "node",
                 "detail": "未找到 node，无法运行官方对接守卫", "hint": "确保后端所在机器 PATH 含 node"}]
    try:
        r = subprocess.run(
            [node, str(_SCRIPT)],
            cwd=str(ROOT), capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=60,
        )
    except subprocess.TimeoutExpired:  # noqa: PERF203
        return [{"kind": "official_guard_timeout", "severity": "low", "subject": "guard",
                 "detail": "官方对接守卫 60s 未结束", "hint": "手动运行 npm run guard:official 排查"}]
    except Exception as e:  # noqa: BLE001 —— 守卫失败不拖垮巡检
        return [{"kind": "official_guard_error", "severity": "low", "subject": "guard",
                 "detail": f"守卫执行异常：{e}", "hint": "手动运行 npm run guard:official 排查"}]
    if r.returncode == 0:
        return []
    fails = [ln for ln in (r.stdout or "").splitlines() if ln.strip().startswith("❌")]
    return [{
        "kind": "official_integration_guard_failed",
        "severity": "high",
        "subject": "official-integrations",
        "detail": (_tail("\n".join(fails)) or _tail(r.stdout) or _tail(r.stderr)),
        "hint": "按 docs/09-规范标准/官方代码对接与升级规范-v1.0.md §3 升级流程复核登记表/守卫/版本钉子",
    }]

# -*- coding: utf-8 -*-
"""临时产物清理规则单测：白名单必须落在仓库内、绝不指向模型红线目录。"""
from pathlib import Path

from app.services import temp_cleanup as tc


def test_targets_inside_repo_and_never_models():
    root = Path(tc.PROJECT_ROOT).resolve()
    for t in tc.TARGETS:
        p = (root / t["rel"]).resolve()
        assert str(p).startswith(str(root)), f"目标越界：{t['rel']}"
        assert "models" not in p.relative_to(root).parts[:1], f"清理目标不能落在模型库：{t['rel']}"
        assert t["mode"] in ("auto", "manual", "protected"), t


def test_red_line_protected():
    keys = {p["key"] for p in tc.PROTECTED}
    assert "models" in keys and "quarantine" in keys


def test_pollution_sources_covered():
    rels = {t["rel"] for t in tc.TARGETS}
    # 2026-11-13 实测成长起来的污染源必须在册，否则"没人管就会一直长"
    for need in ("tests/out", ".devlog", "src/web-frontend/tests/out", "outputs", ".work"):
        assert need in rels, f"缺清理目标：{need}"

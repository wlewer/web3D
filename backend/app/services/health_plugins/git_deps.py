# -*- coding: utf-8 -*-
"""插件：仓库依赖完整性——"被已跟踪代码 import、但自己没入库"的文件。

为什么需要（2026-11-13 真实事故）：`src/web-frontend/vite.config.ts` 被跟踪，但它 import 的
`scripts/vite-plugin-devlog.mjs` 没 `git add`。本机一切正常，另一台电脑 clone 后
`npm run dev/build` 直接报模块找不到 → **起不来**，只能手工拷文件。
同类问题这次一共查出 8 个源文件（memory-guard / netCircuit / MobileLogPanel / useSceneWriter /
InlineContentEditor / sceneClickGuard / useProximityNarration / vite-plugin-devlog）。

判据：只读——
  · 取 `git ls-files`（已跟踪）与磁盘文件；
  · 扫已跟踪源码里的相对 import / import() / require()，以及 Python 的 app.* 包导入；
  · 解析出的目标文件存在、但不在已跟踪集合 ⇒ 报 git_untracked_dep（high）。
边界：不修改 git 索引（不自动 git add）、不动文件；修法是把文件 `git add` 后提交。
"""
import os
import re
import subprocess
from pathlib import Path

from app.services.platform_health import register_check, Ctx, ROOT

SCAN_ROOTS = (
    "src/web-frontend/vite.config.ts",
    "src/web-frontend/src",
    "src/web-frontend/scripts",
    "backend/app",
    "scripts",
    "mobile-apps/capacitor-app/scripts",
    "mobile-apps/harmonyos",
)
SRC_EXT = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py"}
RESOLVE_EXT = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".scss", ".vue")
SKIP_DIRS = {"node_modules", "__pycache__", ".git", "dist", "out", "test-artifacts", ".work",
             ".vite-cache", "build", "coverage", ".pytest_cache"}
IMPORT_RE = re.compile(r"""(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](\.[^'"]+)['"]""")
PY_IMPORT_RE = re.compile(r"^from\s+(app\.[\w\.]+)\s+import", re.M)
MAX_BYTES = 2 * 1024 * 1024


def _git(args: list) -> str:
    r = subprocess.run(["git", *args], cwd=str(ROOT), capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=60)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout or "git failed").strip()[:200])
    return r.stdout


def _under_roots(rel: str) -> bool:
    for r in SCAN_ROOTS:
        if rel == r or rel.startswith(r.rstrip("/") + "/"):
            return True
    return False


def _resolve(base: Path, spec: str):
    p = base / spec
    cands = [p] if p.suffix else []
    cands += [Path(str(p) + e) for e in RESOLVE_EXT]
    cands += [p / f"index{e}" for e in (".ts", ".tsx", ".js", ".mjs")]
    for c in cands:
        if c.is_file():
            return c
    return None


def scan_references(root: Path, tracked: set, scan_roots=SCAN_ROOTS) -> list:
    """纯函数（可单测）：返回 [{src, target, how}]，target 存在但未入库。"""
    hits = []
    for rel in sorted(tracked):
        if not any(rel == r or rel.startswith(r.rstrip('/') + '/') for r in scan_roots):
            continue
        if os.path.splitext(rel)[1].lower() not in SRC_EXT:
            continue
        f = root / rel
        try:
            if f.stat().st_size > MAX_BYTES:
                continue
            txt = f.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for m in IMPORT_RE.finditer(txt):
            t = _resolve(f.parent, m.group(1))
            if not t:
                continue
            t_rel = os.path.relpath(t, root).replace("\\", "/")
            if t_rel not in tracked:
                hits.append({"src": rel, "target": t_rel, "how": "相对导入"})
        if rel.endswith(".py"):
            for m in PY_IMPORT_RE.finditer(txt):
                mod = m.group(1).replace(".", "/")
                for cand in (f"backend/{mod}.py", f"backend/{mod}/__init__.py"):
                    if (root / cand).is_file() and cand not in tracked:
                        hits.append({"src": rel, "target": cand, "how": "Python 包导入"})
    # 去重（同一 target 被多处引用只报一次，保留首个引用来源）
    seen, uniq = set(), []
    for h in hits:
        if h["target"] in seen:
            continue
        seen.add(h["target"])
        uniq.append(h)
    return uniq


# ★ 2026-11-23（用户实锤「文件已提交、面板还红几分钟」）：本项实测 ls-files 0.03s + AST 扫描 0.38s，
#   原按 300s 缓存 ⇒ 提交后最多 5 分钟仍报高危，期间若有后台刷新还会把窗口继续往后推。
#   取消缓存（cache_ttl=0）＝每次现算 0.4s，面板立刻如实；提交完就不用再重启后端。
@register_check("git_deps", scope="core", order=19, cache_ttl=0,
                title="仓库依赖完整性（被引用但未入库）", default_severity="high",
                module="工程规范 / 提交完整性", route="/admin/settings/outputs",
                entry="OutputsCleanupPage",
                description="扫已跟踪源码的 import：目标文件存在但没 git add ⇒ 新电脑 clone 后 build/dev 直接失败"
                            "（2026-11-13 vite-plugin-devlog.mjs 真实事故）。",
                boundary="只读检查；不自动 git add、不改文件。修复方式：把报出的文件 git add 后提交。")
def check_git_deps(ctx: Ctx) -> list:
    try:
        tracked = set(_git(["ls-files"]).splitlines())
    except Exception as e:  # noqa: BLE001 —— 没有 git/命令失败要如实报
        return [{"kind": "cannot_verify", "severity": "medium", "subject": "git_deps",
                 "detail": f"无法读取 git 索引（{type(e).__name__}: {e}）⇒ 提交完整性无法核对"}]
    try:
        hits = scan_references(ROOT, tracked)
    except Exception as e:  # noqa: BLE001
        return [{"kind": "cannot_verify", "severity": "medium", "subject": "git_deps",
                 "detail": f"引用扫描失败（{type(e).__name__}: {e}）"}]
    out = []
    for h in hits[:20]:
        out.append({"kind": "git_untracked_dep", "severity": "high", "subject": h["target"],
                    "detail": f"{h['target']} 被 {h['src']} {h['how']}，但未入库 ⇒ "
                              f"新电脑 clone 后 npm run dev/build 会直接失败；请 git add 后提交"})
    if len(hits) > 20:
        out.append({"kind": "git_untracked_dep", "severity": "high", "subject": "(更多)",
                    "detail": f"另有 {len(hits) - 20} 个依赖文件未入库，请运行 git status --short 逐项补提交"})
    return out

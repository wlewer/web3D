# -*- coding: utf-8 -*-
"""插件：根目录整洁（白名单制）

为什么需要（2026-11-13 用户诉求，已多次强调）：
  根目录应只放"入口级"文件（README/依赖清单/启动与部署脚本/必备配置）与固定目录；
  但历史上反复出现：一次性探针脚本、接口报错 JSON、临时 yml、错误命名的 txt、备份文件…
  堆在根目录，既难看出哪些是入口，也容易被误当正式文件提交。

判据（白名单，见 ROOT_ALLOW_FILES / ROOT_ALLOW_DIRS）：
  · 文件：不在白名单 → root_junk_file（隐藏文件同样按白名单）；
  · 目录：不在白名单且不是隐藏工具目录 → root_junk_dir；
  · 历史遗留大目录（oldfile/shots/vendors…）单独列 root_legacy_dir，只报告等人工决策。
处置：普通巡检只报告；**全量扫描 + 修复**才把"垃圾文件"移动到 <repo>/_quarantine/root/<日期>/
（可逆，带 MANIFEST）。目录一律不自动移动；永不删除。
"""
import json
import os
import shutil
from datetime import datetime
from pathlib import Path

from app.services.platform_health import register_check, Ctx, ROOT

QUARANTINE = ROOT / "_quarantine" / "root"

# 根目录允许的"入口级"文件（新增入口脚本时在这里登记）
ROOT_ALLOW_FILES = {
    "README.md", "README.en.md", "LICENSE",
    "package.json", "package-lock.json", "vitest.config.ts", "tsconfig.json",
    ".gitignore", ".gitmodules", ".npmrc", ".env.example", ".env",
    "启动本地开发.bat", "停止系统.bat", "重启系统.bat",
    "build-offline.bat", "build-backend-only.bat", "deploy.bat", "deploy.sh", "restart-backend.sh",
    "docker-compose.yml", "docker-compose.override.yml",
}

# 根目录允许的固定目录（代码/文档/运行产物/工具缓存）
ROOT_ALLOW_DIRS = {
    "backend", "src", "mobile-apps", "services", "scripts", "tests", "docs",
    "models", "previews", "outputs", "logs", "backups", "uploads",
    "release-source", "release-offline", "test-artifacts", "_quarantine",
    "node_modules", ".git", ".github",
}
# 历史遗留、需人工确认后再处理的目录（只报告，不自动动）
ROOT_LEGACY_DIRS = {
    "oldfile": "历史文件目录",
    "shots": "截图/探针产物",
    "config-driven-demo": "演示工程",
    "vendors": "第三方/厂商代码",
    "yuexin-assets": "客户素材",
}


def _size_mb(p: Path) -> float:
    if p.is_file():
        try:
            return p.stat().st_size / 1048576
        except OSError:
            return 0.0
    tot = 0
    try:
        for r, _d, fs in os.walk(p):
            for f in fs:
                try:
                    tot += os.path.getsize(os.path.join(r, f))
                except OSError:
                    pass
    except OSError:
        pass
    return tot / 1048576


def scan_root() -> dict:
    junk_files, junk_dirs, legacy = [], [], []
    for e in sorted(ROOT.iterdir()):
        name = e.name
        if e.is_file():
            if name not in ROOT_ALLOW_FILES:
                junk_files.append({"name": name, "path": str(e), "mb": round(_size_mb(e), 2)})
        elif e.is_dir():
            if name in ROOT_ALLOW_DIRS or name.startswith("."):
                continue
            if name in ROOT_LEGACY_DIRS:
                legacy.append({"name": name, "path": str(e), "mb": round(_size_mb(e), 1),
                               "why": ROOT_LEGACY_DIRS[name]})
            else:
                junk_dirs.append({"name": name, "path": str(e), "mb": round(_size_mb(e), 1)})
    return {"files": junk_files, "dirs": junk_dirs, "legacy": legacy}


def _quarantine_files(files: list) -> tuple:
    dest = QUARANTINE / datetime.now().strftime("%Y%m%d-%H%M")
    dest.mkdir(parents=True, exist_ok=True)
    moved, failed = [], []
    for it in files:
        src = Path(it["path"])
        target = dest / src.name
        n = 2
        while target.exists():
            target = dest / f"{src.stem}-dup{n}{src.suffix}"
            n += 1
        try:
            shutil.move(str(src), str(target))
            moved.append({"name": src.name, "mb": it["mb"]})
        except Exception as e:  # noqa: BLE001
            failed.append({"name": src.name, "error": f"{type(e).__name__}: {e}"[:120]})
    (dest / "MANIFEST.json").write_text(json.dumps({
        "moved_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "why": "根目录白名单外文件（可原样移回根目录）",
        "moved": moved, "failed": failed,
    }, ensure_ascii=False, indent=1), encoding="utf-8")
    return True, f"已隔离 {len(moved)} 个根目录垃圾文件到 {dest.relative_to(ROOT).as_posix()}/（可逆）"


@register_check("root_hygiene", scope="infra", order=16, fixable=True, fixer="quarantine_root_files",
                title="根目录整洁（白名单制）", default_severity="medium",
                module="工程规范 / 目录结构", route="/admin/settings/outputs",
                entry="OutputsCleanupPage",
                description="核对根目录是否只放入口级文件/固定目录：一次性脚本、报错 JSON、临时 yml、"
                            "错误命名文件等一律报出；历史遗留大目录单独提示。",
                boundary="只报告；全量扫描+修复时仅把「文件」移动到 _quarantine/root/（可逆），"
                         "目录不自动移动、永不删除；白名单外新增入口脚本需先登记。")
def check_root_hygiene(ctx: Ctx) -> list:
    try:
        rep = scan_root()
    except Exception as e:  # noqa: BLE001
        return [{"kind": "cannot_verify", "severity": "medium", "subject": "root_hygiene",
                 "detail": f"根目录扫描失败（{type(e).__name__}: {e}）"}]
    out = []
    if rep["files"]:
        items = sorted(rep["files"], key=lambda x: -x["mb"])[:6]
        out.append({"kind": "root_junk_file", "severity": "medium" if rep["files"] else "low",
                    "subject": "根目录",
                    "detail": f"{len(rep['files'])} 个白名单外文件："
                              + "、".join(f"{i['name']}（{i['mb']}MB）" if i["mb"] else i["name"] for i in items),
                    "action": "可隔离（全量扫描+修复）"})
    if rep["dirs"]:
        items = sorted(rep["dirs"], key=lambda x: -x["mb"])[:6]
        out.append({"kind": "root_junk_dir", "severity": "medium", "subject": "根目录",
                    "detail": f"{len(rep['dirs'])} 个白名单外目录："
                              + "、".join(f"{i['name']}（{i['mb']}MB）" for i in items)
                              + " ⇒ 需人工确认用途后移动/忽略",
                    "action": "仅报告（目录不自动移动）"})
    if rep["legacy"]:
        items = sorted(rep["legacy"], key=lambda x: -x["mb"])[:6]
        out.append({"kind": "root_legacy_dir", "severity": "low", "subject": "根目录",
                    "detail": f"{len(rep['legacy'])} 个历史遗留目录 / "
                              f"{sum(i['mb'] for i in rep['legacy']):.0f}MB："
                              + "、".join(f"{i['name']}（{i['mb']}MB·{i['why']}）" for i in items),
                    "action": "待人工决策（可移入 _quarantine/root/）"})
    if rep["files"] and ctx.fix and ctx.deep:
        ok, act = _quarantine_files(rep["files"])
        for it in out:
            if it["kind"] == "root_junk_file":
                it["action"] = act
                it["fix_verified"] = ok
    return out

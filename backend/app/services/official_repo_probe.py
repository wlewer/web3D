"""
官方套件版本探测服务

设计目的：让"版本真相"来自代码本身（git / package.json），而不是手工维护的常量，
从根本上杜绝"升级了代码却忘了改版本号"的漂移。

探测策略：
- 按候选路径顺序，取第一个真实存在的 git 仓库（如优先 src/<repo>，回退 vendors/<repo>）
- commit  : git rev-parse --short HEAD
- version : package.json 的 version 优先（JS 库以 npm 版本为准），回退 git tag
- branch / dirty : 分支名 / 工作区是否有未提交改动

安全约束：
- 仅执行只读 git 子命令（rev-parse / describe / status --porcelain），绝无写操作
- 全部带超时与异常兜底，任何失败都降级为 exists=False，绝不阻塞业务流程
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from loguru import logger

# backend/app/services/official_repo_probe.py -> 上三级为项目根
PROJECT_ROOT = Path(__file__).resolve().parents[3]

_GIT_TIMEOUT = 8


def _run_git(repo: Path, *args: str) -> str:
    """执行只读 git 子命令；失败/超时返回空串（静默降级）。"""
    try:
        result = subprocess.run(
            ["git", "-C", str(repo), *args],
            capture_output=True,
            text=True,
            timeout=_GIT_TIMEOUT,
        )
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError) as exc:
        logger.debug(f"git {args} 执行失败({repo.name}): {exc}")
        return ""
    if result.returncode != 0:
        return ""
    return result.stdout.strip()


def _read_pkg_version(repo: Path) -> str:
    """读取 package.json 的 version 字段（npm 包的权威版本）。"""
    pkg = repo / "package.json"
    if not pkg.is_file():
        return ""
    try:
        data = json.loads(pkg.read_text(encoding="utf-8"))
        return str(data.get("version") or "")
    except Exception as exc:
        logger.debug(f"读取 {pkg} 失败: {exc}")
        return ""


def _norm_version(raw: str) -> str:
    """统一为 vX.Y.Z 形式（package.json 通常无 v 前缀，git tag 通常带）。"""
    raw = (raw or "").strip()
    if not raw:
        return ""
    return raw if raw.startswith("v") else f"v{raw}"


def probe_repo(candidate_paths: list[str] | tuple[str, ...]) -> dict[str, Any]:
    """
    探测本地仓库的真实版本信息。

    :param candidate_paths: 候选相对路径（相对项目根），按顺序取第一个可用的 git 仓库
    :return: {exists, path, commit, version, tag, pkg_version, branch, dirty, source}
             source: "package.json" | "git-tag" | ""
    """
    for rel in candidate_paths or ():
        if not rel:
            continue
        repo = (PROJECT_ROOT / rel).resolve()
        if not repo.is_dir():
            continue

        commit = _run_git(repo, "rev-parse", "--short", "HEAD")
        if not commit:
            continue  # 非 git 仓库，尝试下一个候选

        tag = _run_git(repo, "describe", "--tags", "--abbrev=0")
        pkg_version = _read_pkg_version(repo)
        branch = _run_git(repo, "rev-parse", "--abbrev-ref", "HEAD")
        dirty = bool(_run_git(repo, "status", "--porcelain"))

        version, source = (pkg_version, "package.json") if pkg_version else (tag, "git-tag")

        return {
            "exists": True,
            "path": rel,
            "commit": commit,
            "version": _norm_version(version),
            "tag": tag,
            "pkg_version": pkg_version,
            "branch": branch or "",
            "dirty": dirty,
            "source": source if version else "",
        }

    return {
        "exists": False,
        "path": "",
        "commit": "",
        "version": "",
        "tag": "",
        "pkg_version": "",
        "branch": "",
        "dirty": False,
        "source": "",
    }

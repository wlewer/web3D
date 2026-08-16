#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
freeze-iframe-stable — 隔离冻结脚本（运维增强，对应方案《引擎版本控制闭环技术方案-v3.0》§5 B）

将「线上稳定 iframe 引擎」从「开发中的源码」**物理隔离**：
  1. copytree(开发目录 supersplat-viewer26 → backend/static/_clones/iframe-stable)
     （整包含自研 patch；幂等可重入：已存在则刷新覆盖）
  2. PUT 线上 iframe stable 的 viewer_path → /app/_clones/iframe-stable/index.html
  3. POST 注册 iframe@beta 作「开发源」（指向开发目录，供 ?engine=iframe@beta 预览/自测）

特性：
  - 幂等可重入：每次部署重跑即可把开发源最新状态冻结一次。
  - 安全：重指向前校验克隆目录含 index.html；若后端离线，仅完成 ① 文件系统隔离，
    DB 两步跳过并告警，可稍后用同一条命令重跑。
  - 与 C（?engine=key@version）协同：跑完后 ?engine=iframe@beta 真正指向开发源，
    生产环境稳定版仍走冻结克隆，做到 dev ≠ prod 物理隔离。

用法：
  python scripts/freeze-iframe-stable.py [--api-base http://localhost:8000] [--no-refresh]
"""
import argparse
import json
import os
import shutil
import sys
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BACKEND_STATIC = os.path.join(HERE, "..", "backend", "static")
DEV_SOURCE = os.path.join(BACKEND_STATIC, "supersplat-viewer26")
CLONE_DIR = os.path.join(BACKEND_STATIC, "_clones", "iframe-stable")
CLONE_VIEWER_PATH = "/app/_clones/iframe-stable/index.html"
DEV_VIEWER_PATH = "/app/supersplat-viewer26/index.html"


def log(msg: str) -> None:
    print(f"[freeze-iframe-stable] {msg}")


def http_json(method: str, url: str, body: dict | None = None, timeout: int = 15) -> dict:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def step1_freeze_fs(refresh: bool) -> bool:
    """① 文件系统隔离：开发目录 → 冻结克隆。返回是否成功。"""
    if not os.path.isdir(DEV_SOURCE):
        log(f"[ERR] 开发源目录不存在: {DEV_SOURCE}")
        return False

    if os.path.exists(CLONE_DIR):
        if refresh:
            log(f"刷新冻结克隆（删除旧 → 重新复制）: {CLONE_DIR}")
            shutil.rmtree(CLONE_DIR)
        else:
            log(f"冻结克隆已存在（--no-refresh 跳过复制）: {CLONE_DIR}")
    else:
        log(f"创建冻结克隆: {CLONE_DIR}")

    shutil.copytree(
        DEV_SOURCE,
        CLONE_DIR,
        ignore=shutil.ignore_patterns(".git", "node_modules", "__pycache__", ".DS_Store", "*.pyc"),
    )

    entry = os.path.join(CLONE_DIR, "index.html")
    if not os.path.isfile(entry):
        # 入口文件缺失 → 克隆不完整，回滚避免把 stable 指向坏路径
        shutil.rmtree(CLONE_DIR, ignore_errors=True)
        log("[ERR] 克隆目录缺少 index.html，视为不完整，已回滚，终止。")
        return False

    n = sum(len(fs) for _, _, fs in os.walk(CLONE_DIR))
    log(f"[OK] 冻结完成，共 {n} 个文件，入口校验通过: {CLONE_VIEWER_PATH}")
    return True


def get_engines(api_base: str) -> list[dict]:
    return http_json("GET", f"{api_base}/api/v1/render-engines").get("data", []) or []


def step2_repoint_stable(api_base: str) -> bool:
    """② PUT 线上 iframe stable 的 viewer_path → 冻结克隆。"""
    engines = get_engines(api_base)
    stable = [e for e in engines if e.get("engine_key") == "iframe" and e.get("status") == "stable"]
    if not stable:
        log("[WARN] 未找到 iframe stable 引擎（跳过重指向）。请先在后台注册 iframe stable。")
        return False
    # 同类中取 priority 最高者
    target = max(stable, key=lambda e: e.get("priority", 0))
    if target.get("viewer_path") == CLONE_VIEWER_PATH:
        log(f"[OK] iframe stable 已指向冻结克隆（无需变更）: {target.get('version')}")
        return True
    http_json(
        "PUT",
        f"{api_base}/api/v1/render-engines/{target['id']}",
        {"viewer_path": CLONE_VIEWER_PATH},
    )
    log(f"[OK] iframe stable({target.get('version')}) viewer_path 已重指向冻结克隆")
    return True


def step3_register_beta(api_base: str) -> bool:
    """③ POST 注册 iframe@beta 作开发源（指向开发目录）。"""
    engines = get_engines(api_base)
    beta = [e for e in engines if e.get("engine_key") == "iframe" and e.get("version") == "beta"]
    if beta:
        b = beta[0]
        if b.get("viewer_path") != DEV_VIEWER_PATH:
            http_json(
                "PUT",
                f"{api_base}/api/v1/render-engines/{b['id']}",
                {"viewer_path": DEV_VIEWER_PATH},
            )
            log("[OK] iframe@beta 已更新开发源路径")
        else:
            log("[OK] iframe@beta 已存在且指向开发源（无需变更）")
        return True
    payload = {
        "engine_key": "iframe",
        "version": "beta",
        "engine_kind": "iframe",
        "viewer_path": DEV_VIEWER_PATH,
        "status": "beta",
        "priority": 50,
        "is_active": True,
        "display_name": "Viewer26 开发源(beta)",
    }
    http_json("POST", f"{api_base}/api/v1/render-engines", payload)
    log("[OK] 已注册 iframe@beta 作开发源（指向开发目录）")
    return True


def _setup_stdout() -> None:
    """Windows GBK 控制台下，强制 stdout/stderr 用 utf-8 避免编码崩溃。"""
    try:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8")
        if hasattr(sys.stderr, "reconfigure"):
            sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


def main() -> int:
    _setup_stdout()
    parser = argparse.ArgumentParser(description="隔离冻结 iframe stable 引擎")
    parser.add_argument("--api-base", default=os.environ.get("WEB3D_API_BASE", "http://localhost:8000"))
    parser.add_argument("--no-refresh", action="store_true", help="克隆已存在时跳过文件系统复制")
    args = parser.parse_args()

    log(f"API base: {args.api_base}")
    log(f"开发源: {DEV_SOURCE}")

    ok_fs = step1_freeze_fs(not args.no_refresh)
    if not ok_fs:
        return 1

    try:
        step2_repoint_stable(args.api_base)
        step3_register_beta(args.api_base)
        log("[DONE] 冻结流程完成（dev 源 = iframe@beta / 生产稳定 = 冻结克隆，已物理隔离）")
        return 0
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "ignore") if e.fp else ""
        log(f"[ERR] 后端 API 调用失败 {e.code}: {detail}")
        log("   文件系统冻结已完成；DB 两步因后端错误跳过，修复后重跑本脚本即可。")
        return 2
    except urllib.error.URLError as e:
        log(f"[WARN] 后端不可达（{e.reason}）：仅完成 ① 文件系统隔离。")
        log("   DB 两步（重指向 stable + 注册 beta）待后端在线后重跑本脚本。")
        return 3


if __name__ == "__main__":
    sys.exit(main())

# -*- coding: utf-8 -*-
"""源码备份包过滤规则单测：该带的必须带，不该带的一个都不能带。"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import ops_center as ops

MUST_INCLUDE = [
    "backend/app/main.py",
    "backend/requirements.txt",
    "backend/.env.example",
    "backend/seed/web3d.db",
    "src/web-frontend/package.json",
    "src/web-frontend/vite.config.ts",
    "src/web-frontend/src/main.tsx",
    "src/web-frontend/public/favicon.svg",
    "mobile-apps/capacitor-app/package.json",
    "mobile-apps/capacitor-app/android/app/src/main/AndroidManifest.xml",
    "mobile-apps/harmonyos/entry/src/main/module.json5",
    "scripts/verify-ops-center.mjs",
    "package.json",
    "启动本地开发.bat",
    # 启动脚本直接调用：缺了会误判"端口被占用"直接退出（2026-11-12 实测踩到）
    "tests/clean-port.ps1",
    # 手机端 App 本体是手写源码（不是 dist 产物），必须带
    "mobile-apps/capacitor-app/www/index.html",
    "mobile-apps/capacitor-app/www/engine-core.js",
    "mobile-apps/capacitor-app/www/vendor/three.module.js",
    "mobile-apps/capacitor-app/scripts/serve.mjs",
    # 格式转换服务（3001）
    "services/splat-convert-service/src/index.js",
    "services/splat-convert-service/package.json",
]

MUST_EXCLUDE_MARKERS = [
    "node_modules/",
    "__pycache__/",
    "backend/static/",
    "backend/models/",
    "backend/uploads/",
    "src/supersplat/",
    "src/supersplat-viewer/",
    "src/opensource/",
    "src/editor/",
    "src/splat-transform/",
    "src/web-frontend/dist/",
    "src/web-frontend/test-artifacts/",
    "src/web-frontend/tests/out/",
    "mobile-apps/capacitor-app/www/models/",
    "mobile-apps/capacitor-app/www/viewer26/",
    "mobile-apps/capacitor-app/www/test-artifacts/",
    ".env\n",
    ".apk",
    ".map",
]


def test_source_backup_rules():
    rels = [rel for _, rel in ops._iter_source_files(include_db=True)]
    missing = [m for m in MUST_INCLUDE if m not in rels]
    assert not missing, f"源码包漏了关键文件：{missing}"
    # 真实 env（含密钥）不能进包（.env.example 可以）
    assert "backend/.env" not in rels and ".env" not in rels
    TOP_EXCLUDED = ("backend/static/", "backend/models/", "backend/uploads/",
                    "src/supersplat/", "src/supersplat-viewer/", "src/opensource/",
                    "src/editor/", "src/splat-transform/")
    SUB_EXCLUDED = ("node_modules/", "__pycache__/", "src/web-frontend/dist/",
                    "src/web-frontend/test-artifacts/", "src/web-frontend/tests/out/",
                    "mobile-apps/capacitor-app/www/models/", "mobile-apps/capacitor-app/www/viewer26/",
                    "mobile-apps/capacitor-app/www/viewer-next/",
                    "mobile-apps/capacitor-app/www/test-artifacts/")
    bad = [r for r in rels
           if r.startswith(TOP_EXCLUDED) or any(m in r for m in SUB_EXCLUDED)
           or r.endswith((".apk", ".map", ".log"))]
    assert not bad, f"源码包误带了不该带的：{bad[:5]}"
    # .db 只允许两份：开发库 + 种子库（测试库/历史副本是噪声）
    dbs = {r for r in rels if r.endswith(".db")}
    assert dbs <= {"backend/web3d.db", "backend/seed/web3d.db"}, f"源码包混入了其他数据库：{dbs}"
    # 数据库按开关
    assert "backend/web3d.db" in rels
    rels2 = [rel for _, rel in ops._iter_source_files(include_db=False)]
    assert "backend/web3d.db" not in rels2
    # 规模合理（代码包不该超过 400MB 解压）
    total = sum(p.stat().st_size for p, _ in ops._iter_source_files(include_db=True) if p.is_file())
    assert total < 400 * 1024 ** 2, f"源码包过大：{total / 1048576:.0f}MB"


GENERATED_IN_ZIP = {"README-源码备份-解压运行.md", "SOURCE-MANIFEST.txt"}


def test_contract_entries_exist_and_are_included():
    """契约（记录在册的必需项）必须：①仓库里真实存在 ②打包过滤规则真的会带上它。

    这条测试是"漏项"的守门员：新增启动依赖时若忘了加白名单，这里会红。
    """
    items = ops.REQUIRED_PKG_ENTRIES
    assert len(items) >= 40, f"必需项太少，疑似被误删：{len(items)}"
    rels = {rel for _, rel in ops._iter_source_files(include_db=True)}
    missing_local, missing_pack = [], []
    for kind, path, _label in items:
        if path in GENERATED_IN_ZIP:
            continue
        p = ops.ROOT / path
        if not (p.is_dir() if kind == "dir" else p.is_file()):
            missing_local.append(path)
            continue
        if kind == "file" and path not in rels:
            missing_pack.append(path)
        elif kind == "dir" and not any(r.startswith(path + "/") for r in rels):
            missing_pack.append(path)
    assert not missing_local, f"契约里登记了仓库中不存在的路径（打包必然失败）：{missing_local}"
    assert not missing_pack, f"契约登记了但打包规则没带（会缺项）：{missing_pack}"


def test_verify_pack_zip_detects_missing(tmp_path):
    """缺项必须被事后开包核对抓出来（不允许'看起来成功'）。"""
    import zipfile
    good = tmp_path / "good.zip"
    with zipfile.ZipFile(good, "w") as z:
        z.writestr("package.json", "{}")
        z.writestr("backend/app/main.py", "")
    r = ops.verify_pack_zip(good)
    assert r["ok"] is False
    assert r["passed"] < r["total"]
    assert any(m["path"] == "backend/app/main.py" and m["ok"] for m in r["items"])
    assert any(m["path"] == "启动本地开发.bat" for m in r["missing"])
    # 全部项都在 → 通过
    full = tmp_path / "full.zip"
    with zipfile.ZipFile(full, "w") as z:
        for kind, path, _ in ops.REQUIRED_PKG_ENTRIES:
            z.writestr(path if kind == "file" else f"{path}/x.txt", "")
    r2 = ops.verify_pack_zip(full)
    assert r2["ok"] is True and r2["passed"] == r2["total"]


def test_pack_contract_api_shape():
    c = ops.pack_contract()
    assert c["count"] == len(ops.REQUIRED_PKG_ENTRIES)
    assert all({"kind", "path", "label"} <= set(i) for i in c["items"])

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

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
前后端源码打包备份（不含 node_modules / venv / 模型资产 / 上传 / 密钥 / 数据库）。
- 范围：src/（前端全部源码）+ backend/（后端全部源码）+ 仓库根关键构建/部署/配置文件
- 排除：node_modules、venv、__pycache__、.pytest_cache、dist、build、models(资产)、uploads、covers、*.db、*.log、.env(密钥)
- 读取的是「当前工作区」文件内容（含未提交修改），确保不丢失在改代码
输出：D:/HBuilderProjects/web3D/backups/web3d-code-YYYYMMDD-HHMM.zip
"""
import os, sys, subprocess, zipfile, datetime, fnmatch

REPO = r"D:/HBuilderProjects/web3D"
OUT_DIR = os.path.join(REPO, "backups")
os.makedirs(OUT_DIR, exist_ok=True)

# 仓库根白名单（精确文件名）
ROOT_FILES = {
    "package.json", "package-lock.json", ".env.example", "README.md",
    "README.en.md", "LICENSE", "vitest.config.ts", ".gitignore",
    ".gitmodules", ".gitmodules_fix_tmp", "deploy.sh", "deploy.bat",
    "build-backend-only.bat", "build-offline.bat", "restart-backend.sh",
    "停止系统.bat", "重启系统.bat", "启动本地开发.bat",
}
# 仓库根白名单目录
ROOT_DIRS = {"scripts/", "services/", ".github/"}

# 额外排除片段（git ls-files 已忽略 node_modules/venv/models/uploads/.env/db 等）
EXCLUDE_FRAGMENTS = ["/covers/", "/node_modules/", "/venv/", "/.venv/",
                     "/__pycache__/", "/.pytest_cache/", "/dist/", "/build/"]
EXCLUDE_EXT = {".db", ".log"}
MAX_FILE_BYTES = 200 * 1024 * 1024  # 单文件 >200MB 跳过并告警

def scope_ok(p):
    if p.startswith("src/") or p.startswith("backend/"):
        return True
    base = p.split("/", 1)[0] + "/" if "/" in p else p
    if base in ROOT_DIRS:
        return True
    if p in ROOT_FILES:
        return True
    return False

def excluded(p):
    for f in EXCLUDE_FRAGMENTS:
        if f in p:
            return True
    ext = os.path.splitext(p)[1].lower()
    if ext in EXCLUDE_EXT:
        return True
    if p.endswith("backend/.env") or p == ".env":
        return True
    return False

def main():
    # 获取 git 跟踪文件清单（已尊重 .gitignore）
    r = subprocess.run(["git", "-C", REPO, "ls-files"],
                       capture_output=True, text=True, encoding="utf-8")
    if r.returncode != 0:
        print("git ls-files 失败:", r.stderr, file=sys.stderr)
        sys.exit(1)
    all_files = [l for l in r.stdout.splitlines() if l.strip()]
    candidates = [f for f in all_files if scope_ok(f) and not excluded(f)]

    ts = datetime.datetime.now().strftime("%Y%m%d-%H%M")
    out_path = os.path.join(OUT_DIR, f"web3d-code-{ts}.zip")

    n = 0
    total_bytes = 0
    skipped = []
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED,
                         strict_timestamps=False) as z:
        for rel in candidates:
            full = os.path.join(REPO, rel)
            if not os.path.isfile(full):
                skipped.append((rel, "not-found"))
                continue
            try:
                sz = os.path.getsize(full)
            except OSError:
                skipped.append((rel, "stat-error"))
                continue
            if sz > MAX_FILE_BYTES:
                skipped.append((rel, f"{sz//1024//1024}MB>limit"))
                continue
            # 用 unix 风格存档路径，避免 Windows 盘符泄漏
            arcname = rel.replace("\\", "/")
            try:
                with open(full, "rb") as fh:
                    data = fh.read()
                z.writestr(arcname, data)
                n += 1
                total_bytes += sz
            except Exception as e:
                skipped.append((rel, f"read-error:{e}"))
    print(f"已写入: {out_path}")
    print(f"文件数: {n}  源码体积(压缩前): {total_bytes/1024/1024:.1f} MB")
    if skipped:
        print(f"跳过 {len(skipped)} 项（缺失/超限/读错）:")
        for s, r in skipped[:30]:
            print(f"  - {s}  [{r}]")
    # 同时写一份清单
    manifest = out_path + ".manifest.txt"
    with open(manifest, "w", encoding="utf-8") as m:
        m.write(f"web3D 前后端源码备份\n生成时间: {ts}\n文件数: {n}\n")
        m.write("范围: src/ + backend/ + 根部署/配置文件\n")
        m.write("排除: node_modules/venv/models/uploads/covers/.env/*.db/*.log\n\n")
        for rel in candidates:
            if os.path.isfile(os.path.join(REPO, rel)):
                m.write(rel + "\n")
    print(f"清单: {manifest}")

if __name__ == "__main__":
    main()

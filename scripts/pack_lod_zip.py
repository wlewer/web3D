# -*- coding: utf-8 -*-
"""
pack_lod_zip.py — 把 backend converted 的 LOD 目录打包成「手机端可直读」的 LOD zip
═══════════════════════════════════════════════════════════════════════════════
用法:
    python scripts/pack_lod_zip.py <LOD目录> [输出.zip]
例:
    python scripts/pack_lod_zip.py models/converted/lodtest D:/ export/lodtest.zip

铁律（手机端 lod-import.js / convert-sw.js 依赖，改前必读）:
  1. zip【根目录】必须直接是 lod-meta.json + 瓦片子目录（勿把整个目录名再套一层文件夹,
     否则手机端报"根目录缺 lod-meta.json"）。
  2. 必须用 ZIP_STORED（仅存储/不压缩）打包: webp/json 本身已是压缩格式, store 无体积
     损失; 而手机端读取走 Blob.slice 纯切片, 零解压依赖——旧内核 WebView 没有
     DecompressionStream 也能用。deflate 打包虽可导入, 但打开时旧内核会 503 拒绝。
  3. 校验 lod-meta.json 内 fileIndex 引用的瓦片是否都在包内, 缺瓦片=打开后黑屏,
     直接 fail 快速暴露。
"""
import json
import os
import sys
import zipfile

# Windows GBK 控制台兼容：强制 UTF-8 输出，否则含 ✅/❌ 的提示会 UnicodeEncodeError
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass


def fail(msg):
    print("❌ " + msg)
    sys.exit(1)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    src = sys.argv[1].rstrip("/\\")
    out = sys.argv[2] if len(sys.argv) > 2 else src.rstrip("/\\") + ".zip"
    meta_path = os.path.join(src, "lod-meta.json")
    if not os.path.isfile(meta_path):
        fail("目录里没有 lod-meta.json: %s（请选 converted 的 LOD 产物目录）" % src)

    # 收集所有文件（相对路径用 / 分隔，zip 规范）
    files = []
    for root, _dirs, names in os.walk(src):
        for n in names:
            full = os.path.join(root, n)
            rel = os.path.relpath(full, src).replace("\\", "/")
            if rel == "status.json" or rel == "input.ply":
                continue  # 建造过程产物，不入包（省体积）
            files.append((full, rel))
    if "lod-meta.json" not in [r for _f, r in files]:
        fail("lod-meta.json 未被收集到（异常）")

    # 校验 lod-meta 引用的瓦片是否齐全（缺瓦片=打开后黑屏，必须早失败）
    with open(meta_path, "rb") as f:
        meta = json.loads(f.read().decode("utf-8"))
    names_in_zip = set(r for _f, r in files)
    referenced = set()

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ("file", "filename", "path") and isinstance(v, str):
                    referenced.add(v.replace("\\", "/"))
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    walk(meta)
    missing = sorted(x for x in referenced if x not in names_in_zip and not x.startswith("http"))
    if missing:
        fail("lod-meta 引用了 %d 个包外文件，前 5 个: %s" % (len(missing), ", ".join(missing[:5])))

    # store 打包（铁律 2）
    total = 0
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as z:
        for full, rel in sorted(files, key=lambda x: x[1]):
            z.write(full, rel)
            total += os.path.getsize(full)

    print("✅ 已打包: %s" % out)
    print("   文件数=%d  原始=%0.1f MB  zip=%0.1f MB（store 不压缩）" % (
        len(files), total / 1048576.0, os.path.getsize(out) / 1048576.0))
    print("   传到手机（微信/QQ 均可）→ APP 首页「导入 LOD 包」选择它 → 列表打开，离线可看。")


if __name__ == "__main__":
    main()

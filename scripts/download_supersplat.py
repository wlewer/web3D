#!/usr/bin/env python3
"""
SuperSplat 模型下载脚本（优化版）
从 superspl.at 下载 3D Gaussian Splatting 模型的所有分片文件

优化点：
- 多 CDN 源自动探测
- 动态文件列表（从 meta.json 推导）
- 下载重试机制
- 并行下载

用法:
    python download_supersplat.py <model_id> [--output <dir>]

示例:
    python download_supersplat.py 30269d18
    python download_supersplat.py 30269d18 --output ./my_models
"""

import os
import sys
import json
import time
import argparse
import urllib.request
import urllib.error
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed

# 多 CDN 源（按优先级）
CDN_MIRRORS = [
    "https://d28zzqy0iyovbz.cloudfront.net",
    "https://supersplat-cdn.b-cdn.net",
]

# 预览图 CDN
PREVIEW_BASE = "https://s3-eu-west-1.amazonaws.com/images.playcanvas.com/splat"

# 重试配置
MAX_RETRIES = 3
RETRY_BACKOFF = 2


def pick_cdn(model_id: str, version: int) -> str:
    """探测可用的 CDN，返回第一个能连通的基础 URL"""
    for cdn in CDN_MIRRORS:
        url = f"{cdn}/{model_id}/v{version}/meta.json"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=8):
                return cdn
        except Exception:
            continue
    return CDN_MIRRORS[0]


def build_url(model_id: str, version: int, filename: str, cdn: str = None) -> str:
    base = cdn or CDN_MIRRORS[0]
    return f"{base}/{model_id}/v{version}/{filename}"


def download_file(url: str, dest: Path, retries: int = MAX_RETRIES):
    """下载单个文件（带重试），返回 (成功, 大小/错误信息)"""
    last_error = ""
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = resp.read()
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            size_mb = len(data) / (1024 * 1024)
            if attempt > 1:
                print(f"    (第 {attempt} 次重试成功)")
            return True, size_mb
        except urllib.error.HTTPError as e:
            last_error = f"HTTP {e.code}"
            if e.code == 404:
                break
        except Exception as e:
            last_error = str(e)[:100]

        if attempt < retries:
            delay = RETRY_BACKOFF ** attempt
            time.sleep(delay)

    return False, last_error


def infer_files_from_meta(meta: dict) -> list:
    """从 meta.json 推导需要下载的分片文件列表"""
    files = set()
    v2_map = {
        "means":  ["means_l.webp", "means_u.webp"],
        "quats":  ["quats.webp"],
        "scales": ["scales.webp"],
    }
    if "sh" in meta or any(k.startswith("sh") for k in meta):
        files.add("sh0.webp")
        sh_meta = meta.get("sh", {})
        if isinstance(sh_meta, dict) and sh_meta.get("bandwidth", 0) > 0:
            files.add("shN_centroids.webp")
            files.add("shN_labels.webp")

    for key, fnames in v2_map.items():
        if key in meta:
            for fn in fnames:
                files.add(fn)

    if not files:
        files.update([
            "means_l.webp", "means_u.webp",
            "quats.webp", "scales.webp",
            "sh0.webp", "shN_centroids.webp", "shN_labels.webp",
            "colors.webp", "opacities.webp",
        ])

    return sorted(files)


def print_model_info(meta: dict) -> None:
    count = meta.get("count", "?")
    version = meta.get("version", "?")
    generator = meta.get("asset", {}).get("generator", "unknown")

    print(f"\n{'='*50}")
    print(f"  模型信息")
    print(f"{'='*50}")
    print(f"  格式版本:   v{version}")
    print(f"  高斯点数:   {count:,}")
    print(f"  生成工具:   {generator}")

    means = meta.get("means", {})
    mins = means.get("mins", [])
    maxs = means.get("maxs", [])
    if mins and maxs:
        print(f"  包围盒:")
        print(f"    X: [{mins[0]:.3f}, {maxs[0]:.3f}]")
        print(f"    Y: [{mins[1]:.3f}, {maxs[1]:.3f}]")
        print(f"    Z: [{mins[2]:.3f}, {maxs[2]:.3f}]")

    shN = meta.get("shN", {})
    if shN:
        print(f"  SH 高频:     {shN.get('count', '?')} 质心, {shN.get('bands', '?')} bands")
    print(f"{'='*50}\n")


def main():
    parser = argparse.ArgumentParser(
        description="下载 SuperSplat 3D Gaussian Splatting 模型"
    )
    parser.add_argument("model_id", help="模型 ID (如 30269d18)")
    parser.add_argument("--output", "-o", default=None, help="输出目录")
    parser.add_argument("--version", "-v", type=int, default=1, help="模型版本号")
    parser.add_argument("--no-preview", action="store_true", help="跳过预览图下载")
    args = parser.parse_args()

    model_id = args.model_id
    version = args.version
    output_dir = Path(args.output or f"supersplat_{model_id}")

    # 探测 CDN
    print(f"目标模型: {model_id} (v{version})")
    cdn = pick_cdn(model_id, version)
    print(f"使用 CDN:  {cdn}")

    # 1. 下载 meta.json
    meta_url = build_url(model_id, version, "meta.json", cdn)
    meta_path = output_dir / "meta.json"

    print(f"\n[1/3] 下载 meta.json...")
    success, result = download_file(meta_url, meta_path)
    if not success:
        print(f"  ✗ 失败: {result}")
        sys.exit(1)
    print(f"  ✓ meta.json ({result:.2f} MB)")

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    print_model_info(meta)

    # 2. 动态推断文件列表
    file_list = infer_files_from_meta(meta)
    print(f"[2/3] 下载 {len(file_list)} 个分片文件...")

    files_to_download = []
    for fname in file_list:
        url = build_url(model_id, version, fname, cdn)
        dest = output_dir / fname
        files_to_download.append((fname, url, dest))

    if not args.no_preview:
        preview_url = f"{PREVIEW_BASE}/{model_id}/v{version}/xl.webp"
        files_to_download.append(("preview.webp", preview_url, output_dir / "preview.webp"))

    total_size = 0.0
    ok_count = 0
    fail_count = 0

    with ThreadPoolExecutor(max_workers=4) as executor:
        future_map = {
            executor.submit(download_file, url, dest): fname
            for fname, url, dest in files_to_download
        }
        for future in as_completed(future_map):
            fname = future_map[future]
            try:
                ok, size = future.result()
                if ok:
                    ok_count += 1
                    total_size += size
                    print(f"  ✓ {fname} ({size:.2f} MB)")
                else:
                    fail_count += 1
                    print(f"  ✗ {fname} - {size}")
            except Exception as e:
                fail_count += 1
                print(f"  ✗ {fname} - {e}")

    # 3. 汇总
    print(f"\n[3/3] {'='*42}")
    print(f"  完成！成功: {ok_count}  失败: {fail_count}")
    print(f"  总大小:   {total_size:.2f} MB")
    print(f"  保存位置: {output_dir.resolve()}")
    if fail_count > 0:
        print(f"  ⚠ 部分文件下载失败（可能格式不匹配），已跳过的文件不影响使用")

    print(f"""
下一步 - 转换为标准格式:

  splat-transform {output_dir / 'meta.json'} {output_dir / 'output.ply'}    # PLY
  splat-transform {output_dir / 'meta.json'} {output_dir / 'viewer.html'}  # 独立查看器
""")


if __name__ == "__main__":
    main()

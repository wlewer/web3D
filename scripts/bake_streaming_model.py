#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
bake_streaming_model.py —— 把后端生成的流式模型(meta.json + 7×webp)拷入手机端离线目录

核心目的：打通「后端生成工具 → 手机端离线流式模型」的最后一公里（"拷入"步骤脚本化）。
手机端 viewer 期望的格式即 SuperSplat 流式 webp 格式：meta.json(version2) + 7 个 *.webp
（means_l / means_u / quats / scales / sh0 / shN_centroids / shN_labels），与后端
`model_convert.py` 的 AUTO 模式 + `splat_client` / `splat-transform` 生成物完全一致。

两种来源：
  --source <ply>   直接调用后端同款生成器 splat-transform 从源 PLY 生成（离线、无需起服务）
  --task   <uuid>  复用 backend models/converted/{uuid}/ 中已完成的转换产物

产出：
  mobile-apps/capacitor-app/www/models/streaming/{name}/meta.json + *.webp
  mobile-apps/capacitor-app/www/models.json 追加/更新一条 streaming 记录（thumb 留空，画廊自动占位）

用法示例：
  python scripts/bake_streaming_model.py --source mobile-apps/capacitor-app/www/models/butterfly.ply \
      --name butterfly-gs --title "AI蝴蝶·流式" --en "Butterfly Streaming"
  python scripts/bake_streaming_model.py --task 0fa2d803-0ed6-4830-9bb8-438e75e6a1b1 \
      --name demo-gs --title "演示模型"
"""
import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent          # 项目根 D:\HBuilderProjects\web3D
WWW = ROOT / "mobile-apps/capacitor-app" / "www"                    # 手机端静态资源
MODELS_CONVERTED = ROOT / "models" / "converted"       # 后端转换产物目录
WEBP_KEYS = ("means", "quats", "scales", "sh0", "shN")  # meta.json 中可能引用 webp 的字段


def find_splat_transform() -> str:
    """定位后端同款生成器 splat-transform（全局 CLI，与 backend-node 包装的是同一库）"""
    for candidate in ("splat-transform.cmd", "splat-transform"):
        p = shutil.which(candidate)
        if p:
            return p
    # Windows 常见全局安装位置
    roast = Path.home() / "AppData" / "Roaming" / "npm" / "splat-transform.cmd"
    if roast.exists():
        return str(roast)
    raise SystemExit(
        "未找到 splat-transform。请先安装：npm i -g @playcanvas/splat-transform\n"
        "（后端 model_convert.py 的 AUTO 模式也依赖它或其 Node 服务 backend-node :3001）"
    )


def generate_from_source(source: Path, out_dir: Path, iters: int) -> None:
    """调用 splat-transform 从源 PLY 生成 meta.json + webp（与后端回退路径一致）"""
    tool = find_splat_transform()
    out_dir.mkdir(parents=True, exist_ok=True)
    meta = out_dir / "meta.json"
    # 注意：-w 写 webp 纹理；-i 迭代次数（model_convert.py 用 1）
    cmd = [tool, str(source), str(meta), "-w", "-i", str(iters)]
    print(f"[生成] {' '.join(cmd)}")
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0 or not meta.exists():
        err = (r.stderr or r.stdout or "")[:600]
        raise SystemExit(f"生成失败 (exit={r.returncode}): {err}")
    print(f"[生成] OK -> {meta}")


def copy_from_task(task_id: str, out_dir: Path) -> None:
    """复用 backend models/converted/{task_id}/ 中已完成的 meta.json + webp"""
    src = MODELS_CONVERTED / task_id
    meta = src / "meta.json"
    if not meta.exists():
        raise SystemExit(f"转换任务不存在或无 meta.json: {src}")
    out_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy(meta, out_dir / meta.name)
    count = 0
    for w in src.glob("*.webp"):
        shutil.copy(w, out_dir / w.name)
        count += 1
    print(f"[拷入] 任务 {task_id}: meta.json + {count} 个 webp")


def validate_meta(out_dir: Path) -> int:
    """校验 meta.json 有效性：count>0 且所有引用的 webp 文件存在。返回总字节数。"""
    meta = out_dir / "meta.json"
    data = json.loads(meta.read_text(encoding="utf-8"))
    count = data.get("count", 0)
    if count <= 0:
        raise SystemExit(f"meta.json count<=0，生成可能失败: {meta}")
    missing = []
    for key, val in data.items():
        if isinstance(val, dict) and "files" in val:
            for f in val["files"]:
                if not (out_dir / f).exists():
                    missing.append(f)
    if missing:
        raise SystemExit(f"meta.json 引用缺失文件: {missing[:5]}")
    total = sum(f.stat().st_size for f in out_dir.iterdir()
                if f.is_file() and f.suffix in (".json", ".webp"))
    print(f"[校验] count={count}, webp 齐全, 总字节={total}")
    return total


def update_manifest(name: str, title: str, en: str, desc: str, path: str, size: int) -> None:
    """幂等更新 www/models.json：已存在则覆盖，否则追加。thumb 留空→画廊自动占位。"""
    mj = WWW / "models.json"
    if not mj.exists():
        raise SystemExit(f"models.json 不存在: {mj}")
    models = json.loads(mj.read_text(encoding="utf-8"))
    rec = {
        "id": name,
        "name": title,
        "en": en or title,
        "category": "流式加载",
        "format": "streaming",
        "engine": "SuperSplat",
        "size": size,
        "path": path,
        "thumb": "",
        "desc": desc or "",
        "techTags": ["streaming"],
        "streaming": True,
    }
    existing = next((m for m in models if m.get("id") == name), None)
    if existing:
        existing.update(rec)
        print(f"[清单] 更新已存在记录 id={name}")
    else:
        models.append(rec)
        print(f"[清单] 新增记录 id={name}")
    mj.write_text(json.dumps(models, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="把后端生成的流式模型拷入手机端离线目录")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--source", help="源 PLY/SPZ/SOG/SPLAT 文件路径（调用 splat-transform 生成）")
    src.add_argument("--task", help="backend models/converted/{uuid} 已完成转换任务 id（直接拷入）")
    ap.add_argument("--name", required=True, help="目标模型 id（目录名，如 butterfly-gs）")
    ap.add_argument("--title", required=True, help="中文名（models.json name）")
    ap.add_argument("--en", default="", help="英文名（models.json en）")
    ap.add_argument("--desc", default="", help="描述（models.json desc）")
    ap.add_argument("--iters", type=int, default=1, help="splat-transform 迭代次数（默认 1）")
    ap.add_argument("--www", default=str(WWW), help="手机端 www 目录（默认 mobile-apps/capacitor-app/www）")
    args = ap.parse_args()

    www = Path(args.www)
    out_dir = www / "models" / "streaming" / args.name
    rel_path = f"./models/streaming/{args.name}/meta.json"

    if args.source:
        generate_from_source(Path(args.source), out_dir, args.iters)
    else:
        copy_from_task(args.task, out_dir)

    size = validate_meta(out_dir)
    update_manifest(args.name, args.title, args.en, args.desc, rel_path, size)
    print(f"\n完成：{out_dir}")
    print(f"  模型数(流式) 将在画廊流式栏 +1；thumb 留空由画廊自动占位。")


if __name__ == "__main__":
    main()

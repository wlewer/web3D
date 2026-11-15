#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 supersplat-viewer26 的 index.js（单文件 bundle）按模块边界物理拆分成
backend/static/supersplat-viewer26/mods/ 下多个 .js 文件。

拆分策略（零改写内部代码）：
- 各模块文件作为「经典 <script>」按原行号顺序加载，共享全局作用域，
  语义等价于原单文件 bundle（顺序一致 => 顶层 const 执行顺序一致）。
- L0 引擎内核整体抽为 vendor-engine.js（基本不碰）。
- M10 / M12 承载自研改动（CUSTOM_PATCHES.md），单独成文件便于二开。
- 仅去掉 `export { main };`（经典 script 不支持）与 sourceMappingURL 注释。
- 源文件权威副本: index - 副本.js

依赖: 无（仅标准库）。用法:
  python scripts/split-viewer26.py
"""
import os
import re

ROOT = r"d:/HBuilderProjects/web3D/backend/static/supersplat-viewer26"
BASE = os.path.join(ROOT, "index - 副本.js")
OUT = os.path.join(ROOT, "mods")

# (key, 文件名, 描述, 起始行(含), 结束行(含)) —— 行号来自 docs/07-产品文档/index.js模块拆分
MODULES = [
    ("L0",  "vendor-engine.js",   "L0 引擎内核 (PlayCanvas 官方，基本不碰)", 1, 78330),
    ("M01", "m01-input.js",       "M01 输入源与基础控制器", 78331, 78915),
    ("M02", "m02-collision.js",   "M02 碰撞系统", 78916, 80485),
    ("M03", "m03-ui.js",          "M03 界面UI与本地化", 80486, 82109),
    ("M04", "m04-annotations.js", "M04 标注系统", 82110, 82871),
    ("M05", "m05-camera.js",      "M05 相机控制器与动画", 82872, 84480),
    ("M06", "m06-camera-mgr.js",  "M06 相机管理与镜头捕获", 84481, 84960),
    ("M07", "m07-debug.js",       "M07 调试面板", 84961, 85296),
    ("M08", "m08-navigation.js",  "M08 导航交互与输入设备", 85297, 86470),
    ("M09", "m09-pick.js",        "M09 拾取与调试可视化", 86471, 88370),
    ("M10", "m10-renderer.js",    "M10 渲染后处理与主查看器 (含自研:相机/LOD/SplatParser ★)", 88371, 88919),
    ("M11", "m11-xr.js",          "M11 XR扩展", 88920, 89875),
    ("M12", "m12-entry.js",       "M12 主入口与消息协议 (含自研:postMessage/camera广播/pick ★)", 89876, 90976),
]

os.makedirs(OUT, exist_ok=True)
with open(BASE, encoding="utf-8", errors="replace", newline="") as f:
    lines = f.read().split("\n")
print(f"源文件总行数: {len(lines)}")


def fix_bounds(body):
    """修复模块边界切断多行注释的问题（仅注入成对注释，不改变运行语义）：
    - 首行以 */ 开头（上一模块开了 /* 未关）-> 前置一个 /* 配对；
    - 末行以 /* 开头且非单行完整注释（本模块开了 /* 未关）-> 后置一个 */ 配对。
    """
    if body and body[0].lstrip().startswith("*/"):
        body = ["/* 跨模块注释配对(split 工具注入)"] + body
    if body and body[-1].lstrip().startswith("/*") and "*/" not in body[-1]:
        body = body + ["跨模块注释配对(split 工具注入) */"]
    return body

# 安全检测: 经典 script 不支持的语法
if any("import.meta" in l for l in lines):
    print("[警告] 源文件含 import.meta —— 经典 script 不支持，需替换")
static_imp = [i + 1 for i, l in enumerate(lines) if re.match(r"\s*import\s+[A-Za-z_{]", l)]
if static_imp:
    print(f"[警告] 源文件含静态 import 行: {static_imp[:10]}")
else:
    print("[OK] 无静态 import / import.meta，可经典 script 加载")

total = 0
for key, fname, desc, lo, hi in MODS if False else MODULES:
    if lo < 1 or hi > len(lines) or lo > hi:
        raise SystemExit(f"行号越界: {key} {lo}~{hi}")
    body = [l for l in lines[lo - 1:hi] if not l.strip().startswith("//# sourceMappingURL")]
    body = fix_bounds(body)
    if key == "M12":
        body = [l for l in body if not l.strip().startswith("export {")]
    header = (
        f"/* ===== {desc} =====\n"
        f" * 物理拆分模块 ({key})\n"
        f" * 原始范围: index.js 第 {lo}~{hi} 行  (源: index - 副本.js)\n"
        f" * 加载方式: 经典 <script> 顺序加载，与相邻模块共享全局作用域\n"
        f" * 改动约定: 可直接编辑本文件；自研改动标 ★ 并同步 CUSTOM_PATCHES.md\n"
        f" */\n"
    )
    with open(os.path.join(OUT, fname), "w", encoding="utf-8", newline="\n") as f:
        f.write(header + "\n".join(body) + "\n")
    total += len(body)
    print(f"  -> {fname:20s} 行 {len(body):5d}  [{lo}~{hi}]")

print(f"拆分完成，mods/ 共 {total} 行（含头部注释）")

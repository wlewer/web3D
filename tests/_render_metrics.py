"""
真实渲染帧的客观度量（配合 _deep_render_probe.mjs 的整页截图）
=============================================================
为什么需要它：截图"看起来黑"是主观判断；同一条流水线在"加载中/稀疏骨架/全量"
三种状态下的像素分布完全不同，必须用可复现的指标区分，否则探针的 3~5 秒快照
很容易把加载中当成"坏"、把坏当成"加载中"。

指标口径（全图，含编辑器面板，所以都看**相对差异**而不是绝对值）：
  · meanY      平均亮度（0~255）
  · nonBlack%  亮度 > 18 的像素占比 —— 判断"整屏黑"
  · mid%       亮度 30~220 的像素占比 —— 判断"有内容但不过曝"
  · edge%      梯度 > 12 的像素占比 —— 判断"有结构/噪声"，纯渐变背景≈0
  · stdY       亮度标准差 —— 判断画面层次（纯黑≈0）

用法：py tests/_render_metrics.py out.png [more.png...]  → 每行一个 JSON
"""
import json
import sys

import numpy as np
from PIL import Image


def metrics(path: str) -> dict:
    img = Image.open(path).convert('RGB')
    a = np.asarray(img, dtype=np.float32)
    # 亮度（Rec.601）
    y = a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114
    gy, gx = np.gradient(y)
    edge = np.hypot(gx, gy)
    total = y.size
    return {
        'file': path,
        'w': int(img.width),
        'h': int(img.height),
        'meanY': round(float(y.mean()), 1),
        'stdY': round(float(y.std()), 1),
        'nonBlackPct': round(float((y > 18).sum() * 100 / total), 1),
        'midPct': round(float(((y > 30) & (y < 220)).sum() * 100 / total), 1),
        'edgePct': round(float((edge > 12).sum() * 100 / total), 1),
    }


if __name__ == '__main__':
    for p in sys.argv[1:]:
        try:
            print(json.dumps(metrics(p), ensure_ascii=False))
        except Exception as exc:  # noqa: BLE001
            print(json.dumps({'file': p, 'error': str(exc)}, ensure_ascii=False))

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""视频抽帧的主体分割预处理：高饱和主体（红/黄/绿）保留，其余涂黑。

为什么涂黑：openSplat 的 auto-mask 只在四角纯色一致时生效；
把背景统一涂成纯黑后，管线会自动生成背景掩码，避免训练时重建背景噪点。
适合“彩色玩偶 + 杂物背景”的手持视频；阈值可用 --sat/--val 调整。

用法：
  python scripts/segment_subject_frames.py --src .workbuddy/video_std_long --out .workbuddy/video_seg_long
"""
import argparse
import shutil
from pathlib import Path

import cv2
import numpy as np


def _fill_holes(mask: np.ndarray) -> np.ndarray:
    """只填充不与图像边界连通的孔洞（粉色鼻子/嘴这类低饱和区域）。"""
    h, w = mask.shape
    inv = np.where(mask > 0, 0, 255).astype(np.uint8)
    flood = inv.copy()
    fmask = np.zeros((h + 2, w + 2), np.uint8)
    cv2.floodFill(flood, fmask, (0, 0), 128)
    holes = np.where(flood == 255, 255, 0).astype(np.uint8)
    return cv2.bitwise_or(mask, holes)


def build_mask(img: np.ndarray, sat_min: int, val_min: int) -> np.ndarray:
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    sat = hsv[:, :, 1]
    val = hsv[:, :, 2]
    # 高饱和且不太暗 → 玩偶的绒面/刺绣；货架纸盒偏灰白、手偏低饱和
    m = ((sat >= sat_min) & (val >= val_min)).astype(np.uint8) * 255
    # 闭运算填刺绣孔洞，再开运算去细碎噪点
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, k, iterations=2)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)), iterations=1)
    # 只保留最大的主体连通块（玩偶占画面主体）
    n, labels, stats, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    if n <= 1:
        return _fill_holes(m)
    areas = [(stats[i, cv2.CC_STAT_AREA], i) for i in range(1, n)]
    _, best = max(areas)
    keep = (labels == best).astype(np.uint8) * 255
    # 去掉边缘毛刺（开运算），再补内部孔洞
    keep = cv2.morphologyEx(keep, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)), iterations=1)
    return _fill_holes(keep)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--sat", type=int, default=90)
    ap.add_argument("--val", type=int, default=50)
    ap.add_argument("--motion", action="store_true", help="叠加时域运动约束，剔除静态背景")
    ap.add_argument("--motion-thresh", type=int, default=14)
    ap.add_argument("--keep-bg", action="store_true", help="仅输出掩码，不涂黑背景")
    ap.add_argument("--rembg", action="store_true", help="用 rembg(u2netp) 语义抠图（适合彩色主体+杂物背景）")
    ap.add_argument("--rembg-model", default="u2netp")
    ap.add_argument("--alpha-matting", action="store_true",
                    help="rembg 三区图 alpha matting（前景/背景阈值 + 腐蚀），改善毛绒/发丝边缘")
    args = ap.parse_args()

    src = Path(args.src)
    out = Path(args.out)
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True, exist_ok=True)
    files = sorted(p for p in src.iterdir() if p.suffix.lower() in (".png", ".jpg", ".jpeg"))
    if not files:
        raise SystemExit("源目录没有图片")

    gray_stack = []
    if args.motion:
        for p in files:
            im = cv2.imread(str(p), cv2.IMREAD_GRAYSCALE)
            if im is not None:
                gray_stack.append(cv2.GaussianBlur(im, (7, 7), 0))
        median_gray = np.median(np.stack(gray_stack), axis=0).astype(np.uint8) if gray_stack else None
    else:
        median_gray = None

    session = None
    if args.rembg:
        from rembg import new_session
        session = new_session(args.rembg_model)

    ratios = []
    for p in files:
        img = cv2.imread(str(p))
        if img is None:
            continue
        if session is not None:
            from rembg import remove
            from PIL import Image
            _kw = {}
            if args.alpha_matting:
                _kw = dict(
                    alpha_matting=True,
                    alpha_matting_foreground_threshold=240,
                    alpha_matting_background_threshold=10,
                    alpha_matting_erode_size=10,
                )
            rgba = remove(Image.open(str(p)), session=session, post_process_mask=True, **_kw)
            alpha = np.array(rgba.split()[-1])
            if args.alpha_matting:
                # 细边缘：腐蚀 1px 去掉半透明毛边，再二值化
                alpha = cv2.erode(alpha, np.ones((2, 2), np.uint8), iterations=1)
            mask = (alpha > 128).astype(np.uint8) * 255
        else:
            mask = build_mask(img, args.sat, args.val)
        if median_gray is not None:
            gray = cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (7, 7), 0)
            diff = cv2.absdiff(gray, median_gray)
            moving = (diff > args.motion_thresh).astype(np.uint8) * 255
            moving = cv2.dilate(moving, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)), iterations=2)
            constrained = cv2.bitwise_and(mask, moving)
            if (constrained > 0).mean() > 0.02:  # 运动区域太少则退回颜色掩码（避免整帧丢失）
                mask = constrained
                mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)), iterations=2)
                mask = _fill_holes(mask)
        ratios.append(float((mask > 0).mean()))
        if args.keep_bg:
            cv2.imwrite(str(out / (p.stem + "_mask.png")), mask)
        else:
            out_img = np.where(mask[:, :, None] > 0, img, 0)
            cv2.imwrite(str(out / p.name), out_img)
    print({"frames": len(files), "subject_ratio_min": round(min(ratios), 3),
           "max": round(max(ratios), 3), "mean": round(sum(ratios) / len(ratios), 3)})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

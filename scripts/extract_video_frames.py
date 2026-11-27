#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Video → training frames (deterministic, mirrors the video-imgs UI filters).

Rules:
  - sample at target fps (default 1)
  - drop blurry frames (Laplacian variance < min-lap, default 30)
  - drop near-duplicates vs last kept frame (mean abs diff < min-diff, default 2)
  - cap at max-frames (default 60), lossless PNG
  - write extract_meta.json (per-frame t/lap/diff) for traceability

Usage:
  python scripts/extract_video_frames.py --video "D:/APP-WEB/video/龙.mp4" \
    --out backend/uploads/media/frames/long_1fps --fps 1
"""
import argparse
import json
import os

import cv2
import numpy as np


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--video', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--fps', type=float, default=1.0)
    ap.add_argument('--min-lap', type=float, default=30.0)
    ap.add_argument('--min-diff', type=float, default=2.0)
    ap.add_argument('--max-frames', type=int, default=60)
    ap.add_argument('--prefix', default='frame')
    ap.add_argument('--strategy', choices=['first', 'uniform-sharp'], default='first',
                    help='first=顺序截取前 N 帧（旧行为）；uniform-sharp=全长分桶后取每桶最清晰帧')
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    cap = cv2.VideoCapture(args.video)
    if not cap.isOpened():
        raise SystemExit(f'cannot open video: {args.video}')
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 30
    step = max(1, round(src_fps / max(0.1, args.fps)))
    if args.strategy == 'uniform-sharp':
        # 全长扫描 → 时间分桶 → 每桶取最清晰帧：避免长视频只截前 N 帧导致角度覆盖不足
        cand = []
        last, i = None, 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if i % step == 0:
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                lap = float(cv2.Laplacian(gray, cv2.CV_64F).var())
                small = cv2.resize(gray, (64, 114))
                diff = 0.0 if last is None else float(np.mean(np.abs(small.astype(np.float32) - last.astype(np.float32))))
                if lap >= args.min_lap and (last is None or diff >= args.min_diff):
                    cand.append({'t': i / src_fps, 'lap': lap, 'diff': diff, 'frame': frame})
                    last = small
            i += 1
        cap.release()
        if not cand:
            raise SystemExit('uniform-sharp: 没有满足阈值的帧')
        n = min(args.max_frames, len(cand))
        chosen = []
        for b in range(n):
            lo = int(len(cand) * b / n)
            hi = max(lo + 1, int(len(cand) * (b + 1) / n))
            bucket = cand[lo:hi]
            chosen.append(max(bucket, key=lambda x: x['lap']))
        kept, meta = [], []
        for idx, c in enumerate(chosen, start=1):
            name = f'{args.prefix}_{idx:04d}.png'
            ok, buf = cv2.imencode('.png', c['frame'])
            if not ok:
                continue
            buf.tofile(os.path.join(args.out, name))
            kept.append(name)
            meta.append({'name': name, 't': round(c['t'], 2), 'lap': round(c['lap'], 1), 'diff': round(c['diff'], 1)})
        with open(os.path.join(args.out, 'extract_meta.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'source': os.path.basename(args.video), 'src_fps': src_fps, 'target_fps': args.fps,
                'min_lap': args.min_lap, 'min_diff': args.min_diff, 'max_frames': args.max_frames,
                'strategy': args.strategy, 'candidates': len(cand),
                'kept': len(kept), 'frames': meta,
            }, f, ensure_ascii=False, indent=2)
        print(json.dumps({'kept': len(kept), 'out': args.out, 'src_fps': src_fps, 'candidates': len(cand)}, ensure_ascii=False))
        return
    kept, meta, last, i = [], [], None, 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if i % step == 0:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            lap = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            small = cv2.resize(gray, (64, 114))
            diff = 0.0 if last is None else float(np.mean(np.abs(small.astype(np.float32) - last.astype(np.float32))))
            if lap >= args.min_lap and (last is None or diff >= args.min_diff):
                name = f'{args.prefix}_{len(kept) + 1:04d}.png'
                # cv2.imwrite 在 Windows 中文路径会静默失败；用 imencode+tofile 保证落盘
                ok, buf = cv2.imencode('.png', frame)
                if not ok:
                    continue
                buf.tofile(os.path.join(args.out, name))
                kept.append(name)
                meta.append({'name': name, 't': round(i / src_fps, 2), 'lap': round(lap, 1), 'diff': round(diff, 1)})
                last = small
            if len(kept) >= args.max_frames:
                break
        i += 1
    cap.release()
    with open(os.path.join(args.out, 'extract_meta.json'), 'w', encoding='utf-8') as f:
        json.dump({
            'source': os.path.basename(args.video), 'src_fps': src_fps, 'target_fps': args.fps,
            'min_lap': args.min_lap, 'min_diff': args.min_diff, 'max_frames': args.max_frames,
            'kept': len(kept), 'frames': meta,
        }, f, ensure_ascii=False, indent=2)
    print(json.dumps({'kept': len(kept), 'out': args.out, 'src_fps': src_fps}, ensure_ascii=False))


if __name__ == '__main__':
    main()

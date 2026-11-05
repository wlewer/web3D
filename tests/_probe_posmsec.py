"""实测：顺序 read 后 CAP_PROP_POS_MSEC 是否等于真实帧时间戳（决定 P1 命中判定依据）"""
import cv2, subprocess, sys, json, shutil, os
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / 'tests' / '_tmp_pos'
WORK.mkdir(parents=True, exist_ok=True)
src = WORK / 'a.mp4'
if not src.exists():
    # 用 cv2 自己造，避免依赖 ffmpeg
    w = cv2.VideoWriter(str(src), cv2.VideoWriter_fourcc(*'mp4v'), 30.0, (320, 240))
    for i in range(300):
        import numpy as np
        w.write(np.full((240, 320, 3), i % 255, dtype='uint8'))
    w.release()
cap = cv2.VideoCapture(str(src))
fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
rows = []
idx = 0
while idx < 12:
    ok, fr = cap.read()
    if not ok: break
    t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
    rows.append({'idx': idx, 'pos_msec_sec': round(t, 4), 'idx_over_fps': round(idx / fps, 4),
                 'pixel': int(fr[0, 0, 0])})
    idx += 1
cap.release()
# 再测：单次 seek 到 5s 后顺序 read，首帧时间戳
cap = cv2.VideoCapture(str(src))
cap.set(cv2.CAP_PROP_POS_MSEC, 5000)
after = []
for k in range(5):
    ok, fr = cap.read()
    if not ok: break
    after.append({'k': k, 'pos_msec_sec': round(cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0, 4),
                  'pixel': int(fr[0, 0, 0])})
cap.release()
print(json.dumps({'src_fps': fps, 'declared_frames': n, 'sequence': rows,
                  'after_seek_5s': after}, ensure_ascii=False, indent=2))

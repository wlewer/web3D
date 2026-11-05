"""临时取证脚本 2：ffmpeg fps 滤镜帧数公式 + VFR 行为（用完可删）"""
import json
import subprocess
import sys
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests' / '_tmp_ff'))
import imageio_ffmpeg  # noqa: E402

FF = imageio_ffmpeg.get_ffmpeg_exe()
WORK = ROOT / 'tests' / '_tmp_ffmedia'
WORK.mkdir(parents=True, exist_ok=True)
OUTD = WORK / 'ff2'
OUTD.mkdir(exist_ok=True)


def run(cmd, timeout=600):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def count_fps_filter(src, fps):
    for f in OUTD.glob('*.jpg'):
        f.unlink()
    p = run([FF, '-y', '-i', str(src), '-vf', f'fps={fps}', '-q:v', '5', str(OUTD / 'a_%05d.jpg')])
    return len(list(OUTD.glob('*.jpg'))), p.returncode


def cv2_seek_count(src, fps):
    cap = cv2.VideoCapture(str(src))
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    dur = n / src_fps if n else 0.0
    interval = 1.0 / fps
    cnt = 0
    cur = 0.0
    while cur <= dur + 1e-9:
        cap.set(cv2.CAP_PROP_POS_MSEC, int(cur * 1000))
        ok, _ = cap.read()
        if not ok:
            break
        cnt += 1
        cur += interval
    cap.release()
    return cnt, round(dur, 4)


res = {'cases': [], 'vfr': {}}

# ── A) 帧数公式矩阵 ──
cases = [(30.0, 4), (28.55, 4), (10.0, 4), (6.0, 4), (6.0, 2.5), (10.0, 3), (28.55, 5), (12.0, 7)]
for dur, fps in cases:
    src = WORK / f'c_{str(dur).replace(".", "_")}.mp4'
    if not src.exists():
        run([FF, '-y', '-f', 'lavfi', '-i', f'testsrc2=size=640x360:rate=30:duration={dur}',
             '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', str(src)])
    n_ff, rc = count_fps_filter(src, fps)
    n_cv, real_dur = cv2_seek_count(src, fps)
    res['cases'].append({
        'src_dur': dur, 'cv2_dur': real_dur, 'fps': fps,
        'ffmpeg_fps_frames': n_ff, 'cv2_seek_frames': n_cv,
        'formula_floor_plus1': int((real_dur / (1 / fps)) + 1e-6) + 1,
        'formula_ceil_minus_eps': int(-(-(real_dur * fps - 1e-9) // 1)),
    })

# ── B) VFR 源：cv2 seek vs ffmpeg fps ──
vfr = WORK / 'vfr.mp4'
if not vfr.exists():
    # 前 5s 30fps + 后 5s 10fps → 真实 VFR
    run([FF, '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=5',
         '-vf', 'fps=10', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', str(WORK / 'p2.mp4')])
    run([FF, '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=5',
         '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', str(WORK / 'p1.mp4')])
    lst = WORK / 'vfr.txt'
    lst.write_text(f"file '{WORK / 'p1.mp4'}'\nfile '{WORK / 'p2.mp4'}'\n", encoding='utf-8')
    run([FF, '-y', '-f', 'concat', '-safe', '0', '-i', str(lst), '-c', 'copy', str(vfr)])

cap = cv2.VideoCapture(str(vfr))
src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
cap.release()
n_cv_vfr, dur_vfr = cv2_seek_count(vfr, 4)
n_ff_vfr, rc_vfr = count_fps_filter(vfr, 4)
res['vfr'] = {
    'container_fps': round(src_fps, 3), 'declared_frames': n,
    'declared_duration': dur_vfr,
    'cv2_seek_frames_at_4fps': n_cv_vfr,
    'ffmpeg_fps_frames_at_4fps': n_ff_vfr,
    'theoretical_4fps': int(dur_vfr * 4) + 1,
}

print(json.dumps(res, ensure_ascii=False, indent=2))
(ROOT / 'tests' / 'data' / '_probe_fps_formula.json').write_text(
    json.dumps(res, ensure_ascii=False, indent=2), encoding='utf-8')

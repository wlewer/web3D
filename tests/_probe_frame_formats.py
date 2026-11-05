"""临时取证脚本：视频格式支持矩阵 + 抽帧方式性能对比（用完可删）

用法：.venv312/Scripts/python.exe tests/_probe_frame_formats.py
输出：tests/data/_probe_frame_formats.json
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests' / '_tmp_ff'))
import imageio_ffmpeg  # noqa: E402

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
WORK = ROOT / 'tests' / '_tmp_ffmedia'
WORK.mkdir(parents=True, exist_ok=True)
OUT = ROOT / 'tests' / 'data'
OUT.mkdir(parents=True, exist_ok=True)

# 后端 media.py:61 VIDEO_EXTS 白名单（20 项）
EXTS = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v', '.flv', '.wmv',
        '.3gp', '.ts', '.mts', '.m2ts', '.vob', '.ogv', '.dv', '.gif',
        '.rm', '.rmvb', '.asf', '.f4v']

# 每种扩展名的 ffmpeg 生成参数（None = FFmpeg 无该编码器，无法造样本）
GEN = {
    '.mp4':  ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28'],
    '.mov':  ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28'],
    '.avi':  ['-c:v', 'mpeg4', '-q:v', '5'],
    '.mkv':  ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28'],
    '.webm': ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-crf', '40', '-b:v', '0'],
    '.m4v':  ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28'],
    '.flv':  ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-f', 'flv'],
    '.wmv':  ['-c:v', 'wmv2', '-q:v', '8', '-f', 'asf'],
    '.3gp':  ['-c:v', 'mpeg4', '-q:v', '8', '-s', '320x240', '-f', '3gp'],
    '.ts':   ['-c:v', 'mpeg2video', '-q:v', '8', '-f', 'mpegts'],
    '.mts':  ['-c:v', 'mpeg2video', '-q:v', '8', '-f', 'mpegts'],
    '.m2ts': ['-c:v', 'mpeg2video', '-q:v', '8', '-f', 'mpegts'],
    '.vob':  ['-c:v', 'mpeg2video', '-q:v', '8', '-f', 'vob'],
    '.ogv':  ['-c:v', 'libtheora', '-q:v', '5'],
    '.dv':   ['-c:v', 'dvvideo', '-s', '720x576', '-r', '25', '-pix_fmt', 'yuv411p', '-f', 'dv'],
    '.gif':  ['-vf', 'fps=10,scale=320:-1', '-f', 'gif'],
    '.rm':   None,
    '.rmvb': None,
    '.asf':  ['-c:v', 'wmv2', '-q:v', '8', '-f', 'asf'],
    '.f4v':  ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-f', 'flv'],
}

result = {'ffmpeg': FFMPEG, 'ffmpeg_ver': None, 'formats': {}, 'perf': {}}

r = subprocess.run([FFMPEG, '-version'], capture_output=True, text=True, timeout=20)
result['ffmpeg_ver'] = r.stdout.splitlines()[0] if r.stdout else ''


def run(cmd, timeout=180):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


# ── 1) 造 6s 小样本（格式矩阵用） ──
src_small = WORK / 'src_small.mp4'
if not src_small.exists():
    run([FFMPEG, '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=6',
         '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p', str(src_small)])

# ── 2) 格式矩阵：生成 → cv2 打开 → 读帧 ──
for ext in EXTS:
    item = {'gen': 'skip', 'cv2_open': None, 'cv2_fps': None, 'cv2_frames': None,
            'cv2_read_first': None, 'cv2_read_mid': None, 'note': ''}
    args = GEN.get(ext)
    dst = WORK / f'sample{ext}'
    if args is None:
        item['gen'] = 'no-encoder'
        item['note'] = 'FFmpeg 无对应编码器，无法造样本（需真实素材验证）'
        result['formats'][ext] = item
        continue
    if not dst.exists():
        p = run([FFMPEG, '-y', '-i', str(src_small), *args, str(dst)])
        if p.returncode != 0 or not dst.exists():
            item['gen'] = 'fail'
            item['note'] = (p.stderr or '')[-300:]
            result['formats'][ext] = item
            continue
    item['gen'] = 'ok'
    item['size_kb'] = round(dst.stat().st_size / 1024, 1)
    cap = cv2.VideoCapture(str(dst))
    item['cv2_open'] = bool(cap.isOpened())
    if item['cv2_open']:
        item['cv2_fps'] = round(cap.get(cv2.CAP_PROP_FPS), 3)
        item['cv2_frames'] = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        ok, fr = cap.read()
        item['cv2_read_first'] = bool(ok) and fr is not None
        n = item['cv2_frames']
        if n > 2:
            cap.set(cv2.CAP_PROP_POS_FRAMES, n // 2)
            ok2, fr2 = cap.read()
            item['cv2_read_mid'] = bool(ok2) and fr2 is not None
    cap.release()
    result['formats'][ext] = item

# ── 3) 性能对比：30s 1080p30 源，fps=4 抽帧 ──
src_big = WORK / 'src_big.mp4'
if not src_big.exists():
    run([FFMPEG, '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=30',
         '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', str(src_big)])

FPS_TARGET = 4.0
interval = 1.0 / FPS_TARGET
perf = {}

# 3a) 项目现状：cv2 逐点 CAP_PROP_POS_MSEC seek
cap = cv2.VideoCapture(str(src_big))
vdur = cap.get(cv2.CAP_PROP_FRAME_COUNT) / max(1e-6, cap.get(cv2.CAP_PROP_FPS))
t0 = time.perf_counter()
cnt = 0
cur = 0.0
while cur <= vdur:
    cap.set(cv2.CAP_PROP_POS_MSEC, int(cur * 1000))
    ok, fr = cap.read()
    if not ok:
        break
    cnt += 1
    cur += interval
perf['cv2_seek'] = {'frames': cnt, 'sec': round(time.perf_counter() - t0, 2), 'duration': round(vdur, 3)}
cap.release()

# 3b) cv2 顺序解码（一次遍历，按时间戳保留）
cap = cv2.VideoCapture(str(src_big))
fps_src = cap.get(cv2.CAP_PROP_FPS) or 30.0
t0 = time.perf_counter()
cnt = 0
idx = 0
next_t = 0.0
while True:
    ok, fr = cap.read()
    if not ok:
        break
    t = idx / fps_src
    if t + 1e-9 >= next_t:
        cnt += 1
        next_t += interval
    idx += 1
perf['cv2_sequential'] = {'frames': cnt, 'sec': round(time.perf_counter() - t0, 2)}
cap.release()

# 3c) ffmpeg select 滤镜（等价语义：每隔 1/fps 秒取第一帧）
outdir = WORK / 'ff_out'
outdir.mkdir(exist_ok=True)
for f in outdir.glob('*.jpg'):
    f.unlink()
sel = f"select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,{interval})'"
t0 = time.perf_counter()
p = run([FFMPEG, '-y', '-i', str(src_big), '-vf', sel, '-fps_mode', 'passthrough',
         '-q:v', '3', str(outdir / 'f_%05d.jpg')], timeout=600)
sec_ff = round(time.perf_counter() - t0, 2)
n_ff = len(list(outdir.glob('*.jpg')))
perf['ffmpeg_select'] = {'frames': n_ff, 'sec': sec_ff, 'rc': p.returncode,
                         'err_tail': (p.stderr or '')[-200:] if p.returncode else ''}

# 3d) ffmpeg fps 滤镜（业界 3DGS 标准写法，语义不同：按时间轴重采样）
for f in outdir.glob('*.jpg'):
    f.unlink()
t0 = time.perf_counter()
p2 = run([FFMPEG, '-y', '-i', str(src_big), '-vf', f'fps={FPS_TARGET}',
          '-q:v', '3', str(outdir / 'g_%05d.jpg')], timeout=600)
sec_ff2 = round(time.perf_counter() - t0, 2)
perf['ffmpeg_fps_filter'] = {'frames': len(list(outdir.glob('*.jpg'))), 'sec': sec_ff2, 'rc': p2.returncode}

result['perf'] = perf
result['expect_frames'] = int((vdur / interval) + 1e-6) + 1

(OUT / '_probe_frame_formats.json').write_text(
    json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(result, ensure_ascii=False, indent=2))

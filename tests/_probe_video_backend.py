import json, shutil, subprocess, sys
out = {}
try:
    import cv2
    out['cv2_version'] = cv2.__version__
    bi = cv2.getBuildInformation()
    for key in ('FFMPEG', 'GStreamer', 'V4L/V4L2', 'Video I/O'):
        for line in bi.splitlines():
            if line.strip().startswith(key):
                out[key] = line.strip()
                break
except Exception as e:
    out['cv2_error'] = repr(e)
for mod in ('av', 'decord', 'imageio_ffmpeg', 'ffmpeg', 'torchcodec'):
    try:
        m = __import__(mod)
        out[f'mod_{mod}'] = getattr(m, '__version__', 'installed')
    except Exception as e:
        out[f'mod_{mod}'] = 'MISSING'
for exe in ('ffmpeg', 'ffprobe'):
    p = shutil.which(exe)
    out[f'exe_{exe}'] = p or 'MISSING'
if out.get('exe_ffmpeg', 'MISSING') != 'MISSING':
    try:
        r = subprocess.run(['ffmpeg', '-version'], capture_output=True, text=True, timeout=10)
        out['ffmpeg_ver'] = r.stdout.splitlines()[0] if r.stdout else ''
        r2 = subprocess.run(['ffmpeg', '-hide_banner', '-hwaccels'], capture_output=True, text=True, timeout=10)
        out['hwaccels'] = ' '.join(r2.stdout.split())
        r3 = subprocess.run(['ffmpeg', '-hide_banner', '-encoders'], capture_output=True, text=True, timeout=15)
        out['encoders_nvenc'] = 'h264_nvenc' in r3.stdout
    except Exception as e:
        out['ffmpeg_err'] = repr(e)
print(json.dumps(out, ensure_ascii=False, indent=2))

"""实测：不同分辨率下「顺序解码」vs「逐点 seek」抽 4fps 的耗时"""
import cv2, numpy as np, time, shutil, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
W = ROOT / 'tests' / '_tmp_perfres'
shutil.rmtree(W, ignore_errors=True); W.mkdir(parents=True)
def mk(w,h,frames=900,fps=30):
    p = W / f'v_{w}x{h}.mp4'
    vw = cv2.VideoWriter(str(p), cv2.VideoWriter_fourcc(*'mp4v'), float(fps), (w,h))
    img = np.zeros((h,w,3), dtype='uint8')
    for i in range(frames):
        img[:] = (i % 251)
        vw.write(img)
    vw.release(); return p
def seek_count(p, fps):
    cap = cv2.VideoCapture(str(p)); dur = 900/30.0; iv = 1.0/fps; cur=0.0; c=0
    out = W / 'o1'; shutil.rmtree(out, ignore_errors=True); out.mkdir()
    while cur <= dur + 1e-9:
        cap.set(cv2.CAP_PROP_POS_MSEC, int(cur*1000)); ok, fr = cap.read()
        if not ok: break
        cv2.imwrite(str(out/f'{c:05d}.jpg'), fr, [int(cv2.IMWRITE_JPEG_QUALITY), 92]); c+=1; cur+=iv
    cap.release(); return c
def seq_count(p, fps):
    cap = cv2.VideoCapture(str(p)); iv=1.0/fps; c=0; i=0; nxt=0.0; t0=0.0
    out = W / 'o2'; shutil.rmtree(out, ignore_errors=True); out.mkdir()
    while True:
        ok, fr = cap.read()
        if not ok: break
        t = i/30.0
        if t + 1e-6 >= nxt:
            cv2.imwrite(str(out/f'{c:05d}.jpg'), fr, [int(cv2.IMWRITE_JPEG_QUALITY), 92]); c+=1; nxt += iv
        i += 1
    cap.release(); return c
res = {}
for (w,h) in [(320,240),(1280,720),(1920,1080)]:
    p = mk(w,h)
    t0=time.perf_counter(); a = seek_count(p,4.0); ta=time.perf_counter()-t0
    t0=time.perf_counter(); b = seq_count(p,4.0); tb=time.perf_counter()-t0
    res[f'{w}x{h}'] = {'fps4_seek_s': round(ta,2), 'fps4_seq_s': round(tb,2),
                       'frames': [a,b], 'speedup': round(ta/max(tb,0.001),2)}
print(res)
shutil.rmtree(W, ignore_errors=True)

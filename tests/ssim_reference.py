"""
ssim_reference.py — 生成合成帧 + 用后端同款 cv2/skimage 计算权威基准值。
输出 tests/fixtures/ssim_frames.json（像素）与 ssim_ref.json（基准值），供
coverage-engine.test.cjs 做前端 JS 与后端 Python 的数值对照验证。

运行：.venv312/Scripts/python tests/ssim_reference.py
"""
import cv2, numpy as np, json, os
from skimage.metrics import structural_similarity as ssim

W, H = 160, 120

def orbit(k, N):
    """模拟相机绕拍：亮盘绕中心移动 → 相邻帧不同（有效位移）。"""
    img = np.zeros((H, W), np.uint8)
    ang = 2 * np.pi * k / N
    cv2.circle(img, (W // 2 + int(40 * np.cos(ang)), H // 2 + int(20 * np.sin(ang))), 10, 255, -1)
    return img

def sym():
    """旋转对称图案（同心圆）→ 相机纯旋转时画面不变（纯旋转死因）。"""
    img = np.zeros((H, W), np.uint8)
    for r in (20, 35, 50):
        cv2.circle(img, (W // 2, H // 2), r, 255, 2)
    return img

orbit_frames = [orbit(k, 12) for k in range(12)]
sym_frames = [sym() for _ in range(6)]
blurred = cv2.GaussianBlur(orbit_frames[0], (9, 9), 0)

def pan(k, N):
    """模拟相机平移：大色块在画面中明显移动 → 相邻帧 SSIM 应 < 0.92（有效位移）。"""
    img = np.zeros((H, W), np.uint8)
    x = int(10 + (W - 120) * k / (N - 1))
    cv2.rectangle(img, (x, 20), (x + 100, 100), 255, -1)
    return img

pan_frames = [pan(k, 6) for k in range(6)]

def lap(img):  # 对齐 cv2.Laplacian(gray, CV_64F).var()
    return float(cv2.Laplacian(img, cv2.CV_64F).var())

def ssim_pair(a, b):  # 对齐 skimage 默认 gaussian SSIM, data_range=255
    return float(ssim(a, b, data_range=255))

ref_orbit = [{"lap": lap(orbit_frames[k]), "ssim": ssim_pair(orbit_frames[k], orbit_frames[k + 1])}
             for k in range(len(orbit_frames) - 1)]
ref_sym = [{"lap": lap(sym_frames[k]), "ssim": ssim_pair(sym_frames[k], sym_frames[k + 1])}
           for k in range(len(sym_frames) - 1)]
ref_pan = [{"lap": lap(pan_frames[k]), "ssim": ssim_pair(pan_frames[k], pan_frames[k + 1])}
           for k in range(len(pan_frames) - 1)]

frames = {"orbit": [f.tolist() for f in orbit_frames],
          "sym": [f.tolist() for f in sym_frames],
          "blurred": blurred.tolist(),
          "pan": [f.tolist() for f in pan_frames]}
ref = {"orbit": ref_orbit, "sym": ref_sym, "pan": ref_pan,
       "blurredLap": lap(blurred), "orbit0Lap": lap(orbit_frames[0])}

here = os.path.dirname(os.path.abspath(__file__))
fx = os.path.join(here, "fixtures")
os.makedirs(fx, exist_ok=True)
with open(os.path.join(fx, "ssim_frames.json"), "w") as f:
    json.dump(frames, f)
with open(os.path.join(fx, "ssim_ref.json"), "w") as f:
    json.dump(ref, f, indent=2)

print("orbit frames:", len(orbit_frames), "pairs:", len(ref_orbit))
print("orbit ssim range:", round(min(p["ssim"] for p in ref_orbit), 4),
      "~", round(max(p["ssim"] for p in ref_orbit), 4))
print("pan ssim range (应<0.92):", round(min(p["ssim"] for p in ref_pan), 4),
      "~", round(max(p["ssim"] for p in ref_pan), 4))
print("sym ssim (应≈1):", round(ref_sym[0]["ssim"], 4))
print("blurredLap:", round(ref["blurredLap"], 2), "orbit0Lap:", round(ref["orbit0Lap"], 2))
print("fixtures written ->", fx)

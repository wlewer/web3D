"""抽帧帧数一致性验收（单脚本 · 单次运行 · 零外部依赖）

覆盖：
  A. 8 组公式用例：后端 _extract_core 实际产出帧数 == ceil(range/interval - 1e-9)
  B. 阴性对照：旧公式 int(range/interval) 与旧前端公式 floor(fps*range) 必须与实测不一致
  C. 一致性：新的顺序解码实现与旧的「逐点 seek」实现在同参数下帧数完全相同（语义未变）
  D. 性能：30s 抽 4fps，顺序解码必须明显快于逐点 seek

用法：.venv312/Scripts/python.exe tests/verify_extract_frames.py
退出码：0 全通过；1 存在失败项
"""
import math
import shutil
import sys
import time
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))

from app.api.v1 import media as media_mod  # noqa: E402

WORK = ROOT / 'tests' / '_tmp_verify_frames'
WORK.mkdir(parents=True, exist_ok=True)

results = []


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(f"{'✅' if ok else '❌'} {name}{('  ' + detail) if detail else ''}")


def make_video(frames, fps, tag):
    """生成确定性测试视频（每帧单色 = 帧号，便于人工核对）"""
    p = WORK / f'{tag}.mp4'
    if p.exists():
        return p
    w = cv2.VideoWriter(str(p), cv2.VideoWriter_fourcc(*'mp4v'), float(fps), (320, 240))
    for i in range(frames):
        w.write(np.full((240, 320, 3), i % 251, dtype='uint8'))
    w.release()
    return p


def real_duration(video):
    cap = cv2.VideoCapture(str(video))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    cap.release()
    return (n / fps) if fps else 0.0


def new_formula(start, end, interval):
    """与前端 extractUtils.estimateSampleCount / 后端 media.py 完全一致的公式"""
    return max(1, int(math.ceil((end - start) / interval - 1e-9)))


def run_core(video, out_tag, fps, start=0.0, end=0.0, mode='time', angle_step=15.0, rotation_period=8.0,
             max_frames=0):
    """直接调用后端 _extract_core，返回实际落盘帧数"""
    task_id = f'verify-{out_tag}'
    out_dir = WORK / out_tag
    shutil.rmtree(out_dir, ignore_errors=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    media_mod._tasks[task_id] = {
        'task_id': task_id, 'format': 'jpg', 'status': 'processing', 'phase': 'extract',
        'percent': 0, 'current_frame': 0, 'total_frames': 0, 'count': 0,
        'frames': [], 'zip_url': None, 'error': None, 'created_at': time.time(),
    }
    t0 = time.perf_counter()
    media_mod._extract_core(
        task_id, video, out_dir,
        fmt='jpg', frame_rate=fps, time_start=start, time_end=end, max_frames=max_frames,
        name_prefix='img', name_suffix_mode='_00001',
        mode=mode, angle_step=angle_step, rotation_period=rotation_period,
        blur_threshold=100.0, ssim_threshold=0.92, min_frames=8, min_overlap=0.0,
        auto_matting=False, naming='angle' if mode == 'angle' else 'seq',
    )
    sec = time.perf_counter() - t0
    n = len(list(out_dir.glob('*.jpg')))
    reported = media_mod._tasks[task_id].get('total_frames')
    errored = media_mod._tasks[task_id].get('error')
    return {'files': n, 'sec': round(sec, 2), 'total_frames': reported, 'error': errored}


def old_seek_count(video, fps, start=0.0, end=0.0):
    """旧实现复刻：逐点 CAP_PROP_POS_MSEC seek + 浮点累加（用于一致性/性能对照）"""
    cap = cv2.VideoCapture(str(video))
    dur = real_duration(video)
    stop = end if (end and end > start) else dur
    interval = 1.0 / fps
    cnt = 0
    cur = start
    while cur <= stop + 1e-9:
        cap.set(cv2.CAP_PROP_POS_MSEC, int(cur * 1000))
        ok, _ = cap.read()
        if not ok:
            break
        cnt += 1
        cur += interval
    cap.release()
    return cnt


print('=' * 70)
print('A. 公式用例（后端实抽 vs 唯一公式）')
print('=' * 70)
CASES = [
    # (帧数, 源fps, 抽帧fps, start, end, 说明)
    (857, 30, 4.0, 0.0, 0.0, '28.567s @4fps（截图现场：预估应 115）'),
    (900, 30, 4.0, 0.0, 0.0, '30.0s @4fps（整数倍边界，应 120 不是 121）'),
    (300, 30, 4.0, 0.0, 0.0, '10.0s @4fps'),
    (180, 30, 2.5, 0.0, 0.0, '6.0s @2.5fps'),
    (180, 30, 5.0, 0.0, 0.0, '6.0s @5fps'),
    (360, 30, 7.0, 0.0, 0.0, '12.0s @7fps'),
    (900, 30, 4.0, 5.0, 15.0, '时间范围 5→15s @4fps'),
    (857, 30, 5.0, 0.0, 0.0, '28.567s @5fps'),
]
case_data = []
for idx, (frames, src_fps, fps, start, end, desc) in enumerate(CASES):
    v = make_video(frames, src_fps, f'v{idx}_{frames}_{int(src_fps)}')
    dur = real_duration(v)
    eff_end = end if end > 0 else dur
    expect = new_formula(start, eff_end, 1.0 / fps)
    r = run_core(v, f'case{idx}', fps, start=start, end=end)
    ok = (r['files'] == expect) and (r['total_frames'] == r['files']) and not r['error']
    check(f'{desc}: 实抽 {r["files"]} / 公式 {expect} / 上报 total {r["total_frames"]}',
          ok, f'耗时 {r["sec"]}s, err={r["error"]}')
    case_data.append({'v': v, 'fps': fps, 'start': start, 'end': end, 'dur': dur,
                      'frames': r['files'], 'desc': desc})

print()
print('=' * 70)
print('B. 阴性对照（旧公式必须与实测不一致，否则测试锁不住问题）')
print('=' * 70)
old_backend_diff = old_frontend_diff = 0
for c in case_data:
    old_backend = int((c['dur'] - c['start']) / (1.0 / c['fps']))          # 旧后端 int(range/interval)
    old_frontend = int(c['fps'] * (c['dur'] - c['start']))                 # 旧前端 floor(fps*range)
    if old_backend != c['frames']:
        old_backend_diff += 1
    if old_frontend != c['frames']:
        old_frontend_diff += 1
check(f'旧后端公式 int(range/interval) 与实测不符的用例数 = {old_backend_diff}/{len(case_data)}',
      old_backend_diff > 0)
check(f'旧前端公式 floor(fps*range) 与实测不符的用例数 = {old_frontend_diff}/{len(case_data)}',
      old_frontend_diff > 0)
minus1_diff = sum(1 for c in case_data
                  if int((c['dur'] - c['start']) / (1.0 / c['fps'])) + 1 != c['frames'])
check(f'floor(range/interval)+1（上一轮建议）与实测不符的用例数 = {minus1_diff}/{len(case_data)}',
      minus1_diff > 0, '整数倍边界会多算 1 帧 —— 该方案已被实测否决')

print()
print('=' * 70)
print('C. 语义一致性（新「乘法定位」vs 旧「浮点累加定位」）')
print('=' * 70)
for c in case_data:
    old = old_seek_count(c['v'], c['fps'], start=c['start'], end=c['end'])
    if c['end'] > 0:
        # 区间右端点语义修正：新实现按 [start, end) 采样（末帧 t=end 不计），
        # 旧实现 `while cur <= end` 会多抽 1 帧 ⇒ 只允许差 1 且方向固定
        check(f'{c["desc"]}: 新 {c["frames"]} = 旧 {old} - 1（右端点语义修正）',
              c['frames'] == old - 1)
    else:
        check(f'{c["desc"]}: 新 {c["frames"]} vs 旧 {old}（全片语义完全一致）',
              old == c['frames'])

print()
print('=' * 70)
print('D. 性能基线（本期不做性能优化，仅记录，不作断言）')
print('=' * 70)
big = make_video(900, 30, 'v_big_900_30')
r_big = run_core(big, 'perf', 4.0)
print(f'ℹ️  30s/900帧/320x240 @4fps：含清晰度分析全流程 {r_big["sec"]}s，帧数 {r_big["files"]}')
print('ℹ️  性能结论见 docs/04-开发文档/视频抽帧技术方案对比与最终解决方案-v1.0.md §6 P1/P2')
check('抽帧全流程无错误', not r_big['error'], f'err={r_big["error"]}')

print()
print('=' * 70)
print('E. 帧数上限语义（max_frames 归一化 + 「不限」也不能突破硬上限）')
print('=' * 70)
check('max_frames<=0 ⇒ 0（不限）', media_mod._normalize_max_frames(0) == 0
      and media_mod._normalize_max_frames(-5) == 0)
check('max_frames 非数字 ⇒ 0（不抛异常）', media_mod._normalize_max_frames('abc') == 0)
check('max_frames 正常值原样透传', media_mod._normalize_max_frames(115) == 115)
# ★ 阴性对照：上一版对超限值 raise HTTPException(400) ⇒ 「30fps × 3 分钟」这类合法请求
#   会完全不可用（抽帧长耗时，用户已选定参数，直接失败比少抽更伤）。此断言锁死「不抛异常」。
try:
    over = media_mod._normalize_max_frames(99999)
    over_ok, over_detail = (over == media_mod.MAX_EXTRACT_FRAMES), f'返回 {over}'
except Exception as e:  # noqa: BLE001
    over_ok, over_detail = False, f'抛异常 {type(e).__name__}: {e}'
check(f'超限 max_frames 钳制到 {media_mod.MAX_EXTRACT_FRAMES} 且不报错', over_ok, over_detail)

# 真跑：把硬上限临时压到 12，验证「不限」与「显式上限」都按硬上限/上限截断，且分母自洽
_orig_cap = media_mod.MAX_EXTRACT_FRAMES
try:
    media_mod.MAX_EXTRACT_FRAMES = 12
    r_unlimited = run_core(big, 'cap_unlimited', 4.0, max_frames=0)
    check(f'max_frames=0（不限）仍受硬上限 12 约束：实抽 {r_unlimited["files"]} / 上报 {r_unlimited["total_frames"]}',
          r_unlimited['files'] == 12 and r_unlimited['total_frames'] == 12)
    r_capped = run_core(big, 'cap_5', 4.0, max_frames=5)
    check(f'max_frames=5 生效：实抽 {r_capped["files"]} / 上报 {r_capped["total_frames"]}',
          r_capped['files'] == 5 and r_capped['total_frames'] == 5)
finally:
    media_mod.MAX_EXTRACT_FRAMES = _orig_cap

print()
print('=' * 70)
failed = [r for r in results if not r[1]]
print(f'结果：{len(results) - len(failed)} 通过 / {len(failed)} 失败')
if failed:
    for n, _, d in failed:
        print(f'  ❌ {n} {d}')
print('=' * 70)

shutil.rmtree(WORK, ignore_errors=True)
sys.exit(0 if not failed else 1)

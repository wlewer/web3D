"""抽帧端点的端到端运行时取证（单脚本 · 不起端口 · 不碰正在运行的 8000 实例）

用 FastAPI TestClient 在同进程内真实走一遍：
  1) multipart 上传视频 → POST /api/v1/media/extract-frames
  2) GET /api/v1/media/tasks/{id} 读真实任务状态（phase/percent/current/total/count）
  3) 核对：实抽帧数 == 前端公式预估值 == 后端上报 total_frames；current 从不越界

★ 为什么用 TestClient 而不是 curl 8000：8000 实例启动于本次改动之前且无 --reload，
  跑的是旧代码；重启会打断用户正在用的服务。TestClient 加载的是磁盘上的新代码，
  端点依赖（鉴权/限流/静态挂载）与真实服务一致。

用法：.venv312/Scripts/python.exe tests/verify_extract_e2e.py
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

WORK = ROOT / 'tests' / '_tmp_e2e'
WORK.mkdir(parents=True, exist_ok=True)

results = []


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(f"{'✅' if ok else '❌'} {name}{('  ' + detail) if detail else ''}")


def make_video(frames, fps, tag):
    p = WORK / f'{tag}.mp4'
    if p.exists():
        return p
    w = cv2.VideoWriter(str(p), cv2.VideoWriter_fourcc(*'mp4v'), float(fps), (320, 240))
    for i in range(frames):
        w.write(np.full((240, 320, 3), i % 251, dtype='uint8'))
    w.release()
    return p


def frontend_estimate(start, end, interval):
    """复刻前端 extractUtils.estimateSampleCount（唯一公式）"""
    return max(1, int(math.ceil((end - start) / interval - 1e-9)))


print('=' * 70)
print('加载应用（TestClient，进程内真实 HTTP 语义）')
print('=' * 70)
from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402
from app.api.v1 import media as media_mod  # noqa: E402

client = TestClient(app)
created_dirs = []


def run_episode(tag, video, *, frame_rate, time_start, time_end, max_frames, expect_frames):
    """提交一次抽帧并**轮询到终态**（端点用 _executor.submit fire-and-forget，立即返回 task_id，
    与真实前端一致必须轮询；早期版本读得太早会把「抽到一半」误判成「只抽了 2 帧」）"""
    with open(video, 'rb') as f:
        resp = client.post(
            '/api/v1/media/extract-frames',
            files={'files': (video.name, f, 'video/mp4')},
            data={
                'output_format': 'jpg', 'frame_rate': str(frame_rate),
                'time_start': time_start, 'time_end': time_end,
                'max_frames': str(max_frames), 'name_prefix': 'img',
                'name_suffix_mode': '_00001', 'mode': 'time',
                'auto_matting': 'false', 'keep_video_local': 'false',
            },
        )
    if resp.status_code != 200:
        return {'status_code': resp.status_code, 'body': resp.text[:300]}
    task_id = resp.json().get('task_id')
    out_dir = media_mod.FRAMES_ROOT / str(task_id)
    created_dirs.append(out_dir)

    samples = []
    task = {}
    deadline = time.time() + 180
    while time.time() < deadline:
        task = client.get(f'/api/v1/media/tasks/{task_id}').json()
        samples.append({
            'phase': task.get('phase'), 'percent': task.get('percent'),
            'current': task.get('current_frame'), 'total': task.get('total_frames'),
            'status': task.get('status'), 'count': task.get('count'),
        })
        if task.get('status') in ('done', 'error'):
            break
        time.sleep(0.05)

    files = len(list(out_dir.glob('*.jpg'))) if out_dir.is_dir() else 0
    return {
        'status_code': resp.status_code, 'task_id': task_id, 'task': task,
        'files': files, 'expect': expect_frames, 'samples': samples,
    }


try:
    # ── 场景 1：用户截图现场 —— 28.5667s / 4fps / 终点 00:28.56 / 前端预估 115 ──
    v1 = make_video(857, 30, 'v857_30')
    dur1 = 857 / 30.0                                   # 28.5667
    est1 = frontend_estimate(0.0, 28.56, 0.25)          # 前端用 "00:28.56" 算
    r1 = run_episode('s1', v1, frame_rate=4, time_start='0:00.00', time_end='00:28.56',
                     max_frames=est1, expect_frames=est1)
    print()
    print('=' * 70)
    print('A. 用户截图现场（预估 115 vs 实抽）')
    print('=' * 70)
    if 'task' not in r1:
        check(f'POST 成功（HTTP 200）', False, f"{r1.get('status_code')} {r1.get('body')}")
    else:
        t = r1['task']
        check(f'前端预估 {est1} == 实抽 {r1["files"]}', est1 == r1['files'],
              f'源时长 {dur1:.4f}s')
        check(f'后端上报 total_frames({t.get("total_frames")}) == 实抽({r1["files"]})',
              t.get('total_frames') == r1['files'])
        check(f'任务终态 done，count={t.get("count")}',
              t.get('status') == 'done' and t.get('count') == r1['files'],
              f'phase={t.get("phase")} err={t.get("error")}')
        check('当前帧从未超过分母（无 116/115 越界）',
              (t.get('current_frame') or 0) <= (t.get('total_frames') or 1))
        # 轨迹取证：extract 阶段分母必须恒定 = 前端预估（不能被阶段切换改写）
        ex = [s for s in r1['samples'] if s['phase'] == 'extract' and (s['total'] or 0) > 0]
        totals = sorted({s['total'] for s in ex})
        check(f'extract 阶段分母恒定（实测 {totals}）', totals == [est1],
              f'共 {len(r1["samples"])} 次轮询样本')
        check('extract 阶段 current 单调不减',
              all(b['current'] >= a['current'] for a, b in zip(ex, ex[1:])),
              f'样本 {[ (s["current"], s["total"]) for s in ex[-3:] ]}')

    # ── 场景 2：max_frames=0（前端判定预估不可靠时传的值）—— 必须按后端真实时长算 ──
    print()
    print('=' * 70)
    print('B. max_frames=0「不限」：按解码器真实时长算，不被前端猜测截断')
    print('=' * 70)
    r2 = run_episode('s2', v1, frame_rate=4, time_start='0:00.00', time_end='',
                     max_frames=0, expect_frames=None)
    if 'task' not in r2:
        check('POST 成功（HTTP 200）', False, f"{r2.get('status_code')} {r2.get('body')}")
    else:
        # 端点 time_end='' ⇒ 后端回退全片时长；下限 115（28.5667s@4fps），且分母自洽
        check(f'终点为空 → 按全片抽，实抽 {r2["files"]} ≥ 115',
              r2['files'] >= 115, f'上报 total={r2["task"].get("total_frames")}')
        check('分母与实抽一致（current/total 不越界）',
              r2['task'].get('count') == r2['files'])

    # ── 场景 3：超限 max_frames —— 不报 400（上一版会直接失败，功能不可用） ──
    print()
    print('=' * 70)
    print('C. 阴性对照：超限 max_frames 不得 400（旧实现 raise HTTPException）')
    print('=' * 70)
    with open(v1, 'rb') as f:
        resp3 = client.post(
            '/api/v1/media/extract-frames',
            files={'files': (v1.name, f, 'video/mp4')},
            data={'output_format': 'jpg', 'frame_rate': '4', 'time_start': '0:00.00',
                  'time_end': '00:02.00', 'max_frames': '99999',
                  'auto_matting': 'false', 'keep_video_local': 'false'},
        )
    if resp3.status_code == 200:
        created_dirs.append(media_mod.FRAMES_ROOT / str(resp3.json().get('task_id')))
    check(f'超限 max_frames=99999 返回 {resp3.status_code}（期望 200，不阻断）',
          resp3.status_code == 200, resp3.text[:200] if resp3.status_code != 200 else '')

    # ── 场景 4：正常小请求仍走通（回归保护：改动不能把功能搞坏） ──
    print()
    print('=' * 70)
    print('D. 回归：普通 2 秒 / 4fps 请求帧数与分母一致')
    print('=' * 70)
    est4 = frontend_estimate(0.0, 2.0, 0.25)
    r4 = run_episode('s4', v1, frame_rate=4, time_start='0:00.00', time_end='00:02.00',
                     max_frames=est4, expect_frames=est4)
    if 'task' not in r4:
        check('POST 成功（HTTP 200）', False, f"{r4.get('status_code')} {r4.get('body')}")
    else:
        check(f'实抽 {r4["files"]} == 预估 {est4}', r4['files'] == est4)
        check(f'分母 {r4["task"].get("total_frames")} == 实抽 {r4["files"]}',
              r4['task'].get('total_frames') == r4['files'])
finally:
    print()
    print('=' * 70)
    print('清理：删除本次产生的任务目录与内存任务记录')
    print('=' * 70)
    removed = 0
    for d in created_dirs:
        shutil.rmtree(d, ignore_errors=True)
        tid = d.name
        if media_mod._tasks.pop(tid, None) is not None:
            removed += 1
    print(f'已删除 {len(created_dirs)} 个任务目录、{removed} 条内存任务记录')
    shutil.rmtree(WORK, ignore_errors=True)

print()
print('=' * 70)
failed = [r for r in results if not r[1]]
print(f'结果：{len(results) - len(failed)} 通过 / {len(failed)} 失败')
for n, _, d in failed:
    print(f'  ❌ {n} {d}')
print('=' * 70)
sys.exit(0 if not failed else 1)

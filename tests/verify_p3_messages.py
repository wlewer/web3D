"""P3 验收：失败原因可读（后缀 400 / 编码损坏 / 时间范围无效）+ 文案落地。

运行：.venv312/Scripts/python.exe tests/verify_p3_messages.py
依赖：同进程加载 disk 上的 media.py（TestClient，无需重启 8000）。
"""
import os
import sys
import shutil
import time
from pathlib import Path

sys.path.insert(0, 'backend')
import cv2
import numpy as np
import app.main
from fastapi.testclient import TestClient

client = TestClient(app.main.app)
ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / 'tests' / '_tmp_p3'
shutil.rmtree(WORK, ignore_errors=True)
WORK.mkdir(parents=True)

results = []


def check(name, ok, info=''):
    results.append((name, ok, info))
    print(('✅' if ok else '❌') + ' ' + name + (f'  ({info})' if info else ''))


def post_video(path: Path, *, time_start='0', time_end='0'):
    with open(path, 'rb') as f:
        return client.post(
            '/api/v1/media/extract-frames',
            files={'files': (path.name, f, 'video/mp4')},
            data={
                'output_format': 'jpg', 'frame_rate': '4',
                'time_start': time_start, 'time_end': time_end,
                'max_frames': '0', 'name_prefix': 'img',
                'name_suffix_mode': '_00001', 'mode': 'time',
                'auto_matting': 'false', 'keep_video_local': 'false',
            },
        )


def poll(task_id):
    for _ in range(120):
        t = client.get(f'/api/v1/media/tasks/{task_id}').json()
        if t.get('status') in ('done', 'error'):
            return t
        time.sleep(0.15)
    return client.get(f'/api/v1/media/tasks/{task_id}').json()


# ── A. 后缀不支持 → 400 含原因 ──
bad = WORK / 'bad.xyz'
bad.write_bytes(b'hello')
r = post_video(bad)
detail = (r.json().get('detail') or '') if r.status_code != 200 else ''
check('A 不支持后缀 → HTTP 400', r.status_code == 400, f'code={r.status_code}')
check('A detail 含「容器格式」', '容器格式' in detail, detail[:30])
check('A detail 含「MP4(H.264)」建议', 'MP4(H.264)' in detail)
check('A 阴性对照：旧文案「不支持的视频格式」已消失', '不支持的视频格式' not in detail)

# ── B. 损坏 mp4 → 解码失败文案（isOpened=False 或 0 帧，两条模板都含同关键词） ──
corrupt = WORK / 'corrupt.mp4'
corrupt.write_bytes(os.urandom(4096))
r = post_video(corrupt)
tid = r.json().get('task_id')
task = poll(tid)
err = task.get('error') or ''
check('B 损坏文件 → 任务 error', task.get('status') == 'error', f'status={task.get("status")}')
check('B error 含「编码」或「文件损坏」', ('编码' in err) or ('文件损坏' in err), err[:60])
check('B error 含「MP4(H.264)」建议', 'MP4(H.264)' in err)

# ── C. 时间范围无效（起始超出视频时长）→ 前置报错，不应被误报成编码问题 ──
good = WORK / 'good.mp4'
vw = cv2.VideoWriter(str(good), cv2.VideoWriter_fourcc(*'mp4v'), 30.0, (320, 240))
for i in range(300):
    vw.write(np.full((240, 320, 3), i % 251, dtype='uint8'))
vw.release()
r = post_video(good, time_start='100', time_end='0')
tid = r.json().get('task_id')
task = poll(tid)
err = task.get('error') or ''
check('C 起始超时长 → 任务 error', task.get('status') == 'error', f'status={task.get("status")}')
check('C error 含「时间范围无效」', '时间范围无效' in err, err[:60])
check('C 未被误报为「编码不支持」', '编码' not in err and '文件损坏' not in err, err[:60])

# ── D. 正常视频仍成功（P3 不破坏主路径） ──
r = post_video(good, time_start='0', time_end='0')
tid = r.json().get('task_id')
task = poll(tid)
check('D 正常视频 → done 且帧数>0', task.get('status') == 'done' and (task.get('count') or 0) > 0,
      f'count={task.get("count")}')

shutil.rmtree(WORK, ignore_errors=True)
failed = [x for x in results if not x[1]]
print()
print('=' * 50)
print(f'结果：{len(results) - len(failed)} 通过 / {len(failed)} 失败')
sys.exit(1 if failed else 0)

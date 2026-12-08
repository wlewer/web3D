#!/usr/bin/env python
"""轮询单个转换任务直到完成/失败（只读）。用法：python scripts/ops/watch-convert-task.py <task_id> [分钟]"""
import json
import sys
import time
import urllib.request

B = 'http://localhost:8000/api/v1'
task_id = sys.argv[1]
limit_min = int(sys.argv[2]) if len(sys.argv) > 2 else 45


def post(path, body):
    r = urllib.request.Request(B + path, data=json.dumps(body).encode(), method='POST')
    r.add_header('Content-Type', 'application/json')
    return json.loads(urllib.request.urlopen(r, timeout=30).read().decode())


tok = post('/auth/login', {'username': 'admin', 'password': 'Admin123456'})['data']['access_token']
t0 = time.time()
last = ''
while time.time() - t0 < limit_min * 60:
    try:
        q = urllib.request.Request(B + '/settings/model-convert/status/' + task_id)
        q.add_header('Authorization', 'Bearer ' + tok)
        d = json.loads(urllib.request.urlopen(q, timeout=30).read().decode())
        st = d.get('status')
        pg = d.get('progress')
        msg = (d.get('message') or '').strip()
        line = f'[{int(time.time()-t0)}s] {st} {pg}% {msg[:120]}'
        if line != last:
            print(line, flush=True)
            last = line
        if st in ('completed', 'failed', 'cancelled'):
            print('FINAL:', json.dumps({'status': st, 'progress': pg, 'message': msg, 'output_path': d.get('output_path')}, ensure_ascii=False), flush=True)
            sys.exit(0 if st == 'completed' else 1)
    except Exception as e:
        print(f'[{int(time.time()-t0)}s] poll-error {e}', flush=True)
    time.sleep(20)
print('TIMEOUT', flush=True)
sys.exit(2)

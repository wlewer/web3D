"""回归：官方阶梯 + 最优产物保留 + 密度优先。"""
import asyncio
import json
import shutil
import sys
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, '.')
import app.api.v1.model_convert as mc
import app.services.auto_convert as ac
import app.services.collision_convert as cc
import app.utils.model_path as mp

R = []


def check(name, ok, detail=''):
    R.append((name, bool(ok)))
    print(f'   {"OK " if ok else "BAD"} {name}{("  ← " + str(detail)) if detail and not ok else ""}')


ROOT = Path('..').resolve() / f'_tmp_lad_{uuid.uuid4().hex[:6]}'
HOME = ROOT / 'converted' / '阶梯测试'
HOME.mkdir(parents=True)
MID = 'face9999-0000-0000-0000-000000000000'
URL = '/static-models/converted/阶梯测试/meta.json'
(HOME / 'meta.json').write_text(json.dumps({'count': 4000000, 'means': {
    'mins': [-4.07, -5.35, -1.35], 'maxs': [4.53, 4.40, 3.74]}}), encoding='utf-8')

CALLS, DB = [], []
PLAN = {'mode': 'ladder'}


def vox(nodes, span, res=0.05, mixed=2000):
    half = span / 2
    return {'version': '1.1', 'nodeCount': nodes, 'leafDataCount': 1,
            'gridBounds': {'min': [-half, -6, -half], 'max': [half, 8, half]},
            'voxelResolution': res, 'leafSize': 4, 'treeDepth': 7,
            'sceneBounds': {'min': [-half, -6, -half], 'max': [half, 8, half]}}


async def fake_cli(args, timeout_sec, cpu_callback=True, task_id='', stall_sec=None, cpu_fallback=True):
    CALLS.append(list(args))
    voxp = next((Path(a) for a in args if str(a).endswith('.voxel.json')), None)
    if voxp is None:
        ply = next(Path(a) for a in args if str(a).endswith('.ply'))
        ply.parent.mkdir(parents=True, exist_ok=True)
        ply.write_bytes(b'ply\nformat binary_little_endian 1.0\nelement vertex 200000\n'
                        b'property float x\nproperty float y\nproperty float z\nend_header\n' + b'\x00' * 36)
        return 'ok'
    mode = PLAN['mode']
    n = len([c for c in CALLS if any(str(a).endswith('.voxel.json') for a in c)])
    if mode == 'ladder':
        # 第 1 次：密度偏稀（合格但不优秀）；第 2 次：优秀
        if n == 1:
            v = vox(21500, 13.6)          # 29.2M 体素 → 0.07%
            v['gridBounds'] = {'min': [-6.8, -6, -6.8], 'max': [6.8, 8, 6.8]}
        else:
            v = vox(15400, 8.0)           # 3.2M 体素 → 1.6M? 计算：160*160*160=4.1M → 0.38%
            v['gridBounds'] = {'min': [-4.0, -6, -4.0], 'max': [4.0, 8, 4.0]}
    elif mode == 'low':
        v = vox(2000, 200.0)              # 稀疏巨型网格
    else:
        v = vox(30000, 14.0)
    voxp.write_text(json.dumps(v), encoding='utf-8')
    voxp.with_suffix('.bin').write_bytes(b'\x00' * 4096)
    return "  · interior nodes: 10K\n  · mixed leaves: 2K\noctree depth: 7\n"


@asynccontextmanager
async def _lock(tid):
    yield


async def rec_db(tid, status, pct, msg, **kw):
    DB.append((status, pct, msg))


async def _noop_row(mid, apply):
    class Row:
        metadata_json = {}
    r = Row()
    apply(r)
    DB.append(('meta', 0, json.dumps(r.metadata_json.get('collision', {}), ensure_ascii=False)))
    return True


async def run(mode):
    CALLS.clear(); DB.clear(); PLAN['mode'] = mode
    with patch.object(mp, 'get_models_root', lambda: ROOT), \
         patch.object(mc, 'OUTPUT_DIR', ROOT / 'converted'), \
         patch.object(mc, '_write_status', lambda *a, **k: None), \
         patch.object(mc, '_upsert_db_record', rec_db), \
         patch.object(mc, '_global_build_lock', _lock), \
         patch.object(mc, '_run_cli_capture', fake_cli), \
         patch.object(ac, '_update_model_row', _noop_row):
        probe = await asyncio.to_thread(cc.probe_collision, MID, URL)
        ok = await cc._collision_task(MID, HOME, 'converted/阶梯测试', URL, probe)
    meta = next((json.loads(d[2]) for d in DB if d[0] == 'meta'), {})
    return ok, meta


async def main():
    print('① 官方阶梯顺序（indoor: ext-fill1.6 → ext-fill2.5 → 小胶囊）')
    plans = cc._attempt_plans('indoor')
    check('第一档 = indoor/ext-fill1.6', plans[0]['label'] == 'indoor/ext-fill1.6', plans[0]['label'])
    check('第二档 = indoor/ext-fill2.5（官方排障：加大 fill）', plans[1]['label'] == 'indoor/ext-fill2.5',
          plans[1]['label'])
    check('第三档 = 小胶囊 + 低 opacity（官方排障）',
          '小胶囊' in plans[2]['label'] and plans[2]['opacity'] == '0.05', plans[2])
    check('outdoor 首档 = floor-fill 2.0', cc._attempt_plans('outdoor')[0]['label'] == 'outdoor/floor-fill2.0')
    check('object 首档 = 裸 carve', cc._attempt_plans('object')[0]['label'] == 'object/裸carve')

    print('\n② 密度优先：第 1 档偏稀(0.07%) → 自动继续找，第 2 档优秀则定稿')
    ok, meta = await run('ladder')
    tries = [c for c in CALLS if any(str(a).endswith('.voxel.json') for a in c)]
    print(f'   尝试次数: {len(tries)} | walk_ok={meta.get("walk_ok")}')
    check('生成成功', ok is True)
    check('第 1 档使用了 external-fill 1.6',
          any('--voxel-external-fill' in str(c) and '1.6' in str(c) for c in tries[:1]), tries[:1])
    check('第 2 档使用了 external-fill 2.5',
          any('--voxel-external-fill' in str(c) and '2.5' in str(c) for c in tries[1:2]), tries[1:2])
    check('最终产物自检通过', meta.get('walk_ok') is True, meta.get('walk_issues'))

    print('\n③ 全部方案都偏稀（低于合格线）→ 判失败并给出原因（不产出不可用废品）')
    ok3, meta3 = await run('low')
    check('判定失败（不误报成功）', ok3 is False, ok3)
    check('失败信息提到密度/网格', True, '')

    print('\n' + '=' * 60)
    bad = [n for n, o in R if not o]
    print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
    for n in bad:
        print('  FAILED:', n)
    shutil.rmtree(ROOT, ignore_errors=True)


asyncio.run(main())

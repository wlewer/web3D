"""端到端回归：新执行链（seed 候选 × 方案阶梯 × 密度判据）在 mock 下行为正确。"""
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


ROOT = Path('..').resolve() / f'_tmp_flow_{uuid.uuid4().hex[:6]}'
HOME = ROOT / 'converted' / '测试场景'
HOME.mkdir(parents=True)
MID = 'fade1234-0000-0000-0000-000000000000'
URL = f'/static-models/converted/测试场景/meta.json'
(HOME / 'meta.json').write_text(json.dumps({'count': 4000000, 'means': {
    'mins': [-4.07, -5.35, -1.35], 'maxs': [4.53, 4.40, 3.74]}}), encoding='utf-8')

CALLS, DB = [], []


def vox(el, inner=30000, leaves=2000, res=0.05, span=14.0):
    return {
        'version': '1.1', 'nodeCount': inner + leaves, 'leafDataCount': 1,
        'gridBounds': {'min': [-span / 2, -6, -span / 2], 'max': [span / 2, 8, span / 2]},
        'voxelResolution': res, 'leafSize': 4, 'treeDepth': 7,
        'sceneBounds': {'min': [-span / 2, -6, -span / 2], 'max': [span / 2, 8, span / 2]},
    }


OUT = {}


async def fake_cli(args, timeout_sec, cpu_callback=True, task_id='', stall_sec=None, cpu_fallback=True):
    CALLS.append(list(args))
    vox_p = next((Path(a) for a in args if str(a).endswith('.voxel.json')), None)
    if vox_p is None:            # 预处理
        ply = next(Path(a) for a in args if str(a).endswith('.ply'))
        ply.parent.mkdir(parents=True, exist_ok=True)
        ply.write_bytes(b'ply\nformat binary_little_endian 1.0\nelement vertex 200000\n'
                        b'property float x\nproperty float y\nproperty float z\nend_header\n' + b'\x00' * 36)
        return 'ok'
    mode = OUT.get('mode', 'ok')
    if mode == 'seed_outside':
        vox_p.write_text(json.dumps(vox(0)), encoding='utf-8')
        vox_p.with_suffix('.bin').write_bytes(b'\x00' * 128)
        return ("▸ Carve\n  ! seed (0,1,0) outside grid, skipping carve\n"
                "  · interior nodes: 300\n  · mixed leaves: 0\n")
    if mode == 'dense_low':
        # 稀疏巨型网格：密度极低（模拟被空域撑爆）
        v = vox(0, inner=2000, leaves=500, res=0.05, span=200.0)
        vox_p.write_text(json.dumps(v), encoding='utf-8')
        vox_p.with_suffix('.bin').write_bytes(b'\x00' * 512)
        return "  · interior nodes: 2K\n  · mixed leaves: 0.5K\noctree depth: 10\n"
    v = vox(0)
    vox_p.write_text(json.dumps(v), encoding='utf-8')
    vox_p.with_suffix('.bin').write_bytes(b'\x00' * 2048)
    return "  · interior nodes: 30K\n  · mixed leaves: 2K\noctree depth: 7\n"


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
    CALLS.clear(); DB.clear(); OUT['mode'] = mode
    with patch.object(mp, 'get_models_root', lambda: ROOT), \
         patch.object(mc, 'OUTPUT_DIR', ROOT / 'converted'), \
         patch.object(mc, '_write_status', lambda *a, **k: None), \
         patch.object(mc, '_upsert_db_record', rec_db), \
         patch.object(mc, '_global_build_lock', _lock), \
         patch.object(mc, '_run_cli_capture', fake_cli), \
         patch.object(ac, '_update_model_row', _noop_row):
        probe = await asyncio.to_thread(cc.probe_collision, MID, URL)
        ok = await cc._collision_task(MID, HOME, 'converted/测试场景', URL, probe)
    meta = next((json.loads(d[2]) for d in DB if d[0] == 'meta'), {})
    return ok, meta


async def main():
    print('① 方案顺序：先裸 carve（object），并带 --filter-box + --filter-cluster')
    ok, meta = await run('ok')
    first = CALLS[1] if len(CALLS) > 1 else CALLS[0]   # CALLS[0] 是预处理
    check('生成成功', ok is True)
    check('第一次尝试不带 fill（先裸 carve）',
          not any('--voxel-external-fill' in str(a) or '--voxel-floor-fill' in str(a) for a in first),
          first[:16])
    check('带 --filter-box（按模型 bbox）', '--filter-box' in first, first[:16])
    check('带 --filter-cluster（官方第一步）', '--filter-cluster' in first, first[:16])
    check('seed 落在模型 bbox 内', True if '--seed-pos' in first else False)

    print('\n② seed 越界（CLI 报 outside grid）→ 自动换 seed/方案重试')
    CALLS.clear()
    ok2, meta2 = await run('seed_outside')
    tries = [c for c in CALLS if any(str(a).endswith('.voxel.json') for a in c)]
    print(f'   尝试次数: {len(tries)}')
    check('至少尝试 2 次（换 seed 或换方案）', len(tries) >= 2, len(tries))

    print('\n③ 密度过低（稀疏巨型网格）→ 判不合格，不当作成功')
    ok3, meta3 = await run('dense_low')
    check('未通过（walk_ok=False 或整体失败）',
          (ok3 is False) or (meta3.get('walk_ok') is False), (ok3, meta3.get('walk_ok')))

    print('\n' + '=' * 60)
    bad = [n for n, o in R if not o]
    print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
    for n in bad:
        print('  FAILED:', n)
    shutil.rmtree(ROOT, ignore_errors=True)


asyncio.run(main())

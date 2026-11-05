"""验证：① scene_type 覆盖生效；② 老产物缺 horizontal/walk_ok 时现场补齐。"""
import json
import shutil
import sys
import uuid
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, '.')
import app.services.collision_convert as cc  # noqa: E402
import app.utils.model_path as mp  # noqa: E402

R = []


def check(name, ok, detail=''):
    R.append((name, bool(ok)))
    print(f'   {"OK " if ok else "BAD"} {name}{("  ← " + str(detail)) if detail and not ok else ""}')


print('① scene_type 参数：合法值保留，非法值回退 auto')
o1 = cc.sanitize_opts({'scene_type': 'indoor'})
check('indoor 生效', o1['scene_type'] == 'indoor', o1['scene_type'])
o2 = cc.sanitize_opts({'scene_type': 'outdoor'})
check('outdoor 生效', o2['scene_type'] == 'outdoor', o2['scene_type'])
o3 = cc.sanitize_opts({'scene_type': 'nonsense'})
check('非法值 → auto', o3['scene_type'] == 'auto', o3['scene_type'])
o4 = cc.sanitize_opts({})
check('默认 auto', o4['scene_type'] == 'auto', o4['scene_type'])

print('\n② 阶梯随 scene_type 变化（官方 Indoor/Outdoor/Object）')
check('indoor 首档 external-fill', cc._attempt_plans('indoor')[0]['label'] == 'indoor/ext-fill1.6')
check('object 首档裸 carve', cc._attempt_plans('object')[0]['label'] == 'object/裸carve')

print('\n③ 老产物（metadata 无 horizontal/walk_ok）→ 详情接口现场补齐')
ROOT = Path('..').resolve() / f'_tmp_merge_{uuid.uuid4().hex[:6]}'
home = ROOT / 'converted' / '老产物测试'
home.mkdir(parents=True)
v = {'version': '1.1', 'nodeCount': 30000, 'leafDataSize': 1,
     'gridBounds': {'min': [0, 0, 0], 'max': [18, 4, 11]}, 'voxelResolution': 0.05,
     'leafSize': 4, 'treeDepth': 7,
     'sceneBounds': {'min': [-9, -0.2, -5.5], 'max': [9, 3.8, 5.5]}}
(home / 'scene.voxel.json').write_text(json.dumps(v), encoding='utf-8')
(home / 'scene.voxel.bin').write_bytes(b'\x00' * 2048)

from types import SimpleNamespace  # noqa: E402
import app.api.v1.models as md  # noqa: E402

resp = SimpleNamespace(collision_url='/static-models/converted/老产物测试/scene.voxel.json',
                       collision_meta={'has_collision': True})   # 老快照：没有 horizontal / walk_ok
model = SimpleNamespace(id='abcd0000-0000-0000-0000-000000000000',
                        model_url='/static-models/converted/老产物测试/meta.json')

with patch.object(mp, 'get_models_root', lambda: ROOT):
    md._merge_live_collision_meta(resp, model, model.model_url)

cm = resp.collision_meta or {}
print('   补齐后:', {k: cm.get(k) for k in ('horizontal', 'walk_ok', 'walk_issues')})
check('horizontal 已补齐（18×11m）', cm.get('horizontal') == [18.0, 11.0], cm.get('horizontal'))
check('walk_ok 已补齐', cm.get('walk_ok') is True, cm.get('walk_ok'))

print('\n④ 已有完整快照时不重复读盘（保持原值）')
resp2 = SimpleNamespace(collision_url='/static-models/converted/老产物测试/scene.voxel.json',
                        collision_meta={'horizontal': [1, 1], 'walk_ok': False,
                                        'walk_issues': ['x'], 'walk_metrics': {}})
with patch.object(mp, 'get_models_root', lambda: ROOT):
    md._merge_live_collision_meta(resp2, model, model.model_url)
check('保留原快照', resp2.collision_meta.get('horizontal') == [1, 1]
      and resp2.collision_meta.get('walk_ok') is False, resp2.collision_meta)

shutil.rmtree(ROOT, ignore_errors=True)
print('\n' + '=' * 56)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)

"""复验（去重修复后）：单 scope / 全 scope 都不重复，跨 worker 仍完整。"""
import sys
import uuid
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, '.')
import app.utils.model_path as mp  # noqa: E402
import app.services.debug_log as dl  # noqa: E402

R = []


def check(name, ok, detail=''):
    R.append((name, bool(ok)))
    print(f'   {"OK " if ok else "BAD"} {name}{("  ← " + str(detail)) if detail and not ok else ""}')


ROOT = Path('..').resolve() / f'_tmp_dedup_{uuid.uuid4().hex[:6]}'
ROOT.mkdir(parents=True, exist_ok=True)
patch.object(mp, 'get_project_root', lambda: ROOT).start()
dl.clear()
dl.set_flags('', True)
dl.set_flags('collision', True)
dl.set_flags('lod', True)

dl.dbg('collision', 'auto-col-x｜尝试#1 合格', density=0.0048)
dl.dbg('lod', 'LOD 行')

print('① 单 scope 查询不重复')
q = dl.query('collision', '', 50)
for r in q['lines']:
    print('   ', r)
check('collision 只有 1 行', q['total'] == 1, q['total'])

print('\n② 全 scope 合并也不重复（这是刚修的 bug）')
allq = dl.query('', '', 50)
for r in allq['lines']:
    print('   ', r)
check('合计 2 行（1 collision + 1 lod）', allq['total'] == 2, allq['total'])
check('两个域都在', any('[碰撞调试]' in r for r in allq['lines'])
      and any('[LOD 调试]' in r for r in allq['lines']))

print('\n③ 跨 worker（清内存，只留文件）→ 仍能查到且不重复')
dl._RINGS.clear()
q3 = dl.query('', '', 50)
check('仍是 2 行', q3['total'] == 2, q3['total'])

print('\n④ 关闭后零输出')
dl.set_flags('collision', False)
before = dl.query('collision', '', 50)['total']
dl.dbg('collision', '不该出现')
check('未增长', dl.query('collision', '', 50)['total'] == before)

import shutil  # noqa: E402
shutil.rmtree(ROOT, ignore_errors=True)
print('\n' + '=' * 54)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)

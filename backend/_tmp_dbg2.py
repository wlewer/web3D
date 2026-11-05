"""复验全局 Debug 日志（修正用例期望：total 是全部行数，不是关键字过滤后的）。"""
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


ROOT = Path('..').resolve() / f'_tmp_dbg2_{uuid.uuid4().hex[:6]}'
ROOT.mkdir(parents=True, exist_ok=True)
patch.object(mp, 'get_project_root', lambda: ROOT).start()

dl.clear()
dl.dbg('collision', 'A 尝试#1')
dl.dbg('collision', 'B 尝试#1 不合格', density=0.0003)
check('写入 2 行', dl.query('collision', '', 50)['total'] == 2)
check('前缀正确', all('[碰撞调试]' in r for r in dl.query('collision', '', 50)['lines']))
check('字段附加', any('density=0.0003' in r for r in dl.query('collision', '', 50)['lines']))
check('关键字过滤 1 行', dl.query('collision', '不合格', 50)['total'] == 1)

dl.set_flags('collision', False)
dl.dbg('collision', '不该出现')
check('关闭该域后不新增（仍 2 行）', dl.query('collision', '', 50)['total'] == 2)
check('is_enabled=False', dl.is_enabled('collision') is False)

dl.set_flags('collision', True)
dl.set_flags('', False)
dl.dbg('collision', '总闸关了也不出现')
check('总闸关闭不新增（仍 2 行）', dl.query('collision', '', 50)['total'] == 2)

dl.set_flags('', True)
dl.dbg('collision', '恢复后的新日志')
check('恢复后新增到 3 行', dl.query('collision', '', 50)['total'] == 3)

dl.clear('collision')
check('清空后 0 行', dl.query('collision', '', 50)['total'] == 0)
check('配置文件存在', (ROOT / 'logs' / 'debug' / 'config.json').exists())
dl.dbg('unknown_scope', 'x')
check('未注册 scope 不崩', True)

import shutil  # noqa: E402
shutil.rmtree(ROOT, ignore_errors=True)
print('\n' + '=' * 50)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)

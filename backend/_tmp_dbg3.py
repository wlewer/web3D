"""验证升级后的 Debug 日志：级别、[UI] 打点、log_scope、级别过滤、计数、保留期清理。"""
import shutil
import sys
import time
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


ROOT = Path('..').resolve() / f'_tmp_dbg3_{uuid.uuid4().hex[:6]}'
ROOT.mkdir(parents=True, exist_ok=True)
patch.object(mp, 'get_project_root', lambda: ROOT).start()
dl.clear()
dl.set_flags('', True)
dl.set_flags('collision', True)

print('① 级别标记：info 无标记，warn 带 !，error 带 ×')
dl.dbg('collision', '普通信息')
dl.dbg('collision', '密度偏低', level='warn', density=0.0003)
dl.dbg('collision', '生成失败', level='error', attempts=6)
q = dl.query('collision', '', 50)
for r in q['lines']:
    print('   ', r)
check('info 行前缀 [碰撞调试]', any('[碰撞调试]' in r and '[碰撞调试!' not in r and '[碰撞调试×]' not in r
                                   for r in q['lines']))
check('warn 行前缀 [碰撞调试!] 且带 <WARN>', any('[碰撞调试!]' in r and '<WARN>' in r for r in q['lines']))
check('error 行前缀 [碰撞调试×] 且带 <ERROR>', any('[碰撞调试×]' in r and '<ERROR>' in r for r in q['lines']))
check('计数正确', q['counts']['warn'] == 1 and q['counts']['error'] == 1, q['counts'])

print('\n② 级别过滤：仅告警+ / 仅错误')
qw = dl.query('collision', '', 50, level='warn')
check('告警+ 返回 2 行（warn+error）', qw['total'] == 2, qw['total'])
qe = dl.query('collision', '', 50, level='error')
check('仅错误 返回 1 行', qe['total'] == 1, qe['total'])

print('\n③ 前端动作打点 push（[UI] 前缀，同一条时间线）')
dl.push('collision', '点击生成/重建碰撞体', models=1, force=False)
qp = dl.query('collision', '[UI]', 10)
check('出现 [UI] 行', qp['total'] == 1, qp['total'])
check('带字段', 'models=1' in qp['lines'][0], qp['lines'][0])

print('\n④ log_scope：进出 + 耗时自动记录，异常记 error 并抛出')
with dl.log_scope('collision', '重建碰撞体', model_id='m-1'):
    time.sleep(0.05)
qs = dl.query('collision', '重建碰撞体', 10)
check('有开始/结束两条', qs['total'] == 2, [r for r in qs['lines']])
check('结束行带耗时', 's）' in qs['lines'][-1], qs['lines'][-1])
try:
    with dl.log_scope('collision', '会失败的动作'):
        raise ValueError('boom')
except ValueError:
    pass
qx = dl.query('collision', '会失败的动作', 10)
check('异常被记录为 error', any('<ERROR>' in r and 'boom' in r for r in qx['lines']), qx['lines'])

print('\n⑤ 超长消息/字段被截断（防刷爆）')
dl.dbg('collision', 'X' * 5000, big='Y' * 2000)
last = dl.query('collision', 'XXXX', 5)['lines'][-1]
check('消息截断到 2000 字符以内', len(last) < 3000, len(last))

print('\n⑥ 保留期清理（7 天）')
d = ROOT / 'logs' / 'debug'
old = d / 'collision_old.log'
old.write_text('x\n', encoding='utf-8')
old_time = time.time() - 10 * 86400
import os  # noqa: E402
os.utime(old, (old_time, old_time))
removed = dl.cleanup_old(7)
check('清理了 1 个过期文件', removed == 1, removed)
check('过期文件已删', not old.exists())

print('\n⑦ 关闭开关 → 三级都不写')
dl.set_flags('collision', False)
before = dl.query('collision', '', 100)['total']
dl.dbg('collision', 'x', level='error')
dl.push('collision', 'y')
check('未增长', dl.query('collision', '', 100)['total'] == before)

shutil.rmtree(ROOT, ignore_errors=True)
print('\n' + '=' * 60)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)

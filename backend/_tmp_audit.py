"""审查验证：全局 Debug 日志是否真的达到预期（跨 worker、开关、过滤、清空、前缀、零开销）。

模拟场景：
 ① 本进程写过（内存+文件都有）→ 不重复
 ② 别进程写过（只有文件、内存空）→ 仍能查到（多 worker 关键）
 ③ 关闭开关 → dbg 完全不写（内存/文件都不增）
 ④ 未指定 scope → 合并所有功能域
 ⑤ 关键字过滤 / 行数上限
 ⑥ 前缀形如 [碰撞调试]，且碰撞任务行带 task_id
"""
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


ROOT = Path('..').resolve() / f'_tmp_audit_{uuid.uuid4().hex[:6]}'
ROOT.mkdir(parents=True, exist_ok=True)
patch.object(mp, 'get_project_root', lambda: ROOT).start()
dl.clear()
dl.set_flags('', True)
dl.set_flags('collision', True)

print('① 本进程写入 → 内存与文件都有，查询不重复')
dl.dbg('collision', 'auto-col-aaaa｜尝试#1 [indoor/ext-fill2.5]', density=0.0048)
q = dl.query('collision', '', 50)
print('   total =', q['total'], '| source =', q['source'])
for r in q['lines']:
    print('   ', r)
check('1 行（不重复）', q['total'] == 1, q['total'])
check('前缀 [碰撞调试]', '[碰撞调试]' in q['lines'][0])
check('带 task_id', 'auto-col-aaaa' in q['lines'][0])

print('\n② 模拟"别的 worker 写的"（清内存、只留文件）→ 仍能查到')
dl._RINGS.clear()
q2 = dl.query('collision', '', 50)
check('从文件读回 1 行', q2['total'] == 1, q2['total'])
check('source 指向文件', 'collision.log' in str(q2['source']).replace('\\', '/'), q2['source'])

print('\n③ 关闭该功能域 → 内存/文件都不再增长（零开销）')
dl.set_flags('collision', False)
before = dl.query('collision', '', 50)['total']
for _ in range(5):
    dl.dbg('collision', '关闭后不该写入')
after = dl.query('collision', '', 50)['total']
check('行数不变', before == after, (before, after))
check('is_enabled=False', dl.is_enabled('collision') is False)

print('\n④ 总闸关闭 → 即使 scope 开着也不写')
dl.set_flags('collision', True)
dl.set_flags('', False)
dl.dbg('collision', '总闸关闭')
check('未增长', dl.query('collision', '', 50)['total'] == after)
dl.set_flags('', True)

print('\n⑤ 未指定 scope → 合并全部功能域')
dl.dbg('lod', 'LOD 测试行')
allq = dl.query('', '', 50)
check('包含 collision 与 lod', any('[碰撞调试]' in r for r in allq['lines'])
      and any('[LOD 调试]' in r for r in allq['lines']), allq['lines'])

print('\n⑥ 关键字过滤 + 行数上限')
dl.clear()
for i in range(30):
    dl.dbg('collision', f'尝试#{i} 结果 {"不合格" if i % 2 else "合格"}')
check('关键字 "不合格" 命中 15 行', dl.query('collision', '不合格', 100)['total'] == 15,
      dl.query('collision', '不合格', 100)['total'])
check('lines=5 → 只返回 5 行', len(dl.query('collision', '', 5)['lines']) == 5)

print('\n⑦ 清空')
dl.clear('collision')
check('清空后 0 行', dl.query('collision', '', 10)['total'] == 0)

import shutil  # noqa: E402
shutil.rmtree(ROOT, ignore_errors=True)
print('\n' + '=' * 60)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)

"""验证全局 Debug 日志：开关生效、按 scope/关键字查询、清空、前缀正确。"""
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


ROOT = Path('..').resolve() / f'_tmp_dbg_{uuid.uuid4().hex[:6]}'
ROOT.mkdir(parents=True, exist_ok=True)
patch.object(mp, 'get_project_root', lambda: ROOT).start()

print('① 默认开关状态')
f = dl.flags()
print('   flags:', f)
check('有全局总闸', 'global' in f)
check('碰撞调试默认开启', f['scopes'].get('collision', {}).get('enabled') is True, f['scopes'].get('collision'))

print('\n② 开启状态写日志 + 前缀正确')
dl.clear()
dl.dbg('collision', '尝试#1 [indoor/ext-fill2.5] seed=0.234,-3.354,1.197')
dl.dbg('collision', '尝试#1 不合格', density=0.0003, mixed=0)
q = dl.query('collision', '', 50)
print('   行数:', q['total'])
for r in q['lines']:
    print('   ', r)
check('写入 2 行', q['total'] == 2, q['total'])
check('前缀是 [碰撞调试]', all('[碰撞调试]' in r for r in q['lines']), q['lines'][:1])
check('字段附加正确', any('density=0.0003' in r for r in q['lines']))

print('\n③ 关键字过滤')
q2 = dl.query('collision', '不合格', 50)
check('只返回 1 行', q2['total'] == 1, q2['total'])

print('\n④ 关闭该功能域 → 不再产出（零开销）')
dl.set_flags('collision', False)
dl.dbg('collision', '这行不应该出现')
q3 = dl.query('collision', '', 50)
check('仍是 1 行（未新增）', q3['total'] == 1, q3['total'])

print('\n⑤ 关闭全局总闸 → 即使 scope 开着也不产出')
dl.set_flags('collision', True)
dl.set_flags('', False)          # 总闸关
dl.dbg('collision', '总闸关了也不该出现')
q4 = dl.query('collision', '', 50)
check('未新增', q4['total'] == 1, q4['total'])
check('is_enabled=False', dl.is_enabled('collision') is False)

print('\n⑥ 总闸打开 → 恢复产出；清空生效')
dl.set_flags('', True)
dl.dbg('collision', '恢复后的新日志')
q5 = dl.query('collision', '', 50)
check('新增 1 行', q5['total'] == 2, q5['total'])
dl.clear('collision')
q6 = dl.query('collision', '', 50)
check('清空后为 0', q6['total'] == 0, q6['total'])

print('\n⑦ 开关持久化到 logs/debug/config.json')
cfg = ROOT / 'logs' / 'debug' / 'config.json'
check('配置文件已生成', cfg.exists(), cfg)
if cfg.exists():
    print('   内容:', cfg.read_text(encoding='utf-8').replace('\n', ' '))

print('\n⑧ 未注册的 scope 也不会抛错')
dl.dbg('unknown_scope', 'x')
check('不崩', True)

import shutil  # noqa: E402
shutil.rmtree(ROOT, ignore_errors=True)
print('\n' + '=' * 58)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)
